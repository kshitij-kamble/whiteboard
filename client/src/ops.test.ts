import { describe, expect, test } from "vitest";
import { applyOp, diffOp, mergeOp } from "./ops.ts";
import type { Shape } from "../../shared/protocol.ts";

const r = (patch: Partial<Shape> = {}): Shape => ({
    id: "r", type: "rect", x: 0, y: 0, w: 10, h: 10, stroke: "#000000", fill: false, strokeWidth: 2, z: 0, ...patch,
});

describe("applyOp", () => {
    test("set changes only the given properties", () => {
        const m = new Map([["r", r()]]);
        applyOp(m, { k: "set", id: "r", props: { x: 5 } });
        applyOp(m, { k: "set", id: "r", props: { stroke: "#ff0000" } });
        expect(m.get("r")).toMatchObject({ x: 5, stroke: "#ff0000", y: 0 });
    });
    test("set on a missing shape does nothing: delete wins", () => {
        const m = new Map([["r", r()]]);
        applyOp(m, { k: "del", id: "r" });
        applyOp(m, { k: "set", id: "r", props: { x: 5 } });
        expect(m.has("r")).toBe(false);
    });
    test("put creates, put restores, and a full board refuses new shapes only", () => {
        const m = new Map<string, Shape>();
        applyOp(m, { k: "put", shape: r() }, 1);
        applyOp(m, { k: "put", shape: r({ id: "s" }) }, 1);
        applyOp(m, { k: "put", shape: r({ x: 9 }) }, 1);
        expect([...m.keys()]).toEqual(["r"]);
        expect(m.get("r")!.x).toBe(9);
    });
});

describe("diffOp", () => {
    test("only changed properties, arrays compared by value", () => {
        const pen = r({ type: "pen", points: [0, 0, 1, 1] });
        expect(diffOp("r", pen, { ...pen, points: [0, 0, 1, 1] })).toBeNull();
        expect(diffOp("r", pen, { ...pen, x: 3 })).toEqual({ k: "set", id: "r", props: { x: 3 } });
    });
    test("missing before is a put, missing after is a del", () => {
        expect(diffOp("r", undefined, r())).toEqual({ k: "put", shape: r() });
        expect(diffOp("r", r(), undefined)).toEqual({ k: "del", id: "r" });
        expect(diffOp("r", undefined, undefined)).toBeNull();
    });
});

describe("mergeOp", () => {
    test("set after put folds into the put; set after set merges", () => {
        expect(mergeOp({ k: "put", shape: r() }, { k: "set", id: "r", props: { x: 1 } })).toEqual({ k: "put", shape: r({ x: 1 }) });
        expect(mergeOp({ k: "set", id: "r", props: { x: 1 } }, { k: "set", id: "r", props: { y: 2 } })).toEqual({
            k: "set", id: "r", props: { x: 1, y: 2 },
        });
    });
    test("del replaces; set after del stays a del", () => {
        expect(mergeOp({ k: "set", id: "r", props: { x: 1 } }, { k: "del", id: "r" })).toEqual({ k: "del", id: "r" });
        expect(mergeOp({ k: "del", id: "r" }, { k: "set", id: "r", props: { x: 1 } })).toEqual({ k: "del", id: "r" });
    });
});
