// The sync server: one WebSocket endpoint, rooms keyed by board id.
//
// Runs two ways:
//   - Vercel Function at /api/ws: Vercel calls the exported http.Server
//     (docs: vercel.com/docs/functions/websockets).
//   - Plain Node: server/dev.ts imports this and calls listen().
//
// Sync model (ADR 0004): clients send numbered batches of operations. Each board
// applies batches one at a time, and that order is the only order: every client,
// the sender included, hears the results in it. The sender gets an `ack`, everyone
// else the ops that applied.
//
// Vercel instances share no memory, and a client may land on any instance. With
// REDIS_URL set, a Lua script applies each batch, numbers it and publishes it in one
// atomic step, and every instance delivers only what comes back from the
// subscription, its own batches included. Without it, a store in this process does
// the same (local dev, a single long-running server, tests).
//
// Only `import type` from outside api/: runtime imports there aren't bundled. So the
// apply rule is written out here twice (memory, Lua) and once in client/src/ops.ts;
// server/sync.test.ts keeps all three agreeing.
//
// Identity (ADR 0005): the same server answers the sign-in routes (api/_lib/auth.ts;
// vercel.json rewrites them here), so sign-in and sync share one store. A socket is
// checked once, when it connects: same origin, and a live session. Who it is comes
// from the session, never from what the client sends.
//
// Rooms (ADR 0006): a board is a room, and `join` is refused with 4403 unless you are
// a member (api/_lib/rooms.ts). The refusal comes before the socket joins the room
// set or anything is loaded, so a refused socket never hears a shape or a cursor.

import http from "node:http";
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { WebSocket, WebSocketServer } from "ws";
import {
    REVOKE_CHANNEL, configFromEnv, handleHttp, identify, memoryAuthStore, redisAuthStore, sameOrigin, toMe,
    type AuthConfig, type AuthStore,
} from "./_lib/auth.ts";
import { canWrite, handleRooms, memoryRoomStore, redisRoomStore, type RoomStore } from "./_lib/rooms.ts";
import type { ClientMessage, Op, Role, ServerMessage, Shape, User } from "../shared/protocol.ts";

// Keep in step with shared/protocol.ts (runtime values can't be imported from there).
const CLOSE_SIGNED_OUT = 4401;
const CLOSE_NO_ACCESS = 4403;
/** Not from a page on this site: refused outright (WebSocket "policy violation"). */
const CLOSE_POLICY = 1008;

const BOARD_ID = /^[A-Za-z0-9_-]{4,64}$/;
/** Shape ids and sessions: `|` must never appear, it separates id from property in Redis. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;
// Keep in step with shared/protocol.ts.
const MAX_OPS_PER_BATCH = 500;
const MAX_SHAPES_PER_BOARD = 20_000;
/** Sessions are per page load; remembering their last batch for a week is plenty. */
const ACKS_TTL_S = 7 * 24 * 3600;
/** Every field a shape can have: what `put` and `del` clear in Redis. */
const SHAPE_FIELDS = ["id", "type", "x", "y", "w", "h", "points", "text", "fontSize", "stroke", "fill", "strokeWidth", "z"];

// ---------------------------------------------------------------- stores

/** A batch the board has applied, at position `seq` in its order. `ops`: only those that applied. */
type Applied = { board: string; seq: number; session: string; batch: number; ops: Op[]; from: string; refused?: boolean };
/** Cursors and leaves: not stored, order doesn't matter. */
type Presence = { origin: string; board: string; msg: ServerMessage; exceptSocket: string };

type Snapshot = { shapes: Shape[]; acked: number; seq: number };

interface Store {
    load(board: string, session: string): Promise<Snapshot>;
    /** The outcome arrives through `onApplied`, on every instance, in board order. */
    apply(board: string, session: string, batch: number, ops: Op[], from: string): Promise<void>;
    /** Tell other instances. Local sockets are handled by the caller. */
    publishPresence(p: Presence): void;
    close(): void;
}

type StoreEvents = {
    applied(e: Applied): void;
    presence(p: Presence): void;
    /** A session ended (sign-out): close its sockets. Heard on every instance. */
    revoked(sessionHash: string): void;
};

