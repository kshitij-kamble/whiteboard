import { describe, expect, test } from "vitest";
import {
    type Camera,
    type Point,
    MAX_ZOOM,
    MIN_ZOOM,
    clampZoom,
    panBy,
    screenToWorld,
    worldToScreen,
    zoomAt,
} from "./camera.ts";

const CAMERAS: Camera[] = [
    { x: 0, y: 0, zoom: 1 },
    { x: 100, y: 50, zoom: 2 },
    { x: -340.5, y: 1200, zoom: 0.25 },
    { x: 7, y: -3, zoom: MAX_ZOOM },
    { x: 0, y: 0, zoom: MIN_ZOOM },
];

const POINTS: Point[] = [
    { x: 0, y: 0 },
    { x: 640, y: 360 },
    { x: 1.5, y: 999 },
    { x: -20, y: -80 },
];

function expectPointClose(actual: Point, expected: Point) {
    expect(actual.x).toBeCloseTo(expected.x, 6);
    expect(actual.y).toBeCloseTo(expected.y, 6);
}

describe("screenToWorld / worldToScreen", () => {
    test("screen (0, 0) shows the world point stored in the camera", () => {
        expectPointClose(screenToWorld({ x: 100, y: 50, zoom: 2 }, { x: 0, y: 0 }), { x: 100, y: 50 });
    });

    test("at zoom 2, 20 screen pixels are 10 world units", () => {
        expectPointClose(screenToWorld({ x: 100, y: 50, zoom: 2 }, { x: 20, y: 40 }), { x: 110, y: 70 });
    });

    test("worldToScreen places a world point where screenToWorld found it", () => {
        expectPointClose(worldToScreen({ x: 100, y: 50, zoom: 2 }, { x: 110, y: 70 }), { x: 20, y: 40 });
    });

    test("screen → world → screen returns the starting point", () => {
        for (const camera of CAMERAS) {
            for (const p of POINTS) {
                expectPointClose(worldToScreen(camera, screenToWorld(camera, p)), p);
            }
        }
    });

    test("world → screen → world returns the starting point", () => {
        for (const camera of CAMERAS) {
            for (const p of POINTS) {
                expectPointClose(screenToWorld(camera, worldToScreen(camera, p)), p);
            }
        }
    });
});

describe("clampZoom", () => {
    test("leaves zoom levels inside the limits alone", () => {
        expect(clampZoom(1)).toBe(1);
        expect(clampZoom(0.5)).toBe(0.5);
    });

    test("clamps below MIN_ZOOM and above MAX_ZOOM", () => {
        expect(clampZoom(MIN_ZOOM / 10)).toBe(MIN_ZOOM);
        expect(clampZoom(MAX_ZOOM * 10)).toBe(MAX_ZOOM);
    });
});

describe("panBy", () => {
    test("content follows the drag: every point moves by exactly the drag on screen", () => {
        const drag = { x: 30, y: -12 };
        for (const camera of CAMERAS) {
            const after = panBy(camera, drag);
            for (const world of POINTS) {
                const before = worldToScreen(camera, world);
                expectPointClose(worldToScreen(after, world), { x: before.x + drag.x, y: before.y + drag.y });
            }
        }
    });

    test("keeps the zoom", () => {
        expect(panBy({ x: 0, y: 0, zoom: 3 }, { x: 5, y: 5 }).zoom).toBe(3);
    });

    test("does not modify the camera it was given", () => {
        const camera = { x: 1, y: 2, zoom: 1 };
        panBy(camera, { x: 50, y: 50 });
        expect(camera).toEqual({ x: 1, y: 2, zoom: 1 });
    });
});

describe("zoomAt", () => {
    test("the world point under the anchor stays under the anchor", () => {
        for (const camera of CAMERAS) {
            for (const anchor of POINTS) {
                for (const factor of [1.1, 0.9, 2, 0.5]) {
                    const after = zoomAt(camera, anchor, factor);
                    expectPointClose(screenToWorld(after, anchor), screenToWorld(camera, anchor));
                }
            }
        }
    });

    test("multiplies the zoom by the factor", () => {
        expect(zoomAt({ x: 0, y: 0, zoom: 1 }, { x: 300, y: 200 }, 2).zoom).toBeCloseTo(2, 9);
        expect(zoomAt({ x: 0, y: 0, zoom: 2 }, { x: 300, y: 200 }, 0.5).zoom).toBeCloseTo(1, 9);
    });

    test("respects the zoom limits, and the anchor still holds when clamped", () => {
        const camera = { x: 10, y: 10, zoom: MAX_ZOOM / 2 };
        const anchor = { x: 400, y: 300 };
        const after = zoomAt(camera, anchor, 100);
        expect(after.zoom).toBe(MAX_ZOOM);
        expectPointClose(screenToWorld(after, anchor), screenToWorld(camera, anchor));

        expect(zoomAt({ x: 0, y: 0, zoom: MIN_ZOOM * 2 }, anchor, 0.001).zoom).toBe(MIN_ZOOM);
    });

    test("factor 1 changes nothing", () => {
        const camera = { x: 42, y: -7, zoom: 1.5 };
        const after = zoomAt(camera, { x: 123, y: 456 }, 1);
        expect(after.x).toBeCloseTo(camera.x, 9);
        expect(after.y).toBeCloseTo(camera.y, 9);
        expect(after.zoom).toBeCloseTo(camera.zoom, 9);
    });
});
