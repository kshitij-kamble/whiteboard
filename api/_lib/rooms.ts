// Rooms: who may open which board, and "My rooms" (ADR 0006).
//
// A room is a board: the room id is the board id. A user's role on a room is read
// when their socket joins (api/ws.ts); without one, the socket is turned away before
// anything of the board is sent.
//
// Boards made before rooms have no room record. The first signed-in user to open
// one becomes its owner. Checking "no owner yet, but the board has data" and writing
// the owner happen in one atomic step, so two people opening it at once can't both
// win, and there's never an owner without a membership row.
//
// Invites (slice 2) are links that make you a member. The token is 256 random bits,
// shown once and stored only as its SHA-256 (like a session), so a copy of Redis
// gives away no working links. One live link per role per room: making a new one
// replaces the room's pointer, and accepting checks the pointer, so a reset link is
// dead at once. A membership outlives the link that made it.
//
// Only `import type` from outside api/ (runtime imports there aren't bundled), so
// the room-name limits, invite expiry and board id pattern are copied from
// shared/protocol.ts.

import type http from "node:http";
import { randomBytes } from "node:crypto";
import type { Redis } from "ioredis";
import type {
    AcceptInviteRequest, AcceptInviteResponse, CreateInviteRequest, CreateInviteResponse, CreateRoomRequest,
    CreateRoomResponse, InviteRole, InviteSummary, InvitesResponse, Role, RoomSummary, RoomsResponse,
} from "../../shared/protocol.ts";
import { hashToken, identify, newToken, routeOf, sameOrigin, send, type AuthConfig, type AuthStore } from "./auth.ts";

// Keep in step with shared/protocol.ts.
const ROOM_NAME_MAX = 80;
const DEFAULT_ROOM_NAME = "Untitled board";
const INVITE_TTL_MS = 7 * 24 * 3600_000;
/** A request body is `{"name": …}`, `{"role": …}` or `{"token": …}`: anything bigger is not one. */
const MAX_BODY_BYTES = 1024;
/** Matches BOARD_ID: claimed old boards keep their old, shorter ids. */
const INVITES_PATH = /^\/api\/rooms\/([A-Za-z0-9_-]{4,64})\/invites$/;
/** newToken() is 43 characters; allow some slack, refuse anything silly. */
const TOKEN_MAX = 100;

/** Accepting an invite never lowers a role: an owner who opens their own link stays owner. */
const RANK: Record<Role, number> = { viewer: 1, editor: 2, owner: 3 };

/**
 * The write rule (ADR 0006): only an owner or an editor changes the board. Keep in step
 * with `canWrite` in shared/protocol.ts (the client) and the role check in APPLY_LUA.
 */
export const canWrite = (role: Role | null | undefined): boolean => role === "owner" || role === "editor";

/** 128 random bits, 22 characters: matches BOARD_ID, and can't be guessed. */
const newRoomId = () => randomBytes(16).toString("base64url");

/** Trimmed, or the default when empty. Null when too long. */
export function cleanRoomName(raw: string): string | null {
    const name = raw.trim();
    if (name.length > ROOM_NAME_MAX) return null;
    return name || DEFAULT_ROOM_NAME;
}

export type RoomAccess = { role: Role; name: string };

export interface RoomStore {
    /** A new room with a fresh id; `uid` becomes its owner. */
    create(uid: string, name: string): Promise<RoomSummary>;
    /** My rooms, newest first. */
    list(uid: string): Promise<RoomSummary[]>;
    /**
     * What `uid` may do on room `id`. An old board that has data and no room yet is
     * claimed for them first, atomically. Null: no access, or no such room or board.
     */
    access(id: string, uid: string): Promise<RoomAccess | null>;
    /** Make `uid` a member of an existing room. Never lowers a role they already have. */
    addMember(id: string, uid: string, role: InviteRole): Promise<void>;
    /** A new link for `role` on room `id`, replacing the old one. Null if `uid` isn't the owner. */
    createInvite(id: string, uid: string, role: InviteRole): Promise<{ token: string; expires: number } | null>;
    /** The live links on room `id`, without tokens. Null if `uid` isn't the owner. */
    invites(id: string, uid: string): Promise<InviteSummary[] | null>;
    /** Make `uid` a member through `token`. Null: unknown, expired or replaced. */
    acceptInvite(token: string, uid: string): Promise<RoomSummary | null>;
}

// ---------------------------------------------------------------- memory