/** The apply rule, on a map. Returns whether the op changed anything. */
function applyToMap(shapes: Map<string, Shape>, op: Op): boolean {
    switch (op.k) {
        case "put":
            if (!shapes.has(op.shape.id) && shapes.size >= MAX_SHAPES_PER_BOARD) return false;
            shapes.set(op.shape.id, op.shape);
            return true;
        case "set": {
            const s = shapes.get(op.id);
            if (!s) return false;
            shapes.set(op.id, { ...s, ...op.props });
            return true;
        }
        case "del":
            return shapes.delete(op.id);
    }
}

/** `canWrite`: may `uid` change `board` right now? Read synchronously, inside `apply`. */
function memoryStore(
    on: StoreEvents,
    canWrite: (board: string, uid: string) => boolean,
): Store & { has(board: string): boolean } {
    type Board = { shapes: Map<string, Shape>; seq: number; acks: Map<string, number> };
    const boards = new Map<string, Board>();
    const get = (id: string) => {
        let b = boards.get(id);
        if (!b) boards.set(id, (b = { shapes: new Map(), seq: 0, acks: new Map() }));
        return b;
    };
    return {
        /** Has data, or has had an edit. Never creates an entry: `get` does (align A1). */
        has(board) {
            const b = boards.get(board);
            return !!b && (b.seq > 0 || b.shapes.size > 0);
        },
        async load(board, session) {
            const b = get(board);
            return { shapes: [...b.shapes.values()], acked: b.acks.get(session) ?? 0, seq: b.seq };
        },
        // No await inside: each batch applies in one step, so this process is the single orderer.
        async apply(board, session, batch, ops, from) {
            const b = get(board);
            if (batch <= (b.acks.get(session) ?? 0)) {
                on.applied({ board, seq: b.seq, session, batch, ops: [], from }); // already applied: ack again
                return;
            }
            // The write check (ADR 0006). Not recorded in `acks`: a resend is checked again.
            // Through `on.applied` like any outcome, so it stays in order with earlier acks.
            if (!canWrite(board, from)) {
                on.applied({ board, seq: b.seq, session, batch, ops: [], from, refused: true });
                return;
            }
            const applied = ops.filter((op) => applyToMap(b.shapes, op));
            b.acks.set(session, batch);
            on.applied({ board, seq: ++b.seq, session, batch, ops: applied, from });
        },
        publishPresence() {},
        close() {},
    };
}

// The board in Redis, per board id <b>:
//   wb:shapes:<b>  hash, field "<shape id>|<property>" → that property's JSON (written by Node;
//                  Lua only moves strings, so values never pass through Lua's cjson)
//   wb:ids:<b>     set of shape ids
//   wb:seq:<b>     the board's position in its order
//   wb:acks:<b>    hash, session → last batch applied
// Old boards (wb:board:<b>, shape id → whole shape JSON) are migrated on first load.

/**
 * KEYS: shapes, ids, seq, acks, members. ARGV: session, batch, channel, event prefix,
 * max shapes, acks ttl, sender uid, n, n field names, then per op: kind, id, op JSON,
 * m, m × (field, value JSON).
 *
 * Order: an already-applied batch is acked again; then the write check (ADR 0006): unless
 * the sender is owner or editor *now*, nothing is applied or recorded, and the refusal is
 * published. Published, not returned for Node to send straight back: the acks for the
 * sender's earlier batches come through pub/sub, and a direct refusal could overtake
 * them, leaving the client's batch stuck in flight (align A16). Not recorded in `acks`,
 * so a resend after a reconnect is checked, and refused, again.
 */
