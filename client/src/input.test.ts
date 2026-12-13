import { describe, expect, test } from "vitest";
import { LINE_HEIGHT_PX, normalizeWheelDelta, startsPan, wheelZoomFactor } from "./input.ts";

describe("normalizeWheelDelta", () => {
    test("pixel deltas pass through", () => {
        expect(normalizeWheelDelta({ deltaX: 3, deltaY: -40, deltaMode: 0 }, 800)).toEqual({ x: 3, y: -40 });
    });

    test("line deltas are converted with LINE_HEIGHT_PX", () => {
        expect(normalizeWheelDelta({ deltaX: 0, deltaY: 3, deltaMode: 1 }, 800)).toEqual({
            x: 0,
            y: 3 * LINE_HEIGHT_PX,
        });
    });

    test("page deltas are converted with the page height", () => {
        expect(normalizeWheelDelta({ deltaX: 1, deltaY: -1, deltaMode: 2 }, 800)).toEqual({ x: 800, y: -800 });
    });
});

describe("wheelZoomFactor", () => {
    test("no movement, no zoom", () => {
        expect(wheelZoomFactor(0)).toBe(1);
    });

    test("negative deltaY zooms in, positive zooms out", () => {
        expect(wheelZoomFactor(-100)).toBeGreaterThan(1);
        expect(wheelZoomFactor(100)).toBeLessThan(1);
        expect(wheelZoomFactor(100)).toBeGreaterThan(0);
    });

    test("in by d then out by d returns to the same zoom", () => {
        for (const d of [1, 4, 53, 100, 240]) {
            expect(wheelZoomFactor(-d) * wheelZoomFactor(d)).toBeCloseTo(1, 9);
        }
    });

    test("a bigger delta zooms more", () => {
        expect(wheelZoomFactor(-200)).toBeGreaterThan(wheelZoomFactor(-100));
    });
});

describe("startsPan", () => {
    test("middle button always pans", () => {
        expect(startsPan(1, false)).toBe(true);
        expect(startsPan(1, true)).toBe(true);
    });

    test("main button pans only while Space is held", () => {
        expect(startsPan(0, true)).toBe(true);
        expect(startsPan(0, false)).toBe(false);
    });

    test("right button never pans", () => {
        expect(startsPan(2, false)).toBe(false);
        expect(startsPan(2, true)).toBe(false);
        expect(startsPan(2, false, true)).toBe(false);
    });

    test("view only: the main button pans without Space (rooms slice 3, align P15)", () => {
        expect(startsPan(0, false, true)).toBe(true);
        expect(startsPan(0, false, false)).toBe(false);
    });
});
