// Shared by the server tests: real servers, real sockets, real clients
// (client/src/doc.ts), signed in through the store.
//
// The Redis runs need Redis on localhost:6379 (docker run -d -p 6379:6379 redis:8-alpine)
// and are skipped without it.

import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Redis } from "ioredis";
import { WebSocket } from "ws";
import type { AuthConfig } from "../api/_lib/auth.ts";
import { createSyncServer, type SyncServer } from "../api/ws.ts";
import { createDoc, type Doc } from "../client/src/doc.ts";
import type { ClientMessage, Op, ServerMessage } from "../shared/protocol.ts";

export const REDIS_URL = "redis://localhost:6379";
export const redisUp = await (async () => {
    const r = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 0, retryStrategy: () => null });
    try {
        await r.connect();
        await r.ping();
        return true;
    } catch {
        return false;
    } finally {
        r.disconnect();
    }
})();

export const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Plain-http origin, so the session cookie is `sid`. No providers: tests sign in through the store. */
export const AUTH: AuthConfig = { publicOrigin: "http://localhost", keys: {}, fetch: globalThis.fetch };
export const serve = async (opts: { redisUrl?: string; now?: () => number } = {}) => {
    const s = createSyncServer({ ...opts, auth: AUTH });
    await new Promise<void>((r) => s.listen(0, r));
    return { server: s, url: `ws://localhost:${(s.address() as AddressInfo).port}/api/ws` };
};

/** A user with a live session, as the sign-in callback would leave them. Returns the Cookie header. */
export async function signIn(server: SyncServer, subject = randomUUID()): Promise<{ cookie: string; uid: string; token: string }> {
    const user = await server.auth.upsertUser({ provider: "github", subject, name: "t", email: null, avatar: null });
    const token = await server.auth.createSession(user.id);
    return { cookie: `sid=${token}`, uid: user.id, token };
}

/** What a browser page on the server's own origin sends on the handshake. */
export const headersFor = (url: string, cookie: string | null, origin?: string) => ({
    origin: origin ?? `http://${new URL(url).host}`,
    ...(cookie ? { cookie } : {}),
});

/** Open a socket and report how it was closed, without joining. */
export function closeOf(url: string, cookie: string | null, origin?: string): Promise<{ code: number; reason: string }> {
    return new Promise((resolve) => {
        const ws = new WebSocket(url, { headers: headersFor(url, cookie, origin) });
        ws.on("close", (code, reason) => resolve({ code, reason: reason.toString() }));
    });
}

export type Client = {
    doc: Doc;
    /** Hold incoming board messages: the client hasn't heard them yet. */
    hold: boolean;
    release(): void;
    /** Drop the connection: undelivered messages are lost, and batches flushed while dropped never leave. */
    drop(): void;
    reconnect(): Promise<void>;
    close(): void;
    /** Every ack this client has handled, in order. */
    acks: { batch: number; refused: boolean }[];
};

export async function connect(url: string, board: string, cookie: string): Promise<Client> {
    const session = randomUUID();
    let ws!: WebSocket;
    let online = false;
    const inbox: ServerMessage[] = [];
    const handle = (m: ServerMessage) => {
        if (m.t === "ops") c.doc.receive(m.ops);
        if (m.t === "ack") {
            c.acks.push({ batch: m.batch, refused: m.refused === true });
            c.doc.ack(m.batch, m.refused === true);
        }
    };
    const open = async () => {
        ws = new WebSocket(url, { headers: headersFor(url, cookie) });
        const socket = ws;
        let ready!: () => void;
        const loaded = new Promise<void>((r) => (ready = r));
        socket.onmessage = (e) => {
            if (socket !== ws) return;
            const m = JSON.parse(String(e.data)) as ServerMessage;
            if (m.t === "snapshot") {
                online = true;
                c.doc.load(m.shapes, m.acked);
                ready();
            } else if (c.hold) inbox.push(m);
            else handle(m);
        };
        await new Promise((r) => (socket.onopen = r));
        const join: ClientMessage = { t: "join", board, session };
        socket.send(JSON.stringify(join));
        await loaded;
    };
    const c: Client = {
        doc: createDoc({
            send(batch: number, ops: Op[]) {
                if (online) ws.send(JSON.stringify({ t: "ops", batch, ops } satisfies ClientMessage));
            },
            changed() {},
            unsent() {},
        }),
        hold: false,
        release() {
            c.hold = false;
            for (const m of inbox.splice(0)) handle(m);
        },
        drop() {
            online = false;
            ws.close();
            inbox.length = 0; // whatever the dead socket had not delivered is gone
            c.hold = false;
        },
        reconnect: open,
        close: () => ws.close(),
        acks: [],
    };
    await open();
    return c;
}

/** The plain-http base of a test server, from its ws:// url. */
export const httpBase = (wsUrl: string) => wsUrl.replace(/^ws/, "http").replace(/\/api\/ws$/, "");

/** A request as a page on the server's own origin would make it (unless `origin` says otherwise). */
export async function request(
    wsUrl: string,
    path: string,
    opts: { method?: string; cookie?: string | null; origin?: string | null; body?: string } = {},
): Promise<{ status: number; json: unknown }> {
    const base = httpBase(wsUrl);
    const headers: Record<string, string> = {};
    if (opts.cookie) headers.cookie = opts.cookie;
    const origin = opts.origin === undefined ? base : opts.origin;
    if (origin) headers.origin = origin;
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(base + path, { method: opts.method ?? "GET", headers, body: opts.body });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
}

/**
 * Join a board and report what happened: the snapshot, or how the socket was closed,
 * and every message heard until `listenMs` after that. Doesn't hang on a refusal.
 */
export function tryJoin(
    url: string,
    board: string,
    cookie: string,
    listenMs = 0,
): Promise<{ snapshot: Extract<ServerMessage, { t: "snapshot" }> | null; closed: number | null; heard: ServerMessage[]; ws: WebSocket }> {
    return new Promise((resolve) => {
        const ws = new WebSocket(url, { headers: headersFor(url, cookie) });
        const heard: ServerMessage[] = [];
        let snapshot: Extract<ServerMessage, { t: "snapshot" }> | null = null;
        let closed: number | null = null;
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            setTimeout(() => resolve({ snapshot, closed, heard, ws }), listenMs);
        };
        ws.on("open", () => ws.send(JSON.stringify({ t: "join", board, session: randomUUID() } satisfies ClientMessage)));
        ws.on("message", (raw) => {
            const m = JSON.parse(String(raw)) as ServerMessage;
            heard.push(m);
            if (m.t === "snapshot") {
                snapshot = m;
                finish();
            }
        });
        ws.on("close", (code) => {
            closed = code;
            finish();
        });
    });
}