const APPLY_LUA = `
local shapes, ids, seqk, acks, members = KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5]
local session, batch, channel, prefix = ARGV[1], tonumber(ARGV[2]), ARGV[3], ARGV[4]
local max, ttl, uid, nfields = tonumber(ARGV[5]), tonumber(ARGV[6]), ARGV[7], tonumber(ARGV[8])
local acked = tonumber(redis.call('HGET', acks, session) or '0')
if batch <= acked then
    redis.call('PUBLISH', channel, prefix .. ',"seq":' .. (redis.call('GET', seqk) or '0') .. ',"ops":[]}')
    return 0
end
local role = redis.call('HGET', members, uid)
if role ~= 'owner' and role ~= 'editor' then
    redis.call('PUBLISH', channel, prefix .. ',"seq":' .. (redis.call('GET', seqk) or '0') .. ',"ops":[],"refused":true}')
    return -1
end
local function clear(id)
    local f = {}
    for j = 1, nfields do f[j] = id .. '|' .. ARGV[8 + j] end
    redis.call('HDEL', shapes, unpack(f))
end
local applied = {}
local i = 9 + nfields
while i <= #ARGV do
    local kind, id, json, m = ARGV[i], ARGV[i + 1], ARGV[i + 2], tonumber(ARGV[i + 3])
    local exists = redis.call('SISMEMBER', ids, id) == 1
    local ok = false
    if kind == 'put' then
        if exists or redis.call('SCARD', ids) < max then
            if exists then clear(id) end
            redis.call('SADD', ids, id)
            ok = true
        end
    elseif kind == 'set' then
        ok = exists
    elseif exists then
        clear(id)
        redis.call('SREM', ids, id)
        ok = true
    end
    if ok and m > 0 then
        local args = {}
        for j = 0, m - 1 do
            args[#args + 1] = id .. '|' .. ARGV[i + 4 + 2 * j]
            args[#args + 1] = ARGV[i + 5 + 2 * j]
        end
        redis.call('HSET', shapes, unpack(args))
    end
    if ok then applied[#applied + 1] = json end
    i = i + 4 + 2 * m
end
redis.call('HSET', acks, session, batch)
redis.call('EXPIRE', acks, ttl)
local seq = redis.call('INCR', seqk)
redis.call('PUBLISH', channel, prefix .. ',"seq":' .. seq .. ',"ops":[' .. table.concat(applied, ',') .. ']}')
return seq
`;

/** KEYS: shapes, seq, acks. ARGV: session. Shapes, position and ack in one atomic read. */
const LOAD_LUA = `
return { redis.call('HGETALL', KEYS[1]), redis.call('GET', KEYS[2]) or '0', redis.call('HGET', KEYS[3], ARGV[1]) or '0' }
`;

/** KEYS: old, shapes, ids. ARGV: n ids, the ids, then field/value pairs. Only if not migrated yet. */
const MIGRATE_LUA = `
if redis.call('EXISTS', KEYS[2]) == 0 and redis.call('EXISTS', KEYS[3]) == 0 then
    local n = tonumber(ARGV[1])
    for j = 2, n + 1, 1000 do redis.call('SADD', KEYS[3], unpack(ARGV, j, math.min(j + 999, n + 1))) end
    for j = n + 2, #ARGV, 1000 do redis.call('HSET', KEYS[2], unpack(ARGV, j, math.min(j + 999, #ARGV))) end
end
redis.call('DEL', KEYS[1])
`;

type Scripts = {
    wbApply(...args: (string | number)[]): Promise<number>;
    wbLoad(...args: string[]): Promise<[string[], string, string]>;
    wbMigrate(...args: string[]): Promise<unknown>;
};

/** The keys whose existence means a board has data: rooms claim old boards by them. */
const boardDataKeys = (b: string) => [`wb:seq:${b}`, `wb:ids:${b}`, `wb:board:${b}`];

