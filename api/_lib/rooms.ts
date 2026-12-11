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
// Only `import type` from outside api/ (runtime imports there aren't bundled), so
// the room-name limits are copied from shared/protocol.ts.

import type http from "node:http";
import { randomBytes } from "node:crypto";
import type { Redis } from "ioredis";
import type { CreateRoomRequest, CreateRoomResponse, Role, RoomSummary, RoomsResponse } from "../../shared/protocol.ts";
import { identify, routeOf, sameOrigin, send, type AuthConfig, type AuthStore } from "./auth.ts";

// Keep in step with shared/protocol.ts.
const ROOM_NAME_MAX = 80;
const DEFAULT_ROOM_NAME = "Untitled board";
/** A create request is `{"name": …}`: anything bigger is not one. */
const MAX_BODY_BYTES = 1024;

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
    /** Make `uid` a member of an existing room. Accepting an invite (slice 2) uses it. */
    addMember(id: string, uid: string, role: Exclude<Role, "owner">): Promise<void>;
}

// ---------------------------------------------------------------- memory

/**
 * `hasBoard`: does this board have data (shapes, or ever had an edit)? It must not
 * count a board that was only looked at (align A1).
 */
export function memoryRoomStore(hasBoard: (id: string) => boolean, now = () => Date.now()): RoomStore {
    const rooms = new Map<string, { name: string; owner: string; created: number }>();
    const members = new Map<string, Map<string, Role>>();
    const mine = new Map<string, Map<string, number>>();

    const join = (id: string, uid: string, role: Role, at: number) => {
        let m = members.get(id);
        if (!m) members.set(id, (m = new Map()));
        m.set(uid, role);
        let r = mine.get(uid);
        if (!r) mine.set(uid, (r = new Map()));
        if (!r.has(id)) r.set(id, at);
    };

    return {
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
            if (members.get(id)?.get(uid) === "owner") return; // never demote the owner
            join(id, uid, role, now());
        },
    };
}

// ---------------------------------------------------------------- Redis
//
//   wb:room:<id>      hash  name, owner, created
//   wb:members:<id>   hash  uid → owner | editor | viewer
//   wb:rooms:<uid>    zset  room id → joined at (ms)

const roomKeys = (id: string, uid: string) => ({
    room: `wb:room:${id}`, members: `wb:members:${id}`, mine: `wb:rooms:${uid}`,
});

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
 * `boardKeys`: the board's own keys whose existence means "this board has data"
 * (api/ws.ts owns their names).
 */
export function redisRoomStore(redis: Redis, boardKeys: (id: string) => string[], now = () => Date.now()): RoomStore {
    redis.defineCommand("wbAccess", { numberOfKeys: 6, lua: ACCESS_LUA });
    const scripts = redis as unknown as { wbAccess(...args: string[]): Promise<string | [string, string]> };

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
            if ((await redis.hget(k.members, uid)) === "owner") return;
            await redis.multi().hset(k.members, uid, role).zadd(k.mine, "NX", now(), id).exec();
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

/** `GET /api/rooms` and `POST /api/rooms`. Returns false for any other request. */
export async function handleRooms(
    rooms: RoomStore,
    auth: AuthStore,
    cfg: AuthConfig,
    req: http.IncomingMessage,
    res: http.ServerResponse,
): Promise<boolean> {
    if (routeOf(req).pathname !== "/api/rooms") return false;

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
        const raw = await readBody(req, MAX_BODY_BYTES);
        if (raw === null) return (send(res, 413, { error: "too-large" }), true);
        let parsed: Partial<CreateRoomRequest>;
        try {
            parsed = JSON.parse(raw) as Partial<CreateRoomRequest>;
        } catch {
            return (send(res, 400, { error: "json" }), true);
        }
        const name = typeof parsed?.name === "string" ? cleanRoomName(parsed.name) : null;
        if (name === null) return (send(res, 400, { error: "name" }), true);
        const body: CreateRoomResponse = { room: await rooms.create(who.user.id, name) };
        send(res, 201, body);
        return true;
    }

    send(res, 405, { error: "method" }, { allow: "GET, POST" });
    return true;
}