/**
 * `hasBoard`: does this board have data (shapes, or ever had an edit)? It must not
 * count a board that was only looked at (align A1).
 */
export function memoryRoomStore(
    hasBoard: (id: string) => boolean,
    now = () => Date.now(),
): RoomStore & { roleOf(id: string, uid: string): Role | null } {
    const rooms = new Map<string, { name: string; owner: string; created: number }>();
    const members = new Map<string, Map<string, Role>>();
    const mine = new Map<string, Map<string, number>>();
    const invites = new Map<string, { room: string; role: InviteRole; expires: number }>();
    const pointers = new Map<string, Map<InviteRole, string>>(); // room → role → sha

    const join = (id: string, uid: string, role: Role, at: number) => {
        let m = members.get(id);
        if (!m) members.set(id, (m = new Map()));
        const had = m.get(uid);
        if (!had || RANK[role] > RANK[had]) m.set(uid, role);
        let r = mine.get(uid);
        if (!r) mine.set(uid, (r = new Map()));
        if (!r.has(id)) r.set(id, at);
    };

    return {
        /** Synchronous, for the memory sync store's write check. Not on `RoomStore`: Redis reads in Lua. */
        roleOf: (id, uid) => members.get(id)?.get(uid) ?? null,
        async create(uid, name) {
            const id = newRoomId();
            const t = now();
            rooms.set(id, { name, owner: uid, created: t });
            join(id, uid, "owner", t);
            return { id, name, role: "owner", joined: t };
        },
        async list(uid) {
            const out: RoomSummary[] = [];
            for (const [id, joined] of mine.get(uid) ?? []) {
                const room = rooms.get(id);
                const role = members.get(id)?.get(uid);
                if (room && role) out.push({ id, name: room.name, role, joined });
            }
            return out.sort((a, b) => b.joined - a.joined);
        },
        // No await inside: the check and the claim are one step in this process.
        async access(id, uid) {
            const room = rooms.get(id);
            if (room) {
                const role = members.get(id)?.get(uid);
                return role ? { role, name: room.name } : null;
            }
            if (!hasBoard(id)) return null;
            const t = now();
            rooms.set(id, { name: DEFAULT_ROOM_NAME, owner: uid, created: t });
            join(id, uid, "owner", t);
            return { role: "owner", name: DEFAULT_ROOM_NAME };
        },
        async addMember(id, uid, role) {
            if (!rooms.has(id)) throw new Error(`no room ${id}`);
            join(id, uid, role, now());
        },
        async createInvite(id, uid, role) {
            if (rooms.get(id)?.owner !== uid) return null;
            const token = newToken();
            const sha = hashToken(token);
            const expires = now() + INVITE_TTL_MS;
            invites.set(sha, { room: id, role, expires });
            let p = pointers.get(id);
            if (!p) pointers.set(id, (p = new Map()));
            const old = p.get(role);
            if (old) invites.delete(old);
            p.set(role, sha);
            return { token, expires };
        },
        async invites(id, uid) {
            if (rooms.get(id)?.owner !== uid) return null;
            const out: InviteSummary[] = [];
            for (const [role, sha] of pointers.get(id) ?? []) {
                const inv = invites.get(sha);
                if (inv && inv.expires > now()) out.push({ role, expires: inv.expires });
            }
            return out;
        },
        // No await inside: the checks and the write are one step in this process.
        async acceptInvite(token, uid) {
            const sha = hashToken(token);
            const inv = invites.get(sha);
            if (!inv) return null;
            const t = now();
            if (inv.expires <= t) return (invites.delete(sha), null);
            const room = rooms.get(inv.room);
            if (!room || pointers.get(inv.room)?.get(inv.role) !== sha) return null;
            join(inv.room, uid, inv.role, t);
            return { id: inv.room, name: room.name, role: members.get(inv.room)!.get(uid)!, joined: mine.get(uid)!.get(inv.room)! };
        },
    };
}

// ---------------------------------------------------------------- Redis
//
//   wb:room:<id>      hash  name, owner, created
//   wb:members:<id>   hash  uid → owner | editor | viewer
//   wb:rooms:<uid>    zset  room id → joined at (ms)
//   wb:invite:<sha>   hash  room, role, expires (ms)          PEXPIREAT expires
//   wb:roominv:<id>   hash  role → sha of that role's one live link

