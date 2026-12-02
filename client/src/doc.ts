// The board document: every shape by id, plus local undo/redo.
//
// Changes come from two places. Local edits go through `commit` (recorded for undo
// and sent to the server) or `preview` (sent, not recorded: a drag in progress).
// Remote edits go through `applyRemote` and are never recorded.
//
// Spec: doc.test.ts.

import type { Shape } from "../../shared/protocol.ts";

/** One undoable step: each touched id's shape before and after (null = didn't exist). */
export type Change = Map<string, { before: Shape | null; after: Shape | null }>;

export type Outgoing = { put: Shape[]; del: string[] };

export type Doc = {
    get(id: string): Shape | undefined;
    /** All shapes in paint order. Cached; rebuilt after a change. */
    ordered(): readonly Shape[];
    /** Replace everything (snapshot from the server). Clears history. */
    load(shapes: readonly Shape[]): void;
    applyRemote(put: readonly Shape[], del: readonly string[]): void;
    /** Apply without recording: in-progress drags and strokes. */
    preview(put: readonly Shape[], del?: readonly string[]): void;
    /** Apply and record one undo step. `before` holds the state the gesture started from. */
    commit(after: readonly Shape[], del: readonly string[], before?: ReadonlyMap<string, Shape | null>): void;
    undo(): boolean;
    redo(): boolean;
    canUndo(): boolean;
    canRedo(): boolean;
};

const HISTORY_LIMIT = 200;

export function createDoc(send: (out: Outgoing) => void, onChange: () => void): Doc {
    const shapes = new Map<string, Shape>();
    let order: Shape[] | null = null;
    const undoStack: Change[] = [];
    const redoStack: Change[] = [];

    const write = (put: readonly Shape[], del: readonly string[]) => {
        for (const s of put) shapes.set(s.id, s);
        for (const id of del) shapes.delete(id);
        order = null;
        onChange();
    };

    const local = (put: readonly Shape[], del: readonly string[]) => {
        write(put, del);
        if (put.length || del.length) send({ put: [...put], del: [...del] });
    };

    /** Apply one side of a change. Shapes that someone else deleted since stay deleted only if `after` is null. */
    const applySide = (change: Change, side: "before" | "after") => {
        const put: Shape[] = [];
        const del: string[] = [];
        for (const [id, entry] of change) {
            const s = entry[side];
            if (s) put.push(s);
            else if (shapes.has(id)) del.push(id);
        }
        local(put, del);
    };

    return {
        get: (id) => shapes.get(id),
        ordered() {
            if (!order) order = [...shapes.values()].sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : 1));
            return order;
        },
        load(all) {
            shapes.clear();
            undoStack.length = 0;
            redoStack.length = 0;
            write(all, []);
        },
        applyRemote: write,
        preview: (put, del = []) => local(put, del),
        commit(after, del, before) {
            const was = (id: string) => (before?.has(id) ? before.get(id)! : (shapes.get(id) ?? null));
            const change: Change = new Map();
            for (const s of after) change.set(s.id, { before: was(s.id), after: s });
            for (const id of del) change.set(id, { before: was(id), after: null });
            // A gesture whose start and end match (a click without a drag) isn't worth a step.
            const changed = [...change.values()].some((c) => JSON.stringify(c.before) !== JSON.stringify(c.after));
            local(after, del);
            if (!changed) return;
            undoStack.push(change);
            if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
            redoStack.length = 0;
        },
        undo() {
            const change = undoStack.pop();
            if (!change) return false;
            applySide(change, "before");
            redoStack.push(change);
            return true;
        },
        redo() {
            const change = redoStack.pop();
            if (!change) return false;
            applySide(change, "after");
            undoStack.push(change);
            return true;
        },
        canUndo: () => undoStack.length > 0,
        canRedo: () => redoStack.length > 0,
    };
}
