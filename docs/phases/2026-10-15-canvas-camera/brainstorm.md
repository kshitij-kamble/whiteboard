# Brainstorm — canvas-camera

_Entered 2026-10-15._

No ADR is needed. Every choice below stays inside the client's camera and
renderer modules and can be changed without touching other layers.

## 1. Camera model: how to store "where am I looking"

Prior art, read from the source:
- **Excalidraw** (`packages/common/src/utils.ts`):
  `viewport = (scene + scroll) * zoom + offset`, and
  `scene = (viewport - offset) / zoom - scroll`.
- **tldraw** (`Editor.ts`, `TLCamera {x, y, z}`):
  `screen = (page + camera) * z + screenOrigin`.

Both use the same shape: **add an offset in world units, then scale.**

| Candidate | Screen from world | Notes |
|---|---|---|
| A. Scroll offset (Excalidraw, tldraw) | `(w + off) * zoom` | `off` is the *negative* of the world point at the top-left. Easy to get the sign wrong. |
| B. Top-left world point | `(w - origin) * zoom` | Same math as A with the sign flipped. `origin` means "the world point at the screen's top-left corner". |
| C. Centre point | `(w - centre) * zoom + viewport / 2` | The view stays centred when the window resizes. Handy later for "follow this user" or "zoom to fit". Every formula needs the viewport size. |
| D. Full 2D matrix (`DOMMatrix`) | `M · w` | Handles rotation too, and `inverse()` is built in. Hides the math we want to learn, and we don't need rotation. |

**Chosen: B.** `camera = { x, y, zoom }`, where `(x, y)` is the world point
at the canvas's top-left corner. It's the same model as Excalidraw and tldraw,
so their code stays easy to read, but the name says what the value means.
When the window resizes, the top-left stays fixed and more board appears on
the right and bottom, which is how those tools behave. C is the fallback if
centring turns out to matter.

Screen points are **relative to the canvas** (`clientX - rect.left`), not to
the page. That's the `offsetLeft` / `screenOrigin` term both tools carry.

## 2. Zoom toward the cursor ← the user's derivation

Plain `zoom *= k` scales around the canvas's top-left corner (where
screen = 0), so everything else slides toward or away from that corner.

**Invariant:** the world point under the cursor before the zoom is the same
world point under the cursor after it.

The user derives the camera update from that invariant during Implement.
A spec test pins it down: for a fixed cursor, `screenToWorld(cursor)` before
equals `screenToWorld(cursor)` after.

## 3. Zoom step: how much one wheel event zooms

| Candidate | Behaviour |
|---|---|
| Additive (`zoom += -deltaY * k`, the MDN example) | A step is huge at 10% zoom and tiny at 800%. Zooming in and then out doesn't return to where you started. |
| **Multiplicative** (`zoom *= f(deltaY)`) | Each step changes the zoom by the same *ratio* at every level. In then out returns to the start. |

**Chosen: multiplicative.** The factor grows smoothly with `deltaY`, so small
frequent pinch deltas and large mouse-notch deltas both feel right.
Normalise `deltaMode` (lines and pages) to pixels first. Clamp zoom to
roughly **0.1 – 10**; tune the exact numbers by feel.

## 4. Render scheduling

| Candidate | Problem |
|---|---|
| Draw inside every event handler | Several `wheel` / `pointermove` events can arrive in one frame, so we'd draw several times per frame and throw most of them away. |
| A `requestAnimationFrame` loop that never stops | Redraws 60–120 times a second while nothing changes, which burns battery. |
| **Invalidate + one scheduled frame** | Handlers only change state and call `invalidate()`, which requests one frame if none is pending. Then draw once. |

**Chosen: invalidate + one scheduled frame.** It's simple, idle costs nothing,
and it's the shape the shapes layer will build on. Event handlers never draw.

## 5. High-DPI and resizing

From MDN (`devicePixelRatio`, `ResizeObserverEntry.devicePixelContentBoxSize`):
- **Sharpness:** set the canvas's CSS size, set its backing store to CSS size
  × `devicePixelRatio`, then scale the context by the ratio so drawing code
  works in CSS pixels.
- **Resizing:** use `ResizeObserver`. `devicePixelContentBoxSize` gives exact
  device pixels, but MDN marks it "limited availability" (Safari is
  unconfirmed). Use it when present, and otherwise fall back to CSS size ×
  `devicePixelRatio`.
