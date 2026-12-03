import { describe, expect, test } from "vitest";
import { hitTest, shapeBounds, shapesAlongPath, topHit } from "./shapes.ts";
import type { Shape } from "../../shared/protocol.ts";

const base = { stroke: "#000000", fill: false, strokeWidth: 2, z: 0 } as const;
const rect: Shape = { ...base, id: "r", type: "rect", x: 100, y: 100, w: -50, h: 40 };
const arrow: Shape = { ...base, id: "a", type: "arrow", x: 0, y: 0, w: 100, h: 0 };
const pen: Shape = { ...base, id: "p", type: "pen", x: 10, y: 10, w: 0, h: 0, points: [0, 0, 10, 0, 10, 10] };

describe("shapeBounds", () => {
    test("normalises negative width", () => {
        expect(shapeBounds(rect)).toEqual({ x: 50, y: 100, w: 50, h: 40 });
    });
    test("pen bounds come from its points", () => {
        expect(shapeBounds(pen)).toEqual({ x: 10, y: 10, w: 10, h: 10 });
    });
});

describe("hitTest", () => {
    test("outlined rect hits on its edge, not its middle", () => {
        expect(hitTest(rect, { x: 50, y: 120 }, 4)).toBe(true);
        expect(hitTest(rect, { x: 75, y: 120 }, 4)).toBe(false);
    });
    test("filled rect hits inside", () => {
        expect(hitTest({ ...rect, fill: true }, { x: 75, y: 120 }, 4)).toBe(true);
    });
    test("arrow hits near its line only", () => {
        expect(hitTest(arrow, { x: 50, y: 3 }, 4)).toBe(true);
        expect(hitTest(arrow, { x: 50, y: 20 }, 4)).toBe(false);
    });
    test("pen hits along its segments", () => {
        expect(hitTest(pen, { x: 20, y: 15 }, 2)).toBe(true);
        expect(hitTest(pen, { x: 12, y: 18 }, 2)).toBe(false);
    });
    test("topHit returns the topmost", () => {
        const a = { ...rect, id: "1", fill: true };
        const b = { ...rect, id: "2", fill: true };
        expect(topHit([a, b], { x: 75, y: 120 }, 4)?.id).toBe("2");
    });
});

describe("shapesAlongPath", () => {
    const ids = (shapes: Shape[]) => shapes.map((x) => x.id).sort();

    test("a single point (a click) erases what it touches", () => {
        expect(ids(shapesAlongPath([arrow, rect], { x: 50, y: 0 }, { x: 50, y: 0 }, 4))).toEqual(["a"]);
    });
    test("a fast segment catches a shape between its ends", () => {
        // Both ends are far from the arrow at y=0; the segment crosses it.
        expect(ids(shapesAlongPath([arrow], { x: 50, y: -40 }, { x: 50, y: 40 }, 2))).toEqual(["a"]);
    });
    test("passing through an outlined rect's empty middle misses it", () => {
        expect(ids(shapesAlongPath([rect], { x: 70, y: 115 }, { x: 80, y: 125 }, 2))).toEqual([]);
    });
    test("touching several shapes returns all of them, once each", () => {
        const pen2 = { ...pen, id: "p2", x: 40 };
        expect(ids(shapesAlongPath([arrow, pen, pen2], { x: 0, y: 0 }, { x: 60, y: 20 }, 3))).toEqual(["a", "p", "p2"]);
    });
});
