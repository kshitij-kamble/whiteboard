import { describe, expect, test } from "vitest";
import { createDoc, type Doc } from "./doc.ts";
import { applyOp } from "./ops.ts";
import type { Op, Shape } from "../../shared/protocol.ts";

const s = (id: string, patch: Partial<Shape> = {}): Shape => ({
    id, type: "rect", x: 0, y: 0, w: 10, h: 10, stroke: "#000000", fill: false, strokeWidth: 2, z: 0, ...patch,
});

/**
 * A stand-in for the server: one order, per-session dedup. Messages to each client
 * queue up until `deliver()`, so tests choose when each client hears what.
 */
function world() {
    const board = new Map<string, Shape>();
    const acked = new Map<number, number>();
    type Msg = { t: "ops"; ops: Op[] } | { t: "ack"; batch: number };
    const clients: { doc: Doc; inbox: Msg[]; online: boolean; deliver(): void }[] = [];

    const client = () => {
        const id = clients.length;
        const c = {
            inbox: [] as Msg[],
            online: true,
            doc: createDoc({
                send(batch, ops) {
                    if (!c.online) return; // lost on the wire
                    if (batch > (acked.get(id) ?? 0)) {
                        for (const op of ops) applyOp(board, op);
                        acked.set(id, batch);
                        for (const other of clients) if (other !== c) other.inbox.push({ t: "ops", ops });
                    }
                    c.inbox.push({ t: "ack", batch });
                },
                changed() {},
                unsent() {},
            }),
            /** Hand over everything queued for this client, in order. */
            deliver() {
                for (const m of c.inbox.splice(0)) {
                    if (m.t === "ops") c.doc.receive(m.ops);
                    else c.doc.ack(m.batch);
                }
            },
            reconnect() {
                c.online = true;
                c.inbox.length = 0;
                c.doc.load([...board.values()], acked.get(id) ?? 0);
            },
        };
        clients.push(c);
        c.doc.load([...board.values()], 0);
        return c;
    };
    const settle = () => {
        for (const c of clients) c.doc.flush();
        for (const c of clients) c.deliver();
    };
    return { board, client, settle };
}

describe("doc, single client", () => {
    test("commit then undo removes a new shape; redo brings it back", () => {
        const w = world();
        const a = w.client();
        a.doc.commit([s("a")], []);
        a.doc.undo();
        expect(a.doc.get("a")).toBeUndefined();
        a.doc.redo();
        w.settle();
        expect(w.board.get("a")).toBeDefined();
    });

    test("a drag (previews, then commit with before) undoes to the start", () => {
        const w = world();
        const a = w.client();
        a.doc.commit([s("a")], []);
        a.doc.preview([s("a", { x: 5 })]);
        a.doc.commit([s("a", { x: 10 })], [], new Map([["a", s("a")]]));
        a.doc.undo();
        expect(a.doc.get("a")?.x).toBe(0);
    });

    test("a stroke committed with before=null undoes to nothing", () => {
        const w = world();
        const a = w.client();
        a.doc.preview([s("p")]);
        a.doc.commit([s("p")], [], new Map([["p", null]]));
        a.doc.undo();
        expect(a.doc.get("p")).toBeUndefined();
    });

    test("remote changes are not undoable", () => {
        const w = world();
        const a = w.client();
        a.doc.receive([{ k: "put", shape: s("r") }]);
        expect(a.doc.canUndo()).toBe(false);
    });

    test("thousands of deletes are sent in batches the server accepts", () => {
        const sent: number[] = [];
        const doc = createDoc({ send: (_b, ops) => sent.push(ops.length), changed() {}, unsent() {} });
        doc.load(Array.from({ length: 1000 }, (_, i) => s(`s${i}`)), 0);
        doc.commit([], doc.ordered().map((x) => x.id));
        doc.flush();
        expect(sent).toEqual([400, 400, 200]);
    });
});

describe("doc, two clients through one order", () => {
    test("a remote edit under a pending one: the local value shows, then everyone agrees", () => {
        const w = world();
        const a = w.client(), b = w.client();
        a.doc.commit([s("r")], []);
        w.settle();
        b.doc.commit([{ ...b.doc.get("r")!, x: 100 }], []);
        b.doc.flush(); // B's move reaches the server first
        a.doc.commit([{ ...a.doc.get("r")!, x: 200 }], []);
        a.deliver(); // A hears B's move while its own is unsent: no flicker
        expect(a.doc.get("r")?.x).toBe(200);
        w.settle();
        expect([a.doc.get("r")?.x, b.doc.get("r")?.x, w.board.get("r")?.x]).toEqual([200, 200, 200]);
    });

    test("move and recolour at once: both survive", () => {
        const w = world();
        const a = w.client(), b = w.client();
        a.doc.commit([s("r")], []);
        w.settle();
        a.doc.commit([{ ...a.doc.get("r")!, x: 300 }], []);
        b.doc.commit([{ ...b.doc.get("r")!, stroke: "#e5484d" }], []);
        w.settle();
        for (const shape of [a.doc.get("r"), b.doc.get("r"), w.board.get("r")]) {
            expect(shape).toMatchObject({ x: 300, stroke: "#e5484d" });
        }
    });

    test("undo leaves alone a property someone changed since", () => {
        const w = world();
        const a = w.client(), b = w.client();
        a.doc.commit([s("r")], []);
        w.settle();
        a.doc.commit([{ ...a.doc.get("r")!, x: 300, stroke: "#0090ff" }], []);
        w.settle();
        b.doc.commit([{ ...b.doc.get("r")!, stroke: "#e5484d" }], []);
        w.settle();
        a.doc.undo();
        w.settle();
        expect(w.board.get("r")).toMatchObject({ x: 0, stroke: "#e5484d" });
        expect(b.doc.get("r")).toMatchObject({ x: 0, stroke: "#e5484d" });
    });

    test("a gesture never brings back a shape someone deleted", () => {
        const w = world();
        const a = w.client(), b = w.client();
        a.doc.commit([s("r")], []);
        w.settle();
        const start = b.doc.get("r")!;
        b.doc.preview([{ ...start, x: 50 }]);
        a.doc.commit([], ["r"]);
        w.settle();
        b.doc.commit([{ ...start, x: 90 }], [], new Map([["r", start]]));
        w.settle();
        expect([a.doc.get("r"), b.doc.get("r"), w.board.get("r")]).toEqual([undefined, undefined, undefined]);
    });

    test("reconnect: a batch lost on the wire is resent once; one that landed is not", () => {
        const w = world();
        const a = w.client(), b = w.client();
        a.doc.commit([s("r")], []);
        w.settle();
        a.doc.commit([{ ...a.doc.get("r")!, x: 5 }], []);
        a.doc.flush(); // lands, but A disconnects before the ack
        a.online = false;
        a.doc.commit([{ ...a.doc.get("r")!, y: 7 }], []);
        a.doc.flush(); // lost
        b.doc.commit([{ ...b.doc.get("r")!, x: 40 }], []);
        w.settle();
        a.reconnect();
        w.settle();
        // x: A's 5 then B's 40, in server order; A's lost y arrives once, after.
        for (const shape of [a.doc.get("r"), b.doc.get("r"), w.board.get("r")]) expect(shape).toMatchObject({ x: 40, y: 7 });
    });
});
