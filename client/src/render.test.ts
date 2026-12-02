import { describe, expect, test } from "vitest";
import { GRID_BASE_STEP, MIN_GRID_SPACING_PX, createFrameScheduler, gridStep } from "./render.ts";

/** A fake requestAnimationFrame: collects callbacks, and runs them when told to. */
function fakeFrames() {
    let pending: (() => void)[] = [];
    return {
        requestFrame: (callback: () => void) => {
            pending.push(callback);
        },
        get requested() {
            return pending.length;
        },
        runFrame() {
            const callbacks = pending;
            pending = [];
            for (const callback of callbacks) callback();
        },
    };
}

describe("createFrameScheduler", () => {
    test("many invalidations before a frame produce one draw", () => {
        const frames = fakeFrames();
        let draws = 0;
        const scheduler = createFrameScheduler(() => draws++, frames.requestFrame);

        scheduler.invalidate();
        scheduler.invalidate();
        scheduler.invalidate();
        expect(frames.requested).toBe(1);
        expect(draws).toBe(0);

        frames.runFrame();
        expect(draws).toBe(1);
    });

    test("nothing is drawn without an invalidation", () => {
        const frames = fakeFrames();
        let draws = 0;
        createFrameScheduler(() => draws++, frames.requestFrame);
        frames.runFrame();
        expect(frames.requested).toBe(0);
        expect(draws).toBe(0);
    });

    test("invalidating after a frame schedules the next one", () => {
        const frames = fakeFrames();
        let draws = 0;
        const scheduler = createFrameScheduler(() => draws++, frames.requestFrame);

        scheduler.invalidate();
        frames.runFrame();
        scheduler.invalidate();
        expect(frames.requested).toBe(1);
        frames.runFrame();
        expect(draws).toBe(2);
    });

    test("invalidating during a draw schedules another frame", () => {
        const frames = fakeFrames();
        let draws = 0;
        const scheduler = createFrameScheduler(() => {
            draws++;
            if (draws === 1) scheduler.invalidate();
        }, frames.requestFrame);

        scheduler.invalidate();
        frames.runFrame();
        expect(frames.requested).toBe(1);
        frames.runFrame();
        expect(draws).toBe(2);
    });
});

describe("gridStep", () => {
    const ZOOMS = [10, 4, 2, 1, 0.8, 0.5, 0.3, 0.2, 0.1];

    test("the base step at zoom 1 and above", () => {
        for (const zoom of [1, 2, 10]) expect(gridStep(zoom)).toBe(GRID_BASE_STEP);
    });

    test("lines are never closer than MIN_GRID_SPACING_PX on screen", () => {
        for (const zoom of ZOOMS) expect(gridStep(zoom) * zoom).toBeGreaterThanOrEqual(MIN_GRID_SPACING_PX);
    });

    test("the step never shrinks as you zoom out", () => {
        for (let i = 1; i < ZOOMS.length; i++) {
            expect(gridStep(ZOOMS[i]!)).toBeGreaterThanOrEqual(gridStep(ZOOMS[i - 1]!));
        }
    });

    test("the step is always a multiple of the base step, so coarse lines sit on fine ones", () => {
        for (const zoom of ZOOMS) expect(gridStep(zoom) % GRID_BASE_STEP).toBe(0);
    });
});