function redisStore(url: string, instance: string, on: StoreEvents): Store & { redis: Redis } {
    const APPLIED = "wb:applied";
    const PRESENCE = "wb:relay";
    const keys = (b: string) => ({
        shapes: `wb:shapes:${b}`, ids: `wb:ids:${b}`, seq: `wb:seq:${b}`, acks: `wb:acks:${b}`, old: `wb:board:${b}`,
        // Owned by api/_lib/rooms.ts; read here only by the write check in APPLY_LUA.
        members: `wb:members:${b}`,
    });
    const redis = new Redis(url, { maxRetriesPerRequest: 3 });
    // A subscribed connection can't run other commands, so it gets its own.
    const sub = new Redis(url, { maxRetriesPerRequest: null });
    redis.on("error", (e) => console.error("[redis]", e.message));
    sub.on("error", (e) => console.error("[redis sub]", e.message));
    // defineCommand runs EVALSHA and falls back to EVAL when Redis has lost the script.
    redis.defineCommand("wbApply", { numberOfKeys: 5, lua: APPLY_LUA });
    redis.defineCommand("wbLoad", { numberOfKeys: 3, lua: LOAD_LUA });
    redis.defineCommand("wbMigrate", { numberOfKeys: 3, lua: MIGRATE_LUA });
    const scripts = redis as unknown as Scripts;

    const subscribed = sub.subscribe(APPLIED, PRESENCE, REVOKE_CHANNEL);
    sub.on("message", (channel, raw) => {
        try {
            if (channel === REVOKE_CHANNEL) on.revoked(raw);
            else if (channel === APPLIED) on.applied(JSON.parse(raw) as Applied);
            else {
                const p = JSON.parse(raw) as Presence;
                if (p.origin !== instance) on.presence(p);
            }
        } catch {
            // ignore malformed
        }
    });

    const migrate = async (board: string) => {
        const k = keys(board);
        if (!(await redis.exists(k.old))) return;
        const old = await redis.hvals(k.old);
        const ids: string[] = [];
        const pairs: string[] = [];
        for (const raw of old) {
            const s = JSON.parse(raw) as Record<string, unknown>;
            if (typeof s.id !== "string" || !ID.test(s.id)) continue;
            ids.push(s.id);
            for (const [f, v] of Object.entries(s)) if (v !== undefined) pairs.push(`${s.id}|${f}`, JSON.stringify(v));
        }
        await scripts.wbMigrate(k.old, k.shapes, k.ids, String(ids.length), ...ids, ...pairs);
    };

    return {
        redis,
        async load(board, session) {
            await subscribed; // or an event between this read and the subscription could be missed
            await migrate(board);
            const k = keys(board);
            const [flat, seq, acked] = await scripts.wbLoad(k.shapes, k.seq, k.acks, session);
            const byId = new Map<string, Record<string, unknown>>();
            for (let i = 0; i < flat.length; i += 2) {
                const field = flat[i]!;
                const bar = field.lastIndexOf("|");
                const id = field.slice(0, bar);
                let s = byId.get(id);
                if (!s) byId.set(id, (s = {}));
                s[field.slice(bar + 1)] = JSON.parse(flat[i + 1]!);
            }
            return { shapes: [...byId.values()] as unknown as Shape[], acked: Number(acked), seq: Number(seq) };
        },
        async apply(board, session, batch, ops, from) {
            const k = keys(board);
            const prefix = JSON.stringify({ board, session, batch, from }).slice(0, -1);
            const args: (string | number)[] = [session, batch, APPLIED, prefix, MAX_SHAPES_PER_BOARD, ACKS_TTL_S, from];
            args.push(SHAPE_FIELDS.length, ...SHAPE_FIELDS);
            for (const op of ops) {
                const fields = Object.entries(op.k === "put" ? op.shape : op.k === "set" ? op.props : {}).filter(
                    ([, v]) => v !== undefined,
                );
                args.push(op.k, op.k === "put" ? op.shape.id : op.id, JSON.stringify(op), fields.length);
                for (const [f, v] of fields) args.push(f, JSON.stringify(v));
            }
            await scripts.wbApply(k.shapes, k.ids, k.seq, k.acks, k.members, ...args);
        },
        publishPresence(p) {
            redis.publish(PRESENCE, JSON.stringify(p)).catch((e) => console.error("[redis publish]", e));
        },
        close() {
            redis.disconnect();
            sub.disconnect();
        },
    };
}

// ---------------------------------------------------------------- validation

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const isId = (v: unknown): v is string => typeof v === "string" && ID.test(v);
const SHAPE_TYPES = new Set(["pen", "rect", "ellipse", "arrow", "text"]);

/** Every property `set` may change, and its check. `id` and `type` never change. */
const PROP_CHECKS: Record<string, (v: unknown) => boolean> = {
    x: isNum, y: isNum, w: isNum, h: isNum, z: isNum, strokeWidth: isNum,
    stroke: (v) => isStr(v, 32),
    fill: (v) => typeof v === "boolean",
    points: (v) => Array.isArray(v) && v.length <= 20_000 && v.every(isNum),
    text: (v) => isStr(v, 5_000),
    fontSize: isNum,
};
const REQUIRED_PROPS = ["x", "y", "w", "h", "z", "strokeWidth", "stroke", "fill"];

function validShape(s: unknown): s is Shape {
    if (typeof s !== "object" || s === null) return false;
    const o = s as Record<string, unknown>;
    if (!isId(o.id) || typeof o.type !== "string" || !SHAPE_TYPES.has(o.type)) return false;
    if (!REQUIRED_PROPS.every((k) => k in o)) return false;
    return Object.entries(o).every(([k, v]) => k === "id" || k === "type" || v === undefined || PROP_CHECKS[k]?.(v));
}

