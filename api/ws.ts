// The sync server: one WebSocket endpoint, rooms keyed by board id.
//
// Runs two ways:
//   - Vercel Function at /api/ws: Vercel calls the exported http.Server
//     (docs: vercel.com/docs/functions/websockets).
//   - Plain Node: server/dev.ts imports this and calls listen().
//
// Vercel instances share no memory, and a client may land on any instance. With
// REDIS_URL set, board contents live in a Redis hash and every message is also
// published on a Redis channel, so other instances relay it to their sockets.
// Without it, everything stays in this process (fine for local dev and a single
// long-running server).
//
// Only `import type` from outside api/: runtime imports there aren't bundled.

import http from "node:http";
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { WebSocket, WebSocketServer } from "ws";
import type { ClientMessage, ServerMessage, Shape, User } from "../shared/protocol.ts";

const BOARD_ID = /^[A-Za-z0-9_-]{4,64}$/;
const MAX_SHAPES_PER_MESSAGE = 500;
const MAX_SHAPES_PER_BOARD = 20_000;
const INSTANCE = randomUUID();

// ---------------------------------------------------------------- storage + fan-out

type Relay = { origin: string; board: string; msg: ServerMessage; exceptSocket?: string };

interface Backend {
    load(board: string): Promise<Shape[]>;
    put(board: string, shapes: Shape[]): Promise<void>;
    del(board: string, ids: string[]): Promise<void>;
    /** Tell other instances. Local sockets are handled by the caller. */
    publish(relay: Relay): void;
}

function memoryBackend(): Backend {
    const boards = new Map<string, Map<string, Shape>>();
    const board = (id: string) => {
        let b = boards.get(id);
        if (!b) boards.set(id, (b = new Map()));
        return b;
    };
    return {
        async load(id) {
            return [...board(id).values()];
        },
        async put(id, shapes) {
            const b = board(id);
            for (const s of shapes) if (b.size < MAX_SHAPES_PER_BOARD || b.has(s.id)) b.set(s.id, s);
        },
        async del(id, ids) {
            const b = board(id);
            for (const i of ids) b.delete(i);
        },
        publish() {},
    };
}

function redisBackend(url: string, onRelay: (relay: Relay) => void): Backend {
    const key = (board: string) => `wb:board:${board}`;
    const CHANNEL = "wb:relay";
    const redis = new Redis(url, { maxRetriesPerRequest: 3, lazyConnect: false });
    // A subscribed connection can't run other commands, so it gets its own.
    const sub = new Redis(url, { maxRetriesPerRequest: null });
    redis.on("error", (e) => console.error("[redis]", e.message));
    sub.on("error", (e) => console.error("[redis sub]", e.message));
    void sub.subscribe(CHANNEL);
    sub.on("message", (_channel, raw) => {
        try {
            const relay = JSON.parse(raw) as Relay;
            if (relay.origin !== INSTANCE) onRelay(relay);
        } catch {
            // ignore malformed
        }
    });
    return {
        async load(board) {
            const all = await redis.hvals(key(board));
            return all.map((v) => JSON.parse(v) as Shape);
        },
        async put(board, shapes) {
            if (shapes.length === 0) return;
            const size = await redis.hlen(key(board));
            if (size >= MAX_SHAPES_PER_BOARD) return;
            const args: string[] = [];
            for (const s of shapes) args.push(s.id, JSON.stringify(s));
            await redis.hset(key(board), ...args);
        },
        async del(board, ids) {
            if (ids.length) await redis.hdel(key(board), ...ids);
        },
        publish(relay) {
            redis.publish(CHANNEL, JSON.stringify(relay)).catch((e) => console.error("[redis publish]", e));
        },
    };
}

// ---------------------------------------------------------------- rooms

type Client = { id: string; socket: WebSocket; board: string | null; user: User | null };

const rooms = new Map<string, Set<Client>>();

function deliver(board: string, msg: ServerMessage, exceptSocket?: string): void {
    const room = rooms.get(board);
    if (!room) return;
    const data = JSON.stringify(msg);
    for (const c of room) {
        if (c.id !== exceptSocket && c.socket.readyState === WebSocket.OPEN) c.socket.send(data);
    }
}

const redisUrl = process.env.REDIS_URL ?? process.env.KV_URL;
const backend: Backend = redisUrl
    ? redisBackend(redisUrl, (r) => deliver(r.board, r.msg, r.exceptSocket))
    : memoryBackend();

