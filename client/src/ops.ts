// Operations on the board (ADR 0004): the apply rule, and turning shape copies into
// the smallest operations that change one into the other. Pure.
//
// The apply rule here must match the server's (memory store and Lua in api/ws.ts):
// server/sync.test.ts checks that clients and a fresh reload always agree.
//
// Spec: ops.test.ts.

import type { Op, Shape, ShapeProps } from "../../shared/protocol.ts";

export function opId(op: Op): string {
    return op.k === "put" ? op.shape.id : op.id;
}

/**
 * Apply one operation to `shapes`, in place. `limit` is the board's shape limit:
 * pass it for the confirmed state, which must match the server exactly.
 */
export function applyOp(shapes: Map<string, Shape>, op: Op, limit = Infinity): void {
    switch (op.k) {
        case "put":
            if (shapes.has(op.shape.id) || shapes.size < limit) shapes.set(op.shape.id, op.shape);
            break;
        case "set": {
            const s = shapes.get(op.id);
            if (s) shapes.set(op.id, { ...s, ...op.props });
            break;
        }
        case "del":
            shapes.delete(op.id);
            break;
    }
}

/** Apply to a single shape, or nothing. For rebuilding what one id looks like. */
export function applyOpTo(s: Shape | undefined, op: Op): Shape | undefined {
    switch (op.k) {
        case "put":
            return op.shape;
        case "set":
            return s ? { ...s, ...op.props } : undefined;
        case "del":
            return undefined;
    }
}

/** Deep equality for property values: numbers, strings, booleans, number arrays. */
export function sameValue(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => v === b[i]);
    return false;
}

/** The properties (everything but id and type) whose values differ. */
export function changedProps(from: Shape, to: Shape): Partial<ShapeProps> {
    const props: Record<string, unknown> = {};
    const keys = new Set([...Object.keys(from), ...Object.keys(to)]);
    for (const k of keys) {
        if (k === "id" || k === "type") continue;
        const v = (to as Record<string, unknown>)[k];
        if (v !== undefined && !sameValue((from as Record<string, unknown>)[k], v)) props[k] = v;
    }
    return props as Partial<ShapeProps>;
}

/** The operation that turns `from` into `to` (either may be missing), or null if they match. */
export function diffOp(id: string, from: Shape | undefined, to: Shape | undefined): Op | null {
    if (!to) return from ? { k: "del", id } : null;
    if (!from || from.type !== to.type) return { k: "put", shape: to };
    const props = changedProps(from, to);
    return Object.keys(props).length ? { k: "set", id, props } : null;
}

/** Two operations on the same id, `a` then `b`, as one. */
export function mergeOp(a: Op, b: Op): Op {
    if (b.k !== "set") return b; // a later put or del replaces whatever came before
    if (a.k === "put") return { k: "put", shape: { ...a.shape, ...b.props } };
    if (a.k === "set") return { k: "set", id: a.id, props: { ...a.props, ...b.props } };
    return a; // set after del: the shape is gone, so the set does nothing
}
