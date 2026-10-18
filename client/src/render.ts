// Rendering: draws the board from plain data. Owns no state (ADR 0002).
//
// Event handlers never draw. They change state and call invalidate(), and the
// frame scheduler draws at most once per frame (brainstorm.md §4).
//
// Spec for the pure parts: render.test.ts.

import type { Camera } from "./camera.ts";
import { todo } from "./todo.ts";
import type { Viewport } from "./viewport.ts";

/** Smallest grid spacing at zoom ≥ 1, in world units. */
export const GRID_BASE_STEP = 20;
/** Grid lines closer than this on screen get replaced by a coarser step. */
export const MIN_GRID_SPACING_PX = 8;

/**
 * Fixed rectangles so there's something to pan and zoom around. Plain data in
 * world coordinates. Not the shape model, which comes in the shapes arc.
 */
export const TEST_RECTS: readonly { x: number; y: number; w: number; h: number; color: string }[] = [
    { x: 100, y: 100, w: 200, h: 120, color: "#4f7cff" },
    { x: 380, y: 160, w: 120, h: 120, color: "#ff8a4f" },
    { x: 160, y: 300, w: 260, h: 60, color: "#3fbf7f" },
];

export type FrameScheduler = {
    /** Ask for a redraw. Any number of calls before the next frame produce one draw. */
    invalidate(): void;
};

/**
 * Coalesce redraw requests into at most one `draw` per animation frame.
 *
 * TODO(you): invalidate() requests a frame only if none is pending; when the frame
 * runs, clear the pending flag *before* calling draw (so a draw that invalidates
 * schedules another frame). `requestFrame` is injectable so tests can drive
 * frames by hand; the browser passes requestAnimationFrame.
 */
export function createFrameScheduler(
    draw: () => void,
    requestFrame: (callback: () => void) => void = (callback) => requestAnimationFrame(callback),
): FrameScheduler {
    return todo("createFrameScheduler");
}

/**
 * The grid spacing to draw at this zoom, in world units.
 *
 * TODO(you): GRID_BASE_STEP at zoom ≥ 1. When zooming out would put lines closer than
 * MIN_GRID_SPACING_PX on screen, step up to a coarser spacing (e.g. ×5 or ×10, your
 * choice). Spacing must never shrink as you zoom out.
 */
export function gridStep(zoom: number): number {
    return todo("gridStep");
}

/**
 * Draw one frame.
 *
 * TODO(you), in order:
 * 1. Reset the transform and clear the whole backing store.
 * 2. Scale by viewport.pixelRatio, so everything after works in CSS pixels.
 * 3. Grid in screen space: 1px lines at gridStep() spacing, visible range only,
 *    on half-pixel positions so they stay sharp.
 * 4. Apply the camera transform (world → screen) and draw TEST_RECTS in world coordinates.
 */
export function render(ctx: CanvasRenderingContext2D, viewport: Viewport, camera: Camera): void {
    todo("render");
}