function validOp(op: unknown): op is Op {
    if (typeof op !== "object" || op === null) return false;
    const o = op as Record<string, unknown>;
    switch (o.k) {
        case "put":
            return validShape(o.shape);
        case "set": {
            if (!isId(o.id) || typeof o.props !== "object" || o.props === null || Array.isArray(o.props)) return false;
            return Object.entries(o.props).every(([k, v]) => PROP_CHECKS[k]?.(v) ?? false);
        }
        case "del":
            return isId(o.id);
        default:
            return false;
    }
}

function parse(raw: string): ClientMessage | null {
    let m: unknown;
    try {
        m = JSON.parse(raw);
    } catch {
        return null;
    }
    if (typeof m !== "object" || m === null) return null;
    const o = m as Record<string, unknown>;
    switch (o.t) {
        case "join":
            return typeof o.board === "string" && BOARD_ID.test(o.board) && isId(o.session)
                ? (o as ClientMessage)
                : null;
        case "ops":
            return Number.isSafeInteger(o.batch) && (o.batch as number) > 0 &&
                Array.isArray(o.ops) && o.ops.length <= MAX_OPS_PER_BATCH && o.ops.every(validOp)
                ? (o as ClientMessage)
                : null;
        case "cursor":
            return isNum(o.x) && isNum(o.y) ? (o as ClientMessage) : null;
        case "ping":
            return o as ClientMessage;
        default:
            return null;
    }
}

// ---------------------------------------------------------------- the server

type Client = {
    id: string;
    socket: WebSocket;
    /** Who this is, from the session. Null until checked; unchecked sockets do nothing. */
    me: User | null;
    /** The session's hash, so signing out can find this socket. */
    sessionHash: string | null;
    board: string | null;
    /** On `board`, from the room's members. Only owners and editors may write (slice 3). */
    role: Role | null;
    user: User | null;
    session: string | null;
    /** Board events that arrived before this client's snapshot was sent. */
    early: Applied[] | null;
    /** The snapshot's position: earlier events are already in it. */
    snapSeq: number;
};

export type SyncServer = http.Server & { auth: AuthStore; rooms: RoomStore };

/**
 * `now`: the rooms' clock (invite expiry). Tests pass `() => Date.now() + skew`, never
 * a fixed date: Redis expires invite keys by its own clock (align P9).
 */