- **Moving to another monitor:** `devicePixelRatio` changes when the window
  moves to a screen with different density, or when the page zoom changes.
  Detect it with `matchMedia('(resolution: <dpr>dppx)')`, re-created after
  each change.

Transform order when drawing: **device-pixel scale → camera → world content.**
Two separate transforms, so the camera never has to know about the pixel ratio.

## 6. Background grid

- Draw the grid in **screen space**: compute line positions from the camera
  and draw 1px lines on half-pixel positions. Lines drawn in world space
  would get thicker with zoom and blur.
- Draw only the visible range (from the camera and the viewport).
- **Adaptive spacing:** when lines would be closer than about 8px on screen,
  switch to a coarser step (×5 or ×10). Without this, at 10% zoom the screen
  becomes a solid grey wall of lines.
- Dots or lines: a look-and-feel choice, made during Implement.

## 7. Input wiring (behaviour decided in ideate)

- `wheel` listener with `{ passive: false }` and `preventDefault()`, otherwise
  Ctrl + wheel zooms the browser page. Branch on `ctrlKey`: true → zoom at the
  cursor; false → pan by `deltaX`/`deltaY` (Shift + wheel: the browser may
  already swap the axes; check this).
- Drag-to-pan: on `pointerdown` with (Space held and `button === 0`) or
  `button === 1`, call `setPointerCapture`. Pan by the pointer's movement,
  divided by zoom because the movement is in screen pixels. End on
  `pointerup` / `pointercancel`.
- Middle button: `preventDefault()` on `pointerdown` to stop Windows
  autoscroll (general browser behaviour, not on the MDN page; test it).
- Space: `preventDefault()` so the page doesn't scroll. Ignore auto-repeat
  (`event.repeat`), and ignore Space while focus is in a text field. Cursor:
  `grab`, then `grabbing` during a drag.
- **Decided:** releasing Space mid-drag ends the pan.

## 8. Module boundaries (sketch; Prep makes them concrete)

- `client/src/camera.ts`: pure functions with no DOM: `screenToWorld`,
  `worldToScreen`, `panBy`, `zoomAt`, `clampZoom`. **Written by the user**,
  and the main test target.
- `client/src/viewport.ts`: canvas sizing, pixel ratio, ResizeObserver,
  `invalidate()`. Mostly browser plumbing, but the pixel-ratio part is a
  learning goal, so **written by the user** from a stub.
- `client/src/input.ts`: maps wheel, pointer and keyboard events to camera
  calls. **Written by the user.**
- `client/src/render.ts`: clear the canvas, draw the grid and the test shapes.
  **Written by the user.**
- `client/src/main.ts` and `index.html`: wire everything together. Claude
  writes these (plumbing).
- The camera is view state, so it lives in `client/` and **never** in
  `shared/`.

## References

- Excalidraw coordinate conversion: [`packages/common/src/utils.ts`](https://github.com/excalidraw/excalidraw/blob/master/packages/common/src/utils.ts)
- tldraw camera: [Camera system](https://tldraw.dev/sdk-features/camera), [TLCamera](https://tldraw.dev/reference/tlschema/TLCamera), [`Editor.ts`](https://github.com/tldraw/tldraw/blob/main/packages/editor/src/lib/editor/Editor.ts)
- MDN: [devicePixelRatio](https://developer.mozilla.org/en-US/docs/Web/API/Window/devicePixelRatio), [devicePixelContentBoxSize](https://developer.mozilla.org/en-US/docs/Web/API/ResizeObserverEntry/devicePixelContentBoxSize), [wheel](https://developer.mozilla.org/en-US/docs/Web/API/Element/wheel_event), [deltaMode](https://developer.mozilla.org/en-US/docs/Web/API/WheelEvent/deltaMode), [setPointerCapture](https://developer.mozilla.org/en-US/docs/Web/API/Element/setPointerCapture), [MouseEvent.button](https://developer.mozilla.org/en-US/docs/Web/API/MouseEvent/button)
- [Why panning and zooming in a web app can't be perfect](https://www.mappedin.com/resources/blog/why-panning-and-zooming-in-a-web-app-cant-be-perfect/) (Mappedin)
