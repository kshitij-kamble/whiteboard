// Viewport: the canvas's size on screen and the screen's pixel density.
//
// Keeps the canvas's backing store (canvas.width / canvas.height, in device
// pixels) matched to its CSS size × devicePixelRatio, so drawing stays sharp
// (brainstorm.md §5). DOM-only, checked by hand: resize the window, drag it to
// another monitor, change the browser zoom.

import { todo } from "./todo.ts";

export type Viewport = {
    /** Canvas size in CSS pixels: the size of screen space. */
    readonly cssWidth: number;
    readonly cssHeight: number;
    /** Device pixels per CSS pixel (window.devicePixelRatio, e.g. 1, 1.25, 2). */
    readonly pixelRatio: number;
};

export type ViewportHandle = {
    /** The current size. Always up to date, so it's cheap to call every frame. */
    get(): Viewport;
    /** Stop observing. */
    dispose(): void;
};

/**
 * Start tracking the canvas's size and pixel ratio. Calls `onChange` after
 * every change (and once at the start), so the caller can redraw.
 *
 * TODO(you):
 * - ResizeObserver on the canvas. Prefer devicePixelContentBoxSize (exact device
 *   pixels) when the browser provides it, observing with { box: "device-pixel-content-box" };
 *   otherwise fall back to CSS size × devicePixelRatio, rounded.
 * - Set canvas.width / canvas.height to the device-pixel size. Note: setting them
 *   clears the canvas and resets the context's transform.
 * - devicePixelRatio changes when the window moves to another screen or the page
 *   zoom changes: watch matchMedia(`(resolution: ${devicePixelRatio}dppx)`) and
 *   re-create the query after each change (MDN devicePixelRatio example).
 */
export function createViewport(canvas: HTMLCanvasElement, onChange: () => void): ViewportHandle {
    return todo("createViewport");
}