const roomKeys = (id: string, uid: string) => ({
    room: `wb:room:${id}`, members: `wb:members:${id}`, mine: `wb:rooms:${uid}`, pointers: `wb:roominv:${id}`,
});
const inviteKey = (sha: string) => `wb:invite:${sha}`;

/**
 * KEYS: room, members, mine, then the board's data keys (seq, ids, old format).
 * ARGV: uid, room id, now, default name.
 * Returns {role or '', name} for an existing room, '' when there's no room and no board.
 * Every key it touches is in KEYS, as Redis requires of scripts.
 */
const ACCESS_LUA = `
local room, members, mine = KEYS[1], KEYS[2], KEYS[3]
local uid, id, now, name = ARGV[1], ARGV[2], ARGV[3], ARGV[4]
if redis.call('HEXISTS', room, 'owner') == 1 then
    return { redis.call('HGET', members, uid) or '', redis.call('HGET', room, 'name') or '' }
end
if redis.call('EXISTS', KEYS[4], KEYS[5], KEYS[6]) == 0 then return '' end
redis.call('HSET', room, 'name', name, 'owner', uid, 'created', now)
redis.call('HSET', members, uid, 'owner')
redis.call('ZADD', mine, now, id)
return { 'owner', name }
`;

/**
 * Accepting, after the caller has read the invite's room (so every key is known first).
 * KEYS: invite, pointers (roominv), room, members, mine.  ARGV: sha, uid, now, room id.
 * Checks again, atomically, that the invite is for this room, hasn't expired, is still
 * the live link for its role (a reset between the read and here is caught), and that
 * the room exists. Then joins without lowering a role.
 * Returns {role, name, joined}, or '' when the invite isn't valid.
 */
const ACCEPT_LUA = `
local inv, pointers, room, members, mine = KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5]
local sha, uid, now, id = ARGV[1], ARGV[2], ARGV[3], ARGV[4]
local f = redis.call('HMGET', inv, 'room', 'role', 'expires')
if f[1] ~= id or not f[2] or not f[3] then return '' end
if tonumber(f[3]) <= tonumber(now) then return '' end
if redis.call('HGET', pointers, f[2]) ~= sha then return '' end
local name = redis.call('HGET', room, 'name')
if not name then return '' end
local rank = { viewer = 1, editor = 2, owner = 3 }
local role = f[2]
local had = redis.call('HGET', members, uid)
if had and rank[had] and rank[had] >= rank[role] then
    role = had
else
    redis.call('HSET', members, uid, role)
end
redis.call('ZADD', mine, 'NX', now, id)
return { role, name, redis.call('ZSCORE', mine, id) }
`;

/**
 * `boardKeys`: the board's own keys whose existence means "this board has data"
 * (api/ws.ts owns their names).
 */
