# Prep — canvas-camera

_Entered 2026-10-18._

The skeleton is in `client/src/`. Every core function exists with its final
signature and throws `TODO(you): <name>` until written. `npm run typecheck`
passes, and all 32 spec tests fail, each with its own TODO message.

## Files and owners

| File | Contains | Written by |
|---|---|---|
| `camera.ts` | `Camera`, `Point`, `MIN_ZOOM`/`MAX_ZOOM`, `screenToWorld`, `worldToScreen`, `clampZoom`, `panBy`, `zoomAt` | **user** |
| `render.ts` | `createFrameScheduler`, `gridStep`, `render`, `TEST_RECTS` (data) | **user** |
| `viewport.ts` | `createViewport`: sizing, pixel ratio, ResizeObserver, matchMedia | **user** |
| `input.ts` | `normalizeWheelDelta`, `wheelZoomFactor`, `startsPan`, `attachInput` | **user** |
| `main.ts` | wiring: camera variable, scheduler, viewport, input | Claude |
| `todo.ts` | `todo()` placeholder | Claude |
| `*.test.ts` | spec tests for every pure function | Claude |

## Contracts

- **Camera** is immutable data: `{ x, y, zoom }`, where `(x, y)` is the world
  point at the canvas's top-left corner. Functions return a new camera and
  never modify the one passed in.
- **Screen points** are CSS pixels relative to the canvas, not the page.
- **One source of truth:** `main.ts` holds the only `camera` variable.
  `input.ts` reads and writes it through `CameraStore`, and `set()` triggers
  `invalidate()`.
- **Handlers never draw.** All drawing goes through
  `createFrameScheduler(...).invalidate()`.
- **Two transforms when drawing:** pixel ratio, then camera. `camera.ts` never
  sees the pixel ratio.
- **No DOM in pure modules:** `camera.ts` and the helpers in `input.ts` and
  `render.ts` take plain data, so the tests run in Node.

## Spec tests (32)

- `camera.test.ts` (16): the definition of the camera origin; the scale at
  zoom 2; round trips both ways across five cameras and four points; clamp
  limits; panning moves content by exactly the drag and keeps the zoom without
  mutating the input; zoom toward the cursor keeps the anchor fixed (including
  when clamped); the factor multiplies the zoom; factor 1 changes nothing.
- `input.test.ts` (10): deltaMode pixel, line and page conversion; the zoom
  factor is 1 at 0, its direction, in-then-out returns to the start, larger
  deltas zoom more; which buttons start a pan.
- `render.test.ts` (8): the scheduler coalesces many invalidations into one
  draw, does nothing when idle, reschedules after a frame and during a draw;
  grid spacing is the base step at zoom ≥ 1, never below 8px on screen, never
  shrinks while zooming out, always a multiple of the base step.

## Checked by hand (no test)

`createViewport`, `render`, `attachInput`: success criteria 1–6 in ideate.md,
in Chrome and Firefox, with a mouse and a trackpad, on a high-DPI screen if
available.

## Suggested order

1. `camera.ts` top to bottom. `zoomAt` is the puzzle.
2. `createFrameScheduler`, `gridStep`.
3. `createViewport`, then `render`. **The board appears on screen here.**
4. The input helpers, then `attachInput`. **Pan and zoom work here.**

## Deliberately absent

- **Board model and operations:** the shapes arc. `TEST_RECTS` is throwaway data.
- **Undo:** camera moves aren't undoable in any of the reference tools.
- **Sync contract and two-client check:** the camera is view state, never
  shared, so nothing here touches shared board state.
- **Saving the camera across reloads:** out of scope (ideate.md).
