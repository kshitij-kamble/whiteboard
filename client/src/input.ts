// Input: turns wheel, pointer and keyboard events into camera changes.
//
// Behaviour (decided in ideate.md / brainstorm.md §7):
//   wheel                → pan by (deltaX, deltaY)
//   Ctrl + wheel / pinch → zoom around the cursor (pinch arrives as wheel with ctrlKey: true)
//   Space + left drag    → pan; releasing Space mid-drag ends the pan
//   middle-button drag   → pan
//   left drag, view only → pan (a viewer has no tools to use it for; slice 3, align P15)
//
// The pure helpers at the top are tested in input.test.ts. attachInput is DOM
// wiring, checked by hand in the browser.

import { panBy, zoomAt, type Camera } from "./camera.ts";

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
 * Pixels pass through, lines are × LINE_HEIGHT_PX, pages are × `pageHeightPx` (the canvas height).
 */
export function normalizeWheelDelta(delta: WheelDelta, pageHeightPx: number): { x: number; y: number } {
    const scale = delta.deltaMode === 1 ? LINE_HEIGHT_PX : delta.deltaMode === 2 ? pageHeightPx : 1;
    return { x: delta.deltaX * scale, y: delta.deltaY * scale };
}

/**
 * Zoom change per pixel of wheel delta. A tuning value: one mouse notch (~100px)
 * zooms by about ×1.35, and a trackpad pinch (many small deltas) stays smooth.
 */
export const ZOOM_SENSITIVITY = 0.003;

/**
 * How much one zoom wheel event zooms, from its (pixel-normalised) deltaY.
 *
 * Exponential, so it's multiplicative (brainstorm.md §3): f(-d) × f(d) = 1, which means
 * zooming in and back out by the same amount lands on the same zoom. Negative deltaY
 * (wheel away from you, or pinch apart) zooms in.
 */
export function wheelZoomFactor(deltaYPx: number): number {
    return Math.exp(-deltaYPx * ZOOM_SENSITIVITY);
}

/**
 * Whether a pointerdown should start a pan: the middle button always, the main
 * button while Space is held or when there are no tools (view only). Otherwise the
 * left button stays free for tools.
 */
export function startsPan(button: number, spaceHeld: boolean, viewOnly = false): boolean {
    return button === 1 || (button === 0 && (spaceHeld || viewOnly));
}

/** True when keyboard focus is somewhere that types text, so Space must type a space. */
function isTypingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
}

/**
 * Attach all listeners to the canvas. Returns a function that removes them again.
 *
 * - wheel: pan, or zoom at the cursor with Ctrl (pinch arrives as Ctrl + wheel).
 *   Non-passive with preventDefault, or Ctrl + wheel zooms the whole page.
 * - pointer events: drag-to-pan with pointer capture, so the drag keeps working
 *   when the cursor leaves the canvas.
 * - Space (on window): held = main-button drags pan. Releasing it mid-drag ends the pan.
 */
export function attachInput(canvas: HTMLCanvasElement, camera: CameraStore, viewOnly: () => boolean = () => false): () => void {
    let spaceHeld = false;
    /** The drag in progress: which pointer, and where it was last (client px). */
    let pan: { pointerId: number; lastX: number; lastY: number } | null = null;

    const updateCursor = () => {
        canvas.style.cursor = pan ? "grabbing" : spaceHeld ? "grab" : "";
    };

    const endPan = () => {
        if (!pan) return;
        if (canvas.hasPointerCapture(pan.pointerId)) canvas.releasePointerCapture(pan.pointerId);
        pan = null;
        updateCursor();
    };

    const onWheel = (event: WheelEvent) => {
        event.preventDefault();
        const delta = normalizeWheelDelta(event, canvas.clientHeight);
        const current = camera.get();
        if (event.ctrlKey) {
            const rect = canvas.getBoundingClientRect();
            const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top };
            camera.set(zoomAt(current, anchor, wheelZoomFactor(delta.y)));
        } else {
            // Scrolling down shows what's below, so the content moves up: the opposite of the delta.
            camera.set(panBy(current, { x: -delta.x, y: -delta.y }));
        }
    };

    const onPointerDown = (event: PointerEvent) => {
        if (pan || !startsPan(event.button, spaceHeld, viewOnly())) return;
        event.preventDefault();
        canvas.setPointerCapture(event.pointerId);
        pan = { pointerId: event.pointerId, lastX: event.clientX, lastY: event.clientY };
        updateCursor();
    };

    const onPointerMove = (event: PointerEvent) => {
        if (!pan || event.pointerId !== pan.pointerId) return;
        // Movement is a difference of two screen points, so the canvas offset cancels out.
        const delta = { x: event.clientX - pan.lastX, y: event.clientY - pan.lastY };
        pan.lastX = event.clientX;
        pan.lastY = event.clientY;
        camera.set(panBy(camera.get(), delta));
    };

    const onPointerEnd = (event: PointerEvent) => {
        if (pan && event.pointerId === pan.pointerId) endPan();
    };

    // Windows starts middle-button autoscroll from the mouse event, which pointerdown's
    // preventDefault doesn't always reach, so stop it here too.
    const onMouseDown = (event: MouseEvent) => {
        if (event.button === 1) event.preventDefault();
    };

    const onKeyDown = (event: KeyboardEvent) => {
        if (event.code !== "Space" || isTypingTarget(event.target)) return;
        event.preventDefault();
        if (event.repeat || spaceHeld) return;
        spaceHeld = true;
        updateCursor();
    };

    const onKeyUp = (event: KeyboardEvent) => {
        if (event.code !== "Space" || !spaceHeld) return;
        spaceHeld = false;
        // Decided in brainstorm §7: releasing Space ends a Space-drag. A middle-button drag
        // doesn't need Space, but ending it too keeps the rule simple.
        endPan();
        updateCursor();
    };

    // Switching windows while Space is down never delivers its keyup.
    const onBlur = () => {
        spaceHeld = false;
        endPan();
        updateCursor();
    };

    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerEnd);
    canvas.addEventListener("pointercancel", onPointerEnd);
    canvas.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);

    return () => {
        endPan();
        canvas.removeEventListener("wheel", onWheel);
        canvas.removeEventListener("pointerdown", onPointerDown);
        canvas.removeEventListener("pointermove", onPointerMove);
        canvas.removeEventListener("pointerup", onPointerEnd);
        canvas.removeEventListener("pointercancel", onPointerEnd);
        canvas.removeEventListener("mousedown", onMouseDown);
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp);
        window.removeEventListener("blur", onBlur);
        canvas.style.cursor = "";
    };
}