export function redisRoomStore(redis: Redis, boardKeys: (id: string) => string[], now = () => Date.now()): RoomStore {
    redis.defineCommand("wbAccess", { numberOfKeys: 6, lua: ACCESS_LUA });
    redis.defineCommand("wbAccept", { numberOfKeys: 5, lua: ACCEPT_LUA });
    const scripts = redis as unknown as {
        wbAccess(...args: string[]): Promise<string | [string, string]>;
        wbAccept(...args: string[]): Promise<string | [string, string, string]>;
    };
    const ownerOf = (id: string) => redis.hget(`wb:room:${id}`, "owner");

    return {
        async create(uid, name) {
            const id = newRoomId();
            const t = now();
            const k = roomKeys(id, uid);
            await redis
                .multi()
                .hset(k.room, { name, owner: uid, created: String(t) })
                .hset(k.members, uid, "owner")
                .zadd(k.mine, t, id)
                .exec();
            return { id, name, role: "owner", joined: t };
        },
        async list(uid) {
            const flat = await redis.zrevrange(`wb:rooms:${uid}`, 0, -1, "WITHSCORES");
            if (flat.length === 0) return [];
            // One round trip for every room's name and role, not one per room (align A3).
            const p = redis.pipeline();
            for (let i = 0; i < flat.length; i += 2) {
                const k = roomKeys(flat[i]!, uid);
                p.hget(k.room, "name").hget(k.members, uid);
            }
            const replies = (await p.exec()) ?? [];
            const out: RoomSummary[] = [];
            for (let i = 0; i < flat.length; i += 2) {
                const name = replies[i]?.[1] as string | null;
                const role = replies[i + 1]?.[1] as Role | null;
                if (name !== null && role) out.push({ id: flat[i]!, name, role, joined: Number(flat[i + 1]) });
            }
            return out;
        },
        async access(id, uid) {
            const k = roomKeys(id, uid);
            const r = await scripts.wbAccess(
                k.room, k.members, k.mine, ...boardKeys(id), uid, id, String(now()), DEFAULT_ROOM_NAME,
            );
            if (!Array.isArray(r) || !r[0]) return null;
            return { role: r[0] as Role, name: r[1] };
        },
        async addMember(id, uid, role) {
            const k = roomKeys(id, uid);
            if (!(await redis.exists(k.room))) throw new Error(`no room ${id}`);
            const had = (await redis.hget(k.members, uid)) as Role | null;
            const m = redis.multi();
            if (!had || RANK[role] > RANK[had]) m.hset(k.members, uid, role);
            await m.zadd(k.mine, "NX", now(), id).exec();
        },
        async createInvite(id, uid, role) {
            // Checking the owner, then writing, is two steps. That's safe only because a
            // room's owner never changes (no transfer; the claim happens once, at the first
            // join). Adding a transfer means doing this in one script (align A10).
            if ((await ownerOf(id)) !== uid) return null;
            const token = newToken();
            const sha = hashToken(token);
            const expires = now() + INVITE_TTL_MS;
            // The old link's key isn't deleted: the pointer no longer names it, so accept
            // refuses it, and Redis drops it when it expires.
            await redis
                .multi()
                .hset(inviteKey(sha), { room: id, role, expires: String(expires) })
                .pexpireat(inviteKey(sha), expires)
                .hset(`wb:roominv:${id}`, role, sha)
                .exec();
            return { token, expires };
        },
        async invites(id, uid) {
            if ((await ownerOf(id)) !== uid) return null;
            const ptr = Object.entries(await redis.hgetall(`wb:roominv:${id}`)) as [InviteRole, string][];
            if (ptr.length === 0) return [];
            // One round trip for all of them (align P7). A pointer can outlive its link.
            const p = redis.pipeline();
            for (const [, sha] of ptr) p.hget(inviteKey(sha), "expires");
            const replies = (await p.exec()) ?? [];
            const t = now();
            const out: InviteSummary[] = [];
            ptr.forEach(([role], i) => {
                const expires = Number(replies[i]?.[1] ?? 0);
                if (expires > t) out.push({ role, expires });
            });
            return out;
        },
        async acceptInvite(token, uid) {
            const sha = hashToken(token);
            const id = await redis.hget(inviteKey(sha), "room");
            if (!id) return null;
            const k = roomKeys(id, uid);
            const r = await scripts.wbAccept(inviteKey(sha), k.pointers, k.room, k.members, k.mine, sha, uid, String(now()), id);
            if (!Array.isArray(r)) return null;
            return { id, name: r[1], role: r[0] as Role, joined: Number(r[2]) };
        },
    };
}

// ---------------------------------------------------------------- routes

/** The body as text, or null when it's bigger than `max`. */
async function readBody(req: http.IncomingMessage, max: number): Promise<string | null> {
    // A platform may have read the body already (Vercel's Node helpers): use theirs.
    const pre = (req as { body?: unknown }).body;
    if (typeof pre === "string") return pre.length > max ? null : pre;
    if (pre && typeof pre === "object" && !Buffer.isBuffer(pre)) {
        const s = JSON.stringify(pre);
        return s.length > max ? null : s;
    }
    if (Buffer.isBuffer(pre)) return pre.length > max ? null : pre.toString("utf8");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > max) return null;
        chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks).toString("utf8");
}

const NO_BODY = Symbol("no body");

/** The JSON body, or NO_BODY once a 413 or 400 has been sent. */
async function jsonBody(req: http.IncomingMessage, res: http.ServerResponse): Promise<unknown> {
    const raw = await readBody(req, MAX_BODY_BYTES);
    if (raw === null) return (send(res, 413, { error: "too-large" }), NO_BODY);
    try {
        return JSON.parse(raw) as unknown;
    } catch {
        return (send(res, 400, { error: "json" }), NO_BODY);
    }
}

const field = (body: unknown, key: string): unknown =>
    body && typeof body === "object" ? (body as Record<string, unknown>)[key] : undefined;

/**
 * `GET`/`POST /api/rooms`, `GET`/`POST /api/rooms/:id/invites`, `POST /api/invites/accept`.
 * Returns false for any other request.
 */
