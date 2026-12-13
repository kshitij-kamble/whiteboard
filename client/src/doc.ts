// The board document: what this client shows, its sync state, and local undo/redo.
//
// Sync (ADR 0004). Three layers, bottom to top:
//   confirmed  the server's state, as far as this client has heard
//   inflight   own batches sent but not yet acknowledged, oldest first
//   unsent     own operations not yet sent (merged per shape; main.ts flushes every 40 ms)
// What's shown is confirmed with inflight and unsent re-applied on top. So a local edit
// shows at once, and an older server value never flickers over it: when the server's
// order puts someone else's edit before ours, ours is still applied after it.
//
// Local edits come through `commit` (recorded for undo) or `preview` (not recorded: a
// drag in progress). Everyone else's come through `receive`, our own come back as `ack`.
//
// Spec: doc.test.ts.

import { applyOp, applyOpTo, changedProps, diffOp, mergeOp, opId, sameValue } from "./ops.ts";
import { MAX_SHAPES_PER_BOARD, type Op, type Shape } from "../../shared/protocol.ts";

/** One undoable step: each touched id's shape before and after (null = didn't exist). */
export type Change = Map<string, { before: Shape | null; after: Shape | null }>;

export type DocIO = {
    /** Send a numbered batch. May be called again for the same batch after a reconnect. */
    send(batch: number, ops: Op[]): void;
    /** What's shown changed. */
    changed(): void;
    /** There are unsent operations: call `flush` soon. */
    unsent(): void;
};

export type Doc = {
    get(id: string): Shape | undefined;
    /** All shown shapes in paint order. Cached; rebuilt after a change. */
    ordered(): readonly Shape[];
    /** A snapshot from the server. Drops batches it already applied and resends the rest. */
    load(shapes: readonly Shape[], acked: number): void;
    /** Someone else's batch, in server order. */
    receive(ops: readonly Op[]): void;
    /**
     * Our oldest in-flight batch has been applied. `refused`: it wasn't (we can't edit
     * here), so it's dropped without applying, and undo history is cleared.
     */
    ack(batch: number, refused?: boolean): void;
    /** Send unsent operations as numbered batches. */
    flush(): void;
    /** Apply without recording: in-progress drags and strokes. */
    preview(put: readonly Shape[], del?: readonly string[]): void;
    /**
     * Apply and record one undo step. `before` holds the state the gesture started from;
     * then only the properties that differ between `before` and `after` are sent.
     */
    commit(after: readonly Shape[], del: readonly string[], before?: ReadonlyMap<string, Shape | null>): void;
    undo(): boolean;
    redo(): boolean;
    canUndo(): boolean;
    canRedo(): boolean;
};

const HISTORY_LIMIT = 200;
/** Below the server's 500 ops per message. */
const OPS_PER_BATCH = 400;

