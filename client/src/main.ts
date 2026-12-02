// Wiring only: creates the pieces and connects them. No logic lives here.

import type { Camera } from "./camera.ts";
import { attachInput } from "./input.ts";
import { createFrameScheduler, render } from "./render.ts";
import { createViewport } from "./viewport.ts";

const canvas = document.querySelector<HTMLCanvasElement>("#board");
if (!canvas) throw new Error('index.html is missing <canvas id="board">');

const ctx = canvas.getContext("2d");
if (!ctx) throw new Error("2D canvas context not available");

let camera: Camera = { x: 0, y: 0, zoom: 1 };

const frames = createFrameScheduler(() => render(ctx, viewport.get(), camera));
const viewport = createViewport(canvas, () => frames.invalidate());

// First frame before input: drawing works on screen before attachInput is written.
frames.invalidate();

attachInput(canvas, {
    get: () => camera,
    set: (next) => {
        camera = next;
        frames.invalidate();
    },
});
