// Rendering: draws the board from plain data. Owns no state (ADR 0002).
//
// Event handlers never draw. They change state and call invalidate(), and the
// frame scheduler draws at most once per frame (brainstorm.md §4).
//
// Spec for the pure parts: render.test.ts.

import type { Camera } from "./camera.ts";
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
 * invalidate() requests a frame only if none is pending. When the frame runs, the
 * pending flag is cleared *before* draw, so a draw that invalidates schedules another
 * frame. `requestFrame` is injectable so tests can drive frames by hand.
 */
export function createFrameScheduler(
    draw: () => void,
    requestFrame: (callback: () => void) => void = (callback) => requestAnimationFrame(callback),
): FrameScheduler {
    let pending = false;
    const frame = () => {
        pending = false;
        draw();
    };
    return {
        invalidate() {
            if (pending) return;
            pending = true;
            requestFrame(frame);
        },
    };
}

/** How much coarser each grid level is than the one below it. */
const GRID_STEP_MULTIPLIER = 5;

/**
 * The grid spacing to draw at this zoom, in world units.
 *
 * GRID_BASE_STEP at zoom ≥ 1. Zooming out multiplies the step by 5 whenever lines would
 * sit closer than MIN_GRID_SPACING_PX on screen, so the step only ever grows and every
 * coarse line lands on a fine one.
 */
export function gridStep(zoom: number): number {
    let step = GRID_BASE_STEP;
    while (step * zoom < MIN_GRID_SPACING_PX) step *= GRID_STEP_MULTIPLIER;
    return step;
}

/** A grid line in device pixels: whole-pixel start and width, so it is never blurred across two pixels. */
export type DeviceLine = { start: number; width: number };

/**
 * Snap a grid line at `cssPos` (CSS pixels from the canvas edge) to the device-pixel grid.
 *
 * The width is about one CSS pixel, rounded to a whole number of device pixels (at least 1),
 * and it's the same for every line, so lines don't flicker between widths while panning.
 * Snapping in CSS pixels instead breaks at fractional ratios: at 1.25 a 1 CSS px line is
 * 1.25 device px wide and lands across a pixel boundary (issue #8).
 */
export function snapGridLine(cssPos: number, pixelRatio: number): DeviceLine {
    return { start: Math.round(cssPos * pixelRatio), width: Math.max(1, Math.round(pixelRatio)) };
}

const BACKGROUND = "#ffffff";
const GRID_COLOR = "#e4e6eb";

/**
 * Draw one frame.
 *
 * Transform order: device-pixel scale → camera → world content (brainstorm.md §5).
 * The grid is drawn first, in device pixels, so its lines stay ~1 CSS px whatever the zoom
 * and always cover whole device pixels (snapGridLine).
 */
export function render(ctx: CanvasRenderingContext2D, viewport: Viewport, camera: Camera): void {
    const { cssWidth, cssHeight, pixelRatio } = viewport;

    // 1. Clear the whole backing store, in device pixels.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = BACKGROUND;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);

    // 2. Grid, visible range only, still in device pixels so every line is pixel-exact.
    drawGrid(ctx, cssWidth, cssHeight, pixelRatio, camera);

    // 3. From here on, one unit is one CSS pixel.
    ctx.scale(pixelRatio, pixelRatio);

    // 4. World content.
    ctx.scale(camera.zoom, camera.zoom);
    ctx.translate(-camera.x, -camera.y);
    for (const rect of TEST_RECTS) {
        ctx.fillStyle = rect.color;
        ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    }
}

/** Expects an identity transform: draws in device pixels, as filled rects rather than strokes. */
function drawGrid(
    ctx: CanvasRenderingContext2D,
    cssWidth: number,
    cssHeight: number,
    pixelRatio: number,
    camera: Camera,
): void {
    const step = gridStep(camera.zoom);
    const right = camera.x + cssWidth / camera.zoom;
    const bottom = camera.y + cssHeight / camera.zoom;
    const { width: deviceWidth, height: deviceHeight } = ctx.canvas;

    ctx.fillStyle = GRID_COLOR;
    // First line at or left of / above the visible edge, then every `step` world units.
    for (let wx = Math.floor(camera.x / step) * step; wx <= right; wx += step) {
        const line = snapGridLine((wx - camera.x) * camera.zoom, pixelRatio);
        ctx.fillRect(line.start, 0, line.width, deviceHeight);
    }
    for (let wy = Math.floor(camera.y / step) * step; wy <= bottom; wy += step) {
        const line = snapGridLine((wy - camera.y) * camera.zoom, pixelRatio);
        ctx.fillRect(0, line.start, deviceWidth, line.width);
    }
}
