// Input: turns wheel, pointer and keyboard events into camera changes.
//
// Behaviour (decided in ideate.md / brainstorm.md §7):
//   wheel                → pan by (deltaX, deltaY)
//   Ctrl + wheel / pinch → zoom around the cursor (pinch arrives as wheel with ctrlKey: true)
//   Space + left drag    → pan; releasing Space mid-drag ends the pan
//   middle-button drag   → pan
//
// The pure helpers at the top are tested in input.test.ts. attachInput is DOM
// wiring, checked by hand in the browser.

import type { Camera } from "./camera.ts";
import { todo } from "./todo.ts";

/** Pixels per line when a wheel reports deltaMode = DOM_DELTA_LINE. A tuning value. */
export const LINE_HEIGHT_PX = 16;

/** Read and write access to the current camera. `set` also schedules a redraw. */
export type CameraStore = {
    get(): Camera;
    set(next: Camera): void;
};

/** The parts of a WheelEvent the helpers need: plain data, so tests don't need a browser. */
export type WheelDelta = {
    readonly deltaX: number;
    readonly deltaY: number;
    /** 0 = pixels, 1 = lines, 2 = pages (WheelEvent.DOM_DELTA_*). */
    readonly deltaMode: number;
};

/**
 * Convert a wheel delta to pixels, whatever unit the device reported.
 *
 * TODO(you): pixels pass through unchanged, lines are multiplied by
 * LINE_HEIGHT_PX, and pages by `pageHeightPx` (the canvas height).
 */
export function normalizeWheelDelta(delta: WheelDelta, pageHeightPx: number): { x: number; y: number } {
    return todo("normalizeWheelDelta");
}

/**
 * How much one zoom wheel event zooms, from its (pixel-normalised) deltaY.
 *
 * TODO(you): multiplicative (brainstorm.md §3). Negative deltaY (wheel away from you,
 * or pinch apart) zooms in (factor > 1); positive zooms out; 0 → exactly 1.
 * Zooming in by d and then out by d must land back at the same zoom.
 * Pick a sensitivity that feels right with both a mouse and a trackpad.
 */
export function wheelZoomFactor(deltaYPx: number): number {
    return todo("wheelZoomFactor");
}

/**
 * Whether a pointerdown should start a pan.
 *
 * TODO(you): yes for the middle button (1); yes for the main button (0) while
 * Space is held; otherwise no. The left button on its own stays free for tools.
 */
export function startsPan(button: number, spaceHeld: boolean): boolean {
    return todo("startsPan");
}

/**
 * Attach all listeners to the canvas. Returns a function that removes them again.
 *
 * TODO(you), using the helpers above:
 * - wheel: register with { passive: false } and call preventDefault(), or Ctrl + wheel
 *   zooms the whole browser page. Screen points must be canvas-relative
 *   (clientX - canvas.getBoundingClientRect().left).
 * - pointerdown / pointermove / pointerup / pointercancel: drag-to-pan with
 *   setPointerCapture. preventDefault() on a middle-button pointerdown to stop
 *   Windows autoscroll.
 * - keydown / keyup for Space (on window): preventDefault so the page doesn't
 *   scroll, ignore event.repeat, ignore it while focus is in a text field.
 * - cursor feedback: "grab" while Space is held, "grabbing" during a pan.
 */
export function attachInput(canvas: HTMLCanvasElement, camera: CameraStore): () => void {
    return todo("attachInput");
}
