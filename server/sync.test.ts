// Several real clients (client/src/doc.ts) against the real server over real
// WebSockets: every failure the naive sync showed (arc sync-model, brainstorm §1),
// run against one in-memory server and against two instances sharing Redis.
//
// The Redis runs need Redis on localhost:6379 (docker run -d -p 6379:6379 redis:8-alpine)
// and are skipped without it.

import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { WebSocket } from "ws";
import type { AuthConfig } from "../api/_lib/auth.ts";
import { createSyncServer, type SyncServer } from "../api/ws.ts";
import { createDoc, type Doc } from "../client/src/doc.ts";
import type { ClientMessage, Op, ServerMessage, Shape } from "../shared/protocol.ts";

const REDIS_URL = "redis://localhost:6379";
const redisUp = await (async () => {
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

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Plain-http origin, so the session cookie is `sid`. No providers: tests sign in through the store. */
const AUTH: AuthConfig = { publicOrigin: "http://localhost", keys: {}, fetch: globalThis.fetch };
const serve = async (opts: { redisUrl?: string } = {}) => {
    const s = createSyncServer({ ...opts, auth: AUTH });
    await new Promise<void>((r) => s.listen(0, r));
    return { server: s, url: `ws://localhost:${(s.address() as AddressInfo).port}/api/ws` };
};

/** A user with a live session, as the sign-in callback would leave them. Returns the Cookie header. */
async function signIn(server: SyncServer, subject = randomUUID()): Promise<{ cookie: string; uid: string; token: string }> {
    const user = await server.auth.upsertUser({ provider: "github", subject, name: "t", email: null, avatar: null });
    const token = await server.auth.createSession(user.id);
    return { cookie: `sid=${token}`, uid: user.id, token };
}

/** What a browser page on the server's own origin sends on the handshake. */
const headersFor = (url: string, cookie: string | null, origin?: string) => ({
    origin: origin ?? `http://${new URL(url).host}`,
    ...(cookie ? { cookie } : {}),
});

/** Open a socket and report how it was closed, without joining. */
function closeOf(url: string, cookie: string | null, origin?: string): Promise<{ code: number; reason: string }> {
    return new Promise((resolve) => {
        const ws = new WebSocket(url, { headers: headersFor(url, cookie, origin) });
        ws.on("close", (code, reason) => resolve({ code, reason: reason.toString() }));
    });
}

type Client = {
    doc: Doc;
    /** Hold incoming board messages: the client hasn't heard them yet. */
    hold: boolean;
    release(): void;
    /** Drop the connection: undelivered messages are lost, and batches flushed while dropped never leave. */
    drop(): void;
    reconnect(): Promise<void>;
    close(): void;
};

async function connect(url: string, board: string, cookie: string): Promise<Client> {
    const session = randomUUID();
    let ws!: WebSocket;
    let online = false;
    const inbox: ServerMessage[] = [];
    const handle = (m: ServerMessage) => {
        if (m.t === "ops") c.doc.receive(m.ops);
        if (m.t === "ack") c.doc.ack(m.batch);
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
    };
    await open();
    return c;
}

const rect = (patch: Partial<Shape> = {}): Shape => ({
    id: "r", type: "rect", x: 0, y: 0, w: 100, h: 50, stroke: "#1e1e1e", fill: false, strokeWidth: 2, z: 0, ...patch,
});
const RED = "#e5484d";

describe.each([
    { mode: "one server, in memory", instances: 1, redis: false },
    { mode: "two instances sharing Redis", instances: 2, redis: true },
])("sync: $mode", ({ instances, redis }) => {
    const servers: SyncServer[] = [];
    const urls: string[] = [];
    let cookie = "";
    const open: Client[] = [];
    /** Messages need longer through Redis. */
    const wait = redis ? 120 : 40;

    beforeAll(async () => {
        if (redis && !redisUp) return;
        for (let i = 0; i < instances; i++) {
            const { server, url } = await serve(redis ? { redisUrl: REDIS_URL } : {});
            servers.push(server);
            urls.push(url);
        }
        // Sessions live in the shared store, so one sign-in works on every instance.
        cookie = (await signIn(servers[0]!)).cookie;
    });
    afterAll(async () => {
        for (const c of open) c.close();
        for (const s of servers) s.close();
    });

    /** A client on instance `i` (round-robin when there are two). */
    const join = async (board: string, i: number) => {
        const c = await connect(urls[i % urls.length]!, board, cookie);
        open.push(c);
        return c;
    };

    /** Flush everyone, let messages land, then check every client and a fresh reload agree. */
    async function settle(board: string, clients: Client[]): Promise<Shape | undefined> {
        for (const c of clients) c.release();
        for (const c of clients) c.doc.flush();
        await tick(wait);
        const reload = await join(board, 1);
        const views = [...clients, reload].map((c) => c.doc.get("r"));
        for (const v of views) expect(v).toEqual(views[0]);
        return views[0];
    }

    /** A on instance 0 and B on instance 1, both holding the rect. */
    async function pair() {
        const board = `t-${randomUUID().slice(0, 8)}`;
        const a = await join(board, 0);
        a.doc.commit([rect()], []);
        a.doc.flush();
        await tick(wait);
        const b = await join(board, 1);
        return { board, a, b };
    }

    const t = redis && !redisUp ? test.skip : test;

    t("1. A moves while B recolours: both survive", async () => {
        const { board, a, b } = await pair();
        a.hold = b.hold = true;
        a.doc.commit([{ ...a.doc.get("r")!, x: 300 }], []);
        a.doc.flush();
        b.doc.commit([{ ...b.doc.get("r")!, stroke: RED }], []);
        expect(await settle(board, [a, b])).toMatchObject({ x: 300, stroke: RED });
    });

    t("2. both move at once: one position wins everywhere", async () => {
        const { board, a, b } = await pair();
        a.hold = b.hold = true;
        a.doc.commit([{ ...a.doc.get("r")!, x: 300 }], []);
        a.doc.flush();
        await tick(wait);
        b.doc.commit([{ ...b.doc.get("r")!, x: 700 }], []);
        expect(await settle(board, [a, b])).toMatchObject({ x: 700 });
    });

    t("3. A deletes while B moves: delete wins everywhere", async () => {
        const { board, a, b } = await pair();
        a.hold = b.hold = true;
        a.doc.commit([], ["r"]);
        a.doc.flush();
        await tick(wait);
        b.doc.commit([{ ...b.doc.get("r")!, x: 300 }], []);
        expect(await settle(board, [a, b])).toBeUndefined();
    });

    t("4. A's undo keeps B's later recolour", async () => {
        const { board, a, b } = await pair();
        a.doc.commit([{ ...a.doc.get("r")!, x: 300 }], []);
        await settle(board, [a, b]);
        b.doc.commit([{ ...b.doc.get("r")!, stroke: RED }], []);
        await settle(board, [a, b]);
        a.doc.undo();
        expect(await settle(board, [a, b])).toMatchObject({ x: 0, stroke: RED });
    });

    t("5. A deletes, B moves unaware, A undoes: the shape comes back once, everywhere", async () => {
        const { board, a, b } = await pair();
        b.hold = true;
        a.doc.commit([], ["r"]);
        a.doc.flush();
        await tick(wait);
        b.doc.commit([{ ...b.doc.get("r")!, x: 300 }], []);
        await settle(board, [a, b]);
        a.doc.undo();
        expect(await settle(board, [a, b])).toMatchObject({ x: 0 });
    });

    t("6. A recolours while offline, B moves, A reconnects: both survive", async () => {
        const { board, a, b } = await pair();
        a.drop();
        a.doc.commit([{ ...a.doc.get("r")!, stroke: RED }], []);
        a.doc.flush(); // lost on the wire
        b.doc.commit([{ ...b.doc.get("r")!, x: 300 }], []);
        b.doc.flush();
        await tick(wait);
        await a.reconnect();
        expect(await settle(board, [a, b])).toMatchObject({ x: 300, stroke: RED });
    });

    t("7. A recolours while B drags: the drop keeps the colour", async () => {
        const { board, a, b } = await pair();
        b.doc.preview([{ ...b.doc.get("r")!, x: 100 }]); // tools.ts builds drags from the current shape
        b.doc.flush();
        a.doc.commit([{ ...a.doc.get("r")!, stroke: RED }], []);
        await settle(board, [a, b]);
        const cur = b.doc.get("r")!;
        b.doc.commit([{ ...cur, x: 200 }], [], new Map([["r", { ...cur, x: 0 }]]));
        expect(await settle(board, [a, b])).toMatchObject({ x: 200, stroke: RED });
    });

    t("8. simultaneous writers on different instances, with watchers on both: everyone agrees", async () => {
        for (let run = 0; run < 10; run++) {
            const { board, a, b } = await pair();
            const c = await join(board, 0), d = await join(board, 1);
            a.doc.commit([{ ...a.doc.get("r")!, x: 1 }], []);
            b.doc.commit([{ ...b.doc.get("r")!, x: 2 }], []);
            a.doc.flush();
            b.doc.flush();
            await settle(board, [a, b, c, d]);
        }
    });

    t("9. an edit that landed before the connection dropped is not applied again", async () => {
        const { board, a, b } = await pair();
        a.hold = true;
        a.doc.commit([{ ...a.doc.get("r")!, x: 5 }], []);
        a.doc.flush();
        await tick(wait); // landed on the server…
        a.drop(); // …but the connection died before A heard the ack
        b.doc.commit([{ ...b.doc.get("r")!, x: 40 }], []);
        b.doc.flush();
        await tick(wait);
        await a.reconnect();
        expect(await settle(board, [a, b])).toMatchObject({ x: 40 });
    });
});

describe.skipIf(!redisUp)("Redis storage", () => {
    test("a board saved in the old whole-shape format loads", async () => {
        const board = `old-${randomUUID().slice(0, 8)}`;
        const r = new Redis(REDIS_URL);
        await r.hset(`wb:board:${board}`, "r", JSON.stringify(rect({ x: 12, points: undefined })));
        const { server: s, url } = await serve({ redisUrl: REDIS_URL });
        const c = await connect(url, board, (await signIn(s)).cookie);
        expect(c.doc.get("r")).toEqual(rect({ x: 12 }));
        expect(await r.exists(`wb:board:${board}`)).toBe(0);
        c.close();
        s.close();
        r.disconnect();
    });

    test("values come back exactly as written: no precision lost in Lua", async () => {
        const board = `num-${randomUUID().slice(0, 8)}`;
        const { server: s, url } = await serve({ redisUrl: REDIS_URL });
        const { cookie } = await signIn(s);
        const a = await connect(url, board, cookie);
        const shape = rect({ x: 0.1 + 0.2, y: -123.45678901234567, type: "pen", points: [0, 0, 1 / 3, 2 / 3] });
        a.doc.commit([shape], []);
        a.doc.flush();
        await tick(150);
        const reload = await connect(url, board, cookie);
        expect(reload.doc.get("r")).toEqual(shape);
        a.close();
        reload.close();
        s.close();
    });
});

// ---------------------------------------------------------------- identity (ADR 0005)

describe.each([
    { mode: "in memory", redis: false },
    { mode: "two instances sharing Redis", redis: true },
])("identity: $mode", ({ redis }) => {
    const opts = redis ? { redisUrl: REDIS_URL } : {};
    const t = redis && !redisUp ? test.skip : test;
    const wait = redis ? 120 : 40;

    t("a socket without a session is closed 4401 before it can join", async () => {
        const { server, url } = await serve(opts);
        expect(await closeOf(url, null)).toEqual({ code: 4401, reason: "signed-out" });
        expect(await closeOf(url, "sid=not-a-real-token")).toEqual({ code: 4401, reason: "signed-out" });
        server.close();
    });

    t("a socket from another site is refused even with a valid cookie", async () => {
        const { server, url } = await serve(opts);
        const { cookie } = await signIn(server);
        expect((await closeOf(url, cookie, "https://evil.example")).code).toBe(1008);
        server.close();
    });

    t("who sent an edit comes from the session, not from what the client claims", async () => {
        const { server, url } = await serve(opts);
        const a = await signIn(server);
        const b = await signIn(server);
        const board = `id-${randomUUID().slice(0, 8)}`;
        const heard: ServerMessage[] = [];
        const open = (cookie: string, onMsg?: (m: ServerMessage) => void) =>
            new Promise<WebSocket>((resolve) => {
                const ws = new WebSocket(url, { headers: headersFor(url, cookie) });
                ws.on("open", () =>
                    // A client lying about who it is: `user` isn't part of join any more and is ignored.
                    ws.send(JSON.stringify({ t: "join", board, session: randomUUID(), user: { id: "mallory", name: "x", color: "#000" } })),
                );
                ws.on("message", (raw) => {
                    const m = JSON.parse(String(raw)) as ServerMessage;
                    if (m.t === "snapshot") resolve(ws);
                    else onMsg?.(m);
                });
            });
        const wa = await open(a.cookie);
        const wb = await open(b.cookie, (m) => heard.push(m));
        wa.send(JSON.stringify({ t: "ops", batch: 1, ops: [{ k: "put", shape: rect() }] }));
        wa.send(JSON.stringify({ t: "cursor", x: 1, y: 2 }));
        await tick(wait);
        expect(heard.find((m) => m.t === "ops")).toMatchObject({ from: a.uid });
        expect(heard.find((m) => m.t === "cursor")).toMatchObject({ user: { id: a.uid } });
        wa.close();
        wb.close();
        server.close();
    });

    t("signing out closes that session's sockets with 4401, on every instance, and no one else's", async () => {
        const one = await serve(opts);
        const two = redis ? await serve(opts) : one;
        const a = await signIn(one.server);
        const b = await signIn(one.server);
        const closed: Record<string, number> = {};
        const open = (name: string, url: string, cookie: string) =>
            new Promise<WebSocket>((resolve) => {
                const ws = new WebSocket(url, { headers: headersFor(url, cookie) });
                ws.on("open", () => resolve(ws));
                ws.on("close", (code) => (closed[name] = code));
            });
        await open("a-here", one.url, a.cookie);
        await open("a-there", two.url, a.cookie); // the same person in another tab, maybe another instance
        const wb = await open("b", one.url, b.cookie);
        await tick(wait);
        await one.server.auth.deleteSession(a.token);
        await tick(wait);
        expect(closed).toEqual({ "a-here": 4401, "a-there": 4401 });
        expect(await closeOf(one.url, a.cookie)).toMatchObject({ code: 4401 }); // and it can't come back
        wb.close();
        one.server.close();
        if (two !== one) two.server.close();
    });
});