export function createSyncServer(options: { redisUrl?: string; auth?: AuthConfig; now?: () => number } = {}): SyncServer {
    const instance = randomUUID();
    const rooms = new Map<string, Set<Client>>();
    const clients = new Set<Client>();
    const cfg = options.auth ?? configFromEnv();

    const send = (client: Client, msg: ServerMessage) => {
        if (client.socket.readyState === WebSocket.OPEN) client.socket.send(JSON.stringify(msg));
    };

    const deliverApplied = (c: Client, e: Applied) => {
        // By session, not socket: a batch sent before a reconnect is acked on the new socket.
        if (e.session === c.session) send(c, e.refused ? { t: "ack", batch: e.batch, refused: true } : { t: "ack", batch: e.batch });
        else if (e.seq > c.snapSeq && e.ops.length) send(c, { t: "ops", ops: e.ops, from: e.from });
    };

    const deliverPresence = (board: string, msg: ServerMessage, exceptSocket: string) => {
        const room = rooms.get(board);
        if (room) for (const c of room) if (c.id !== exceptSocket) send(c, msg);
    };

    const events: StoreEvents = {
        applied(e) {
            const room = rooms.get(e.board);
            if (!room) return;
            for (const c of room) {
                if (c.early) c.early.push(e);
                else deliverApplied(c, e);
            }
        },
        presence: (p) => deliverPresence(p.board, p.msg, p.exceptSocket),
        revoked(hash) {
            for (const c of clients) if (c.sessionHash === hash) c.socket.close(CLOSE_SIGNED_OUT, "signed-out");
        },
    };
    let store: Store;
    let auth: AuthStore;
    let roomStore: RoomStore;
    if (options.redisUrl) {
        const r = redisStore(options.redisUrl, instance, events);
        store = r;
        auth = redisAuthStore(r.redis);
        roomStore = redisRoomStore(r.redis, boardDataKeys, options.now);
    } else {
        // The sync store needs the room store's members, and the room store needs to know
        // which boards have data: the closure reads `memRooms` when called, after both exist.
        const m = memoryStore(events, (board, uid) => canWrite(memRooms.roleOf(board, uid)));
        const memRooms = memoryRoomStore((board) => m.has(board), options.now);
        store = m;
        auth = memoryAuthStore((hash) => events.revoked(hash));
        roomStore = memRooms;
    }

    const presence = (board: string, msg: ServerMessage, exceptSocket: string) => {
        deliverPresence(board, msg, exceptSocket);
        store.publishPresence({ origin: instance, board, msg, exceptSocket });
    };

    async function handle(client: Client, msg: ClientMessage): Promise<void> {
        if (msg.t === "ping") return send(client, { t: "pong" });

        if (msg.t === "join") {
            if (client.board) return; // one board per connection
            // Before anything else: a refused socket never joins the room set (ADR 0006).
            // Not a member and no such room look the same, so nobody learns which rooms exist.
            const access = await roomStore.access(msg.board, client.me!.id);
            if (!access) return client.socket.close(CLOSE_NO_ACCESS, "no-access");
            if (client.socket.readyState !== WebSocket.OPEN) return;
            client.board = msg.board;
            client.role = access.role;
            client.user = client.me;
            client.session = msg.session;
            client.early = [];
            let room = rooms.get(msg.board);
            if (!room) rooms.set(msg.board, (room = new Set()));
            room.add(client); // before loading, so no event between the two is missed
            const snap = await store.load(msg.board, msg.session);
            client.snapSeq = snap.seq;
            send(client, { t: "snapshot", shapes: snap.shapes, acked: snap.acked, role: access.role, room: { name: access.name } });
            const early = client.early;
            client.early = null;
            for (const e of early) deliverApplied(client, e);
            return;
        }

        const { board, user, session } = client;
        if (!board || !user || !session || client.early) return;

        if (msg.t === "ops") await store.apply(board, session, msg.batch, msg.ops, user.id);
        else if (msg.t === "cursor") presence(board, { t: "cursor", user, x: msg.x, y: msg.y }, client.id);
    }

    const server = http.createServer((req, res) => {
        handleHttp(auth, cfg, req, res)
            .then((handled) => handled || handleRooms(roomStore, auth, cfg, req, res))
            .then((handled) => {
                if (handled) return;
                res.writeHead(426, { "content-type": "text/plain" });
                res.end("WebSocket endpoint. Connect with ws(s)://…/api/ws\n");
            })
            .catch((e) => {
                console.error("[http]", e);
                if (!res.headersSent) res.writeHead(500);
                res.end();
            });
    });

    const wss = new WebSocketServer({ server, maxPayload: 2 * 1024 * 1024 });

    wss.on("connection", (socket, req) => {
        const client: Client = {
            id: randomUUID(), socket, me: null, sessionHash: null, board: null, role: null, user: null, session: null, early: null, snapSeq: 0,
        };
        clients.add(client);
        // The upgrade is accepted and then closed, not refused: a refused upgrade reaches
        // the browser as 1006, the same as a network drop, and it would retry forever.
        const authenticate = async () => {
            if (!sameOrigin(req)) return socket.close(CLOSE_POLICY, "origin");
            const who = await identify(auth, cfg, req);
            if (!who) return socket.close(CLOSE_SIGNED_OUT, "signed-out");
            const { id, name, color } = toMe(who.user);
            client.me = { id, name, color };
            client.sessionHash = who.session.hash;
        };
        // Messages are handled one at a time per socket, so a batch can't overtake the
        // join, and nothing is handled before the socket is checked.
        let queue: Promise<unknown> = authenticate().catch((e) => {
            console.error("[auth]", e);
            socket.close(1011, "error");
        });

        socket.on("message", (data) => {
            const msg = parse(data.toString());
            if (!msg) return;
            if (socket.readyState !== WebSocket.OPEN) return;
            queue = queue.then(() => (client.me ? handle(client, msg) : undefined)).catch((e) => console.error("[ws]", e));
        });

        socket.on("close", () => {
            clients.delete(client);
            const { board, user } = client;
            if (!board) return;
            const room = rooms.get(board);
            room?.delete(client);
            if (room && room.size === 0) rooms.delete(board);
            if (user) presence(board, { t: "leave", userId: user.id }, client.id);
        });

        socket.on("error", () => socket.terminate());
    });

    server.on("close", () => {
        for (const c of wss.clients) c.terminate();
        store.close();
    });
    return Object.assign(server, { auth, rooms: roomStore });
}

export default createSyncServer({ redisUrl: process.env.REDIS_URL ?? process.env.KV_URL });