/** Send to everyone on the board, on every instance, except the sender's own socket. */
function broadcast(board: string, msg: ServerMessage, exceptSocket: string): void {
    deliver(board, msg, exceptSocket);
    backend.publish({ origin: INSTANCE, board, msg, exceptSocket });
}

function send(client: Client, msg: ServerMessage): void {
    if (client.socket.readyState === WebSocket.OPEN) client.socket.send(JSON.stringify(msg));
}

// ---------------------------------------------------------------- validation

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const SHAPE_TYPES = new Set(["pen", "rect", "ellipse", "arrow", "text"]);

function validShape(s: unknown): s is Shape {
    if (typeof s !== "object" || s === null) return false;
    const o = s as Record<string, unknown>;
    return (
        isStr(o.id, 64) &&
        typeof o.type === "string" &&
        SHAPE_TYPES.has(o.type) &&
        isNum(o.x) && isNum(o.y) && isNum(o.w) && isNum(o.h) && isNum(o.z) &&
        isNum(o.strokeWidth) &&
        isStr(o.stroke, 32) &&
        typeof o.fill === "boolean" &&
        (o.points === undefined || (Array.isArray(o.points) && o.points.length <= 20_000 && o.points.every(isNum))) &&
        (o.text === undefined || isStr(o.text, 5_000)) &&
        (o.fontSize === undefined || isNum(o.fontSize))
    );
}

function validUser(u: unknown): u is User {
    if (typeof u !== "object" || u === null) return false;
    const o = u as Record<string, unknown>;
    return isStr(o.id, 64) && isStr(o.name, 40) && isStr(o.color, 32);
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
            return typeof o.board === "string" && BOARD_ID.test(o.board) && validUser(o.user)
                ? (o as ClientMessage)
                : null;
        case "put":
            return Array.isArray(o.shapes) && o.shapes.length <= MAX_SHAPES_PER_MESSAGE && o.shapes.every(validShape)
                ? (o as ClientMessage)
                : null;
        case "del":
            return Array.isArray(o.ids) && o.ids.length <= MAX_SHAPES_PER_MESSAGE && o.ids.every((i) => isStr(i, 64))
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

// ---------------------------------------------------------------- connections

async function handle(client: Client, msg: ClientMessage): Promise<void> {
    if (msg.t === "ping") return send(client, { t: "pong" });

    if (msg.t === "join") {
        if (client.board) return; // one board per connection
        client.board = msg.board;
        client.user = msg.user;
        let room = rooms.get(msg.board);
        if (!room) rooms.set(msg.board, (room = new Set()));
        room.add(client);
        send(client, { t: "snapshot", shapes: await backend.load(msg.board) });
        return;
    }

    const { board, user } = client;
    if (!board || !user) return;

    switch (msg.t) {
        case "put":
            await backend.put(board, msg.shapes);
            broadcast(board, { t: "put", shapes: msg.shapes, from: user.id }, client.id);
            break;
        case "del":
            await backend.del(board, msg.ids);
            broadcast(board, { t: "del", ids: msg.ids, from: user.id }, client.id);
            break;
        case "cursor":
            broadcast(board, { t: "cursor", user, x: msg.x, y: msg.y }, client.id);
            break;
    }
}

const server = http.createServer((_req, res) => {
    res.writeHead(426, { "content-type": "text/plain" });
    res.end("WebSocket endpoint. Connect with ws(s)://…/api/ws\n");
});

const wss = new WebSocketServer({ server, maxPayload: 2 * 1024 * 1024 });

wss.on("connection", (socket) => {
    const client: Client = { id: randomUUID(), socket, board: null, user: null };
    // Messages are handled one at a time per socket, so a snapshot can't overtake a put.
    let queue = Promise.resolve();

    socket.on("message", (data) => {
        const msg = parse(data.toString());
        if (!msg) return;
        queue = queue.then(() => handle(client, msg)).catch((e) => console.error("[ws]", e));
    });

    socket.on("close", () => {
        const { board, user } = client;
        if (!board) return;
        const room = rooms.get(board);
        room?.delete(client);
        if (room && room.size === 0) rooms.delete(board);
        if (user) broadcast(board, { t: "leave", userId: user.id }, client.id);
    });

    socket.on("error", () => socket.terminate());
});

export default server;