export async function handleRooms(
    rooms: RoomStore,
    auth: AuthStore,
    cfg: AuthConfig,
    req: http.IncomingMessage,
    res: http.ServerResponse,
): Promise<boolean> {
    const path = routeOf(req).pathname;
    const invitesOf = INVITES_PATH.exec(path)?.[1];
    if (invitesOf) return (await handleInvites(rooms, auth, cfg, invitesOf, req, res), true);
    if (path === "/api/invites/accept") return (await handleAccept(rooms, auth, cfg, req, res), true);
    if (path !== "/api/rooms") return false;

    if (req.method === "GET") {
        const who = await identify(auth, cfg, req);
        if (!who) return (send(res, 401, { error: "signed-out" }), true);
        const body: RoomsResponse = { rooms: await rooms.list(who.user.id) };
        send(res, 200, body);
        return true;
    }

    if (req.method === "POST") {
        // With the SameSite=Lax cookie, this is what stops other sites creating rooms as you.
        if (!sameOrigin(req)) return (send(res, 403, { error: "origin" }), true);
        const who = await identify(auth, cfg, req);
        if (!who) return (send(res, 401, { error: "signed-out" }), true);
        const body = await jsonBody(req, res);
        if (body === NO_BODY) return true;
        const raw = field(body, "name" satisfies keyof CreateRoomRequest);
        const name = typeof raw === "string" ? cleanRoomName(raw) : null;
        if (name === null) return (send(res, 400, { error: "name" }), true);
        const out: CreateRoomResponse = { room: await rooms.create(who.user.id, name) };
        send(res, 201, out);
        return true;
    }

    send(res, 405, { error: "method" }, { allow: "GET, POST" });
    return true;
}

/** `GET`: the room's live links. `POST {role}`: a new link for that role. Owner only. */
async function handleInvites(
    rooms: RoomStore, auth: AuthStore, cfg: AuthConfig, id: string,
    req: http.IncomingMessage, res: http.ServerResponse,
): Promise<void> {
    if (req.method === "GET") {
        const who = await identify(auth, cfg, req);
        if (!who) return send(res, 401, { error: "signed-out" });
        const invites = await rooms.invites(id, who.user.id);
        // A room that doesn't exist gets the same answer, so this reveals nothing.
        if (!invites) return send(res, 403, { error: "not-owner" });
        const body: InvitesResponse = { invites };
        return send(res, 200, body);
    }
    if (req.method === "POST") {
        if (!sameOrigin(req)) return send(res, 403, { error: "origin" });
        const who = await identify(auth, cfg, req);
        if (!who) return send(res, 401, { error: "signed-out" });
        const body = await jsonBody(req, res);
        if (body === NO_BODY) return;
        const role = field(body, "role" satisfies keyof CreateInviteRequest);
        if (role !== "editor" && role !== "viewer") return send(res, 400, { error: "role" });
        const made = await rooms.createInvite(id, who.user.id, role);
        if (!made) return send(res, 403, { error: "not-owner" });
        const out: CreateInviteResponse = { token: made.token, role, expires: made.expires };
        return send(res, 201, out);
    }
    send(res, 405, { error: "method" }, { allow: "GET, POST" });
}

/**
 * `POST {token}`: become a member. Never on GET: chat apps fetch every link they
 * unfurl, and a GET is allowed to be fetched by robots (RFC 9110 §9.2.1).
 */
async function handleAccept(
    rooms: RoomStore, auth: AuthStore, cfg: AuthConfig,
    req: http.IncomingMessage, res: http.ServerResponse,
): Promise<void> {
    if (req.method !== "POST") return send(res, 405, { error: "method" }, { allow: "POST" });
    if (!sameOrigin(req)) return send(res, 403, { error: "origin" });
    const who = await identify(auth, cfg, req);
    if (!who) return send(res, 401, { error: "signed-out" });
    const body = await jsonBody(req, res);
    if (body === NO_BODY) return;
    const token = field(body, "token" satisfies keyof AcceptInviteRequest);
    if (typeof token !== "string" || !token || token.length > TOKEN_MAX) return send(res, 400, { error: "token" });
    const room = await rooms.acceptInvite(token, who.user.id);
    // Unknown, expired or reset: one answer for all three.
    if (!room) return send(res, 404, { error: "invalid-invite" });
    const out: AcceptInviteResponse = { room };
    send(res, 200, out);
}