export function createDoc(io: DocIO): Doc {
    const confirmed = new Map<string, Shape>();
    const inflight: { batch: number; ops: Op[] }[] = [];
    const unsent = new Map<string, Op>();
    const shown = new Map<string, Shape>();
    /** Ids we've seen disappear. Gestures never re-create these; only undo and redo may. */
    const gone = new Set<string>();
    let nextBatch = 1;
    let order: Shape[] | null = null;
    const undoStack: Change[] = [];
    const redoStack: Change[] = [];

    /** Recompute what one id looks like: confirmed, then every pending op on it. */
    const rebuild = (id: string) => {
        let s = confirmed.get(id);
        for (const b of inflight) for (const op of b.ops) if (opId(op) === id) s = applyOpTo(s, op);
        const u = unsent.get(id);
        if (u) s = applyOpTo(s, u);
        if (s) shown.set(id, s);
        else if (shown.delete(id)) gone.add(id);
        order = null;
    };

    const local = (ops: readonly Op[]) => {
        if (!ops.length) return;
        for (const op of ops) {
            const id = opId(op);
            const prev = unsent.get(id);
            unsent.set(id, prev ? mergeOp(prev, op) : op);
            rebuild(id);
        }
        io.changed();
        io.unsent();
    };

    /** Ops that move each shape in `change` from one side to the other, guarded against later edits. */
    const revert = (change: Change, to: "before" | "after"): Op[] => {
        const from = to === "before" ? "after" : "before";
        const ops: Op[] = [];
        for (const [id, entry] of change) {
            const target = entry[to], source = entry[from];
            const cur = shown.get(id);
            if (!target) {
                if (cur) ops.push({ k: "del", id });
            } else if (!source) {
                if (!cur) ops.push({ k: "put", shape: target });
            } else if (cur) {
                // Only properties this step changed, and only where nobody has changed them since.
                const props: Record<string, unknown> = {};
                for (const [k, v] of Object.entries(changedProps(source, target))) {
                    if (sameValue((cur as Record<string, unknown>)[k], (source as Record<string, unknown>)[k])) props[k] = v;
                }
                if (Object.keys(props).length) ops.push({ k: "set", id, props });
            }
        }
        return ops;
    };

    return {
        get: (id) => shown.get(id),
        ordered() {
            if (!order) order = [...shown.values()].sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : 1));
            return order;
        },
        load(shapes, acked) {
            const ids = new Set([...confirmed.keys(), ...shown.keys()]);
            confirmed.clear();
            for (const s of shapes) {
                confirmed.set(s.id, s);
                ids.add(s.id);
            }
            while (inflight.length && inflight[0]!.batch <= acked) inflight.shift();
            for (const id of ids) rebuild(id);
            for (const b of inflight) io.send(b.batch, b.ops);
            io.changed();
        },
        receive(ops) {
            for (const op of ops) {
                applyOp(confirmed, op, MAX_SHAPES_PER_BOARD);
                rebuild(opId(op));
            }
            io.changed();
        },
        ack(batch, refused = false) {
            const b = inflight[0];
            if (!b || b.batch !== batch) return; // a repeat ack after a resend
            inflight.shift();
            for (const op of b.ops) {
                // Refused: the server never applied it, so `confirmed` stays and the id is
                // rebuilt without these ops, which is the rebase ADR 0006 asks for.
                if (!refused) applyOp(confirmed, op, MAX_SHAPES_PER_BOARD);
                rebuild(opId(op));
            }
            // Undo steps would point at edits that never happened (only if the UI gate failed).
            if (refused) undoStack.length = redoStack.length = 0;
            io.changed();
        },
        flush() {
            if (!unsent.size) return;
            const ops = [...unsent.values()];
            unsent.clear();
            for (let i = 0; i < ops.length; i += OPS_PER_BATCH) {
                const b = { batch: nextBatch++, ops: ops.slice(i, i + OPS_PER_BATCH) };
                inflight.push(b);
                io.send(b.batch, b.ops);
            }
        },
        preview(put, del = []) {
            const ops: Op[] = [];
            for (const s of put) {
                const cur = shown.get(s.id);
                if (!cur && gone.has(s.id)) continue;
                const op = diffOp(s.id, cur, s);
                if (op) ops.push(op);
            }
            for (const id of del) if (shown.has(id)) ops.push({ k: "del", id });
            local(ops);
        },
        commit(after, del, before) {
            const change: Change = new Map();
            const ops: Op[] = [];
            for (const s of after) {
                const cur = shown.get(s.id);
                if (!cur && gone.has(s.id)) continue; // deleted since the gesture began: delete wins
                const was = before?.has(s.id) ? before.get(s.id)! : (cur ?? null);
                change.set(s.id, { before: was, after: s });
                if (!was || !cur) {
                    const op = diffOp(s.id, cur, s);
                    if (op) ops.push(op);
                } else {
                    const props: Record<string, unknown> = {};
                    for (const [k, v] of Object.entries(changedProps(was, s))) {
                        if (!sameValue((cur as Record<string, unknown>)[k], v)) props[k] = v;
                    }
                    if (Object.keys(props).length) ops.push({ k: "set", id: s.id, props });
                }
            }
            for (const id of del) {
                const cur = shown.get(id);
                if (!cur) continue;
                change.set(id, { before: before?.get(id) ?? cur, after: null });
                ops.push({ k: "del", id });
            }
            local(ops);
            // A gesture whose start and end match (a click without a drag) isn't worth a step.
            const changed = [...change.values()].some((c) => JSON.stringify(c.before) !== JSON.stringify(c.after));
            if (!changed) return;
            undoStack.push(change);
            if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
            redoStack.length = 0;
        },
        undo() {
            const change = undoStack.pop();
            if (!change) return false;
            local(revert(change, "before"));
            redoStack.push(change);
            io.changed();
            return true;
        },
        redo() {
            const change = redoStack.pop();
            if (!change) return false;
            local(revert(change, "after"));
            undoStack.push(change);
            io.changed();
            return true;
        },
        canUndo: () => undoStack.length > 0,
        canRedo: () => redoStack.length > 0,
    };
}
