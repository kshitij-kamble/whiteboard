// Viewport: the canvas's size on screen and the screen's pixel density.
//
// Keeps the canvas's backing store (canvas.width / canvas.height, in device
// pixels) matched to its CSS size × devicePixelRatio, so drawing stays sharp
// (brainstorm.md §5). DOM-only, checked by hand: resize the window, drag it to
// another monitor, change the browser zoom.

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
 * - ResizeObserver on the canvas. Uses devicePixelContentBoxSize (exact device
 *   pixels) when the browser provides it; otherwise CSS size × devicePixelRatio,
 *   rounded. MDN marks devicePixelContentBoxSize "limited availability".
 * - devicePixelRatio changes when the window moves to another screen or the page
 *   zoom changes. A media query on the current ratio fires once when it stops
 *   matching, so it is re-created after each change (MDN devicePixelRatio example).
 */
export function createViewport(canvas: HTMLCanvasElement, onChange: () => void): ViewportHandle {
    let cssWidth = canvas.clientWidth;
    let cssHeight = canvas.clientHeight;
    /** Exact backing-store size from the browser, when it reports one. */
    let devicePixelSize: { width: number; height: number } | null = null;
    let current: Viewport = { cssWidth, cssHeight, pixelRatio: window.devicePixelRatio };

    const apply = () => {
        const pixelRatio = window.devicePixelRatio;
        const width = devicePixelSize?.width ?? Math.round(cssWidth * pixelRatio);
        const height = devicePixelSize?.height ?? Math.round(cssHeight * pixelRatio);
        // Assigning width/height clears the canvas even when the value is the same, so only do it on change.
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        current = { cssWidth, cssHeight, pixelRatio };
        onChange();
    };

    const observer = new ResizeObserver((entries) => {
        const entry = entries.find((e) => e.target === canvas);
        if (!entry) return;
        const box = entry.contentBoxSize[0];
        cssWidth = box ? box.inlineSize : entry.contentRect.width;
        cssHeight = box ? box.blockSize : entry.contentRect.height;
        const device = entry.devicePixelContentBoxSize?.[0];
        devicePixelSize = device ? { width: device.inlineSize, height: device.blockSize } : null;
        apply();
    });
    try {
        observer.observe(canvas, { box: "device-pixel-content-box" });
    } catch {
        // Browsers that don't know this box value reject it; fall back to the CSS box.
        observer.observe(canvas, { box: "content-box" });
    }

    let stopWatchingRatio = () => {};
    const watchRatio = () => {
        stopWatchingRatio();
        const query = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
        const onRatioChange = () => {
            watchRatio();
            // With device-pixel-content-box the observer also fires, with the new exact size.
            // Without it, nothing else notices, so recompute from the CSS size here.
            apply();
        };
        query.addEventListener("change", onRatioChange);
        stopWatchingRatio = () => query.removeEventListener("change", onRatioChange);
    };
    watchRatio();

    apply();

    return {
        get: () => current,
        dispose() {
            observer.disconnect();
            stopWatchingRatio();
        },
    };
}
