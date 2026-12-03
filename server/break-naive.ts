// Break-it session for the sync-model arc (docs/phases/2026-12-03-sync-model).
// Drives several real client Docs against the real server (memory backend) over real
// WebSockets, holding messages back to force specific timings. Prints what each
// client, and a fresh reload, ends up seeing. Run: node server/break-naive.ts

import type { AddressInfo } from "node:net";
import server from "../api/ws.ts";
import { createDoc, type Doc } from "../client/src/doc.ts";
import type { ClientMessage, ServerMessage, Shape } from "../shared/protocol.ts";

await new Promise<void>((r) => server.listen(0, r));
const url = `ws://localhost:${(server.address() as AddressInfo).port}/api/ws`;
const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));

type Client = {
    doc: Doc;
    /** Hold incoming messages (simulates download latency). */
    holdIn: boolean;
    inbox: ServerMessage[];
    release(): void;
    /** Simulate a dropped connection: sends go to `offline` like net.ts `pending`. */
    online: boolean;
    offline: ClientMessage[];
    reconnect(): Promise<void>;
    close(): void;
};

async function client(board: string, name: string): Promise<Client> {
    let ws!: WebSocket;
    const c = {} as Client;
    const handle = (msg: ServerMessage) => {
        if (msg.t === "snapshot") c.doc.load(msg.shapes);
        else if (msg.t === "put") c.doc.applyRemote(msg.shapes, []);
        else if (msg.t === "del") c.doc.applyRemote([], msg.ids);
    };
    const open = async () => {
        ws = new WebSocket(url);
        let snap!: () => void;
        const gotSnapshot = new Promise<void>((r) => (snap = r));
        ws.onmessage = (e) => {
            const msg = JSON.parse(String(e.data)) as ServerMessage;
            if (msg.t === "snapshot") {
                handle(msg);
                // net.ts: replay offline edits on top of the snapshot, in order.
                for (const m of c.offline.splice(0)) {
                    ws.send(JSON.stringify(m));
                    if (m.t === "put") c.doc.applyRemote(m.shapes, []);
                    if (m.t === "del") c.doc.applyRemote([], m.ids);
                }
                snap();
            } else if (c.holdIn) c.inbox.push(msg);
            else handle(msg);
        };
        await new Promise((r) => (ws.onopen = r));
        ws.send(JSON.stringify({ t: "join", board, user: { id: name, name, color: "#000000" } }));
        await gotSnapshot;
    };
    Object.assign(c, {
        holdIn: false,
        inbox: [],
        online: true,
        offline: [],
        release() {
            c.holdIn = false;
            for (const m of c.inbox.splice(0)) handle(m);
        },
        async reconnect() {
            c.online = true;
            await open();
        },
        close() {
            c.online = false;
            ws.close();
        },
    });
    c.doc = createDoc((out) => {
        const msgs: ClientMessage[] = [];
        if (out.put.length) msgs.push({ t: "put", shapes: out.put });
        if (out.del.length) msgs.push({ t: "del", ids: out.del });
        for (const m of msgs) {
            if (c.online) ws.send(JSON.stringify(m));
            else c.offline.push(m);
        }
    }, () => {});
    await open();
    return c;
}

const rect = (patch: Partial<Shape> = {}): Shape => ({
    id: "r", type: "rect", x: 0, y: 0, w: 100, h: 50, stroke: "#1e1e1e", fill: false, strokeWidth: 2, z: 0, ...patch,
});
const show = (s: Shape | undefined) => (s ? `x=${s.x} stroke=${s.stroke}` : "(deleted)");

let n = 0;
async function scenario(title: string, run: (board: string) => Promise<Client[]>) {
    const board = `break-${++n}-${Date.now()}`;
    const clients = await run(board);
    await tick();
    const reload = await client(board, "reload");
    const rows = [...clients.map((c, i) => [String.fromCharCode(65 + i), c] as const), ["reload", reload] as const];
    const views = rows.map(([label, c]) => `${label}: ${show(c.doc.get("r"))}`);
    const agree = new Set(rows.map(([, c]) => show(c.doc.get("r")))).size === 1;
    console.log(`\n${n}. ${title}\n   ${views.join("\n   ")}\n   → ${agree ? "converged" : "DIVERGED"}`);
    for (const [, c] of rows) c.close();
}

/** A and B on one board, both already holding the rect. */
async function pair(board: string) {
    const a = await client(board, "A");
    a.doc.commit([rect()], []);
    await tick();
    const b = await client(board, "B");
    return [a, b] as const;
}

await scenario("A moves, B recolours, at the same moment (A's message reaches the server first)", async (board) => {
    const [a, b] = await pair(board);
    a.holdIn = b.holdIn = true;
    a.doc.commit([rect({ x: 300 })], []);
    await tick(20);
    b.doc.commit([rect({ stroke: "#e5484d" })], []);
    await tick();
    a.release();
    b.release();
    return [a, b];
});

await scenario("A and B both move it, at the same moment", async (board) => {
    const [a, b] = await pair(board);
    a.holdIn = b.holdIn = true;
    a.doc.commit([rect({ x: 300 })], []);
    await tick(20);
    b.doc.commit([rect({ x: 700 })], []);
    await tick();
    a.release();
    b.release();
    return [a, b];
});

await scenario("A deletes, B moves, at the same moment (delete reaches the server first)", async (board) => {
    const [a, b] = await pair(board);
    a.holdIn = b.holdIn = true;
    a.doc.commit([], ["r"]);
    await tick(20);
    b.doc.commit([rect({ x: 300 })], []);
    await tick();
    a.release();
    b.release();
    return [a, b];
});

await scenario("A moves it; later B recolours it; then A presses undo", async (board) => {
    const [a, b] = await pair(board);
    a.doc.commit([rect({ x: 300 })], []);
    await tick();
    b.doc.commit([{ ...b.doc.get("r")!, stroke: "#e5484d" }], []);
    await tick();
    a.doc.undo();
    return [a, b];
});

await scenario("A deletes it; B moves it (B hasn't seen the delete yet); A undoes the delete", async (board) => {
    const [a, b] = await pair(board);
    b.holdIn = true;
    a.doc.commit([], ["r"]);
    await tick();
    b.doc.commit([rect({ x: 300 })], []);
    await tick();
    b.release();
    await tick();
    a.doc.undo();
    return [a, b];
});

await scenario("A loses its connection and recolours it; meanwhile B moves it; A reconnects", async (board) => {
    const [a, b] = await pair(board);
    a.close();
    a.doc.commit([rect({ stroke: "#e5484d" })], []);
    b.doc.commit([rect({ x: 300 })], []);
    await tick();
    await a.reconnect();
    return [a, b];
});

await scenario("B drags it (previews), A recolours it mid-drag, B drops", async (board) => {
    const [a, b] = await pair(board);
    const start = b.doc.get("r")!;
    b.doc.preview([rect({ x: 100 })]);
    await tick();
    a.doc.commit([{ ...a.doc.get("r")!, stroke: "#e5484d" }], []);
    await tick();
    // tools.ts: the drop commits the moved copy of the shape as it was when the drag began.
    b.doc.commit([{ ...start, x: 200 }], [], new Map([["r", start]]));
    return [a, b];
});

server.close();
process.exit(0);
