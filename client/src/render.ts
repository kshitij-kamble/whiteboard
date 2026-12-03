// Rendering: draws the board from plain data. Owns no state (ADR 0002).
//
// Event handlers never draw. They change state and call invalidate(), and the
// frame scheduler draws at most once per frame (brainstorm.md §4).
//
// Spec for the pure parts: render.test.ts.

import { worldToScreen, type Camera } from "./camera.ts";
import { drawShape, shapeBounds, type Bounds } from "./shapes.ts";
import type { Shape, User } from "../../shared/protocol.ts";
import type { Viewport } from "./viewport.ts";

/** Smallest grid spacing at zoom ≥ 1, in world units. */
export const GRID_BASE_STEP = 20;
/** Grid lines closer than this on screen get replaced by a coarser step. */
export const MIN_GRID_SPACING_PX = 8;

/** Everything a frame draws besides the grid. */
export type Scene = {
    /** In paint order. */
    readonly shapes: readonly Shape[];
    readonly selection: ReadonlySet<string>;
    /** A shape to skip (text being edited in a textarea on top). */
    readonly hidden: string | null;
    /** Shapes drawn faded: marked by the eraser, not yet deleted. */
    readonly faded: ReadonlySet<string>;
    readonly marquee: Bounds | null;
    readonly cursors: Iterable<{ readonly user: User; readonly x: number; readonly y: number }>;
};

const SELECTION_COLOR = "#4f7cff";
const ERASING_ALPHA = 0.25;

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
export function render(ctx: CanvasRenderingContext2D, viewport: Viewport, camera: Camera, scene: Scene): void {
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
    // Only shapes that overlap the visible area: cheap culling for big boards.
    const visible: Bounds = { x: camera.x, y: camera.y, w: cssWidth / camera.zoom, h: cssHeight / camera.zoom };
    for (const shape of scene.shapes) {
        if (shape.id === scene.hidden) continue;
        const b = shapeBounds(shape);
        const pad = shape.strokeWidth + 20;
        if (b.x - pad > visible.x + visible.w || b.x + b.w + pad < visible.x) continue;
        if (b.y - pad > visible.y + visible.h || b.y + b.h + pad < visible.y) continue;
        ctx.globalAlpha = scene.faded.has(shape.id) ? ERASING_ALPHA : 1;
        drawShape(ctx, shape);
    }
    ctx.globalAlpha = 1;

    // 5. Selection and marquee: 1 CSS px lines whatever the zoom.
    ctx.lineWidth = 1 / camera.zoom;
    ctx.strokeStyle = SELECTION_COLOR;
    ctx.setLineDash([]);
    const pad = 4 / camera.zoom;
    for (const shape of scene.shapes) {
        if (!scene.selection.has(shape.id) || shape.id === scene.hidden) continue;
        const b = shapeBounds(shape);
        const sw = shape.type === "text" ? 0 : shape.strokeWidth / 2;
        ctx.strokeRect(b.x - sw - pad, b.y - sw - pad, b.w + 2 * (sw + pad), b.h + 2 * (sw + pad));
    }
    if (scene.marquee) {
        const m = scene.marquee;
        ctx.fillStyle = "rgba(79, 124, 255, 0.08)";
        ctx.fillRect(m.x, m.y, m.w, m.h);
        ctx.setLineDash([4 / camera.zoom, 3 / camera.zoom]);
        ctx.strokeRect(m.x, m.y, m.w, m.h);
        ctx.setLineDash([]);
    }

    // 6. Other people's cursors, in CSS pixels so they don't scale with zoom.
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    for (const c of scene.cursors) drawCursor(ctx, worldToScreen(camera, c), c.user);
}

function drawCursor(ctx: CanvasRenderingContext2D, at: { x: number; y: number }, user: User): void {
    ctx.save();
    ctx.translate(at.x, at.y);
    ctx.fillStyle = user.color;
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 16);
    ctx.lineTo(4.5, 12);
    ctx.lineTo(11, 12);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.font = `12px system-ui, sans-serif`;
    ctx.textBaseline = "top";
    const w = ctx.measureText(user.name).width;
    ctx.fillRect(10, 16, w + 10, 18);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(user.name, 15, 19);
    ctx.restore();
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
