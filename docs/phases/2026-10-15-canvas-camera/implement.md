# Implement — canvas-camera

_Entered 2026-10-18._

Until 2026-12-02 the user wrote every `TODO(you)` and Claude reviewed and gave
hints (docs/rules/user-writes-core-logic.md). That rule is now retired, so
Claude may write the remaining pieces.

## Progress

- [x] `camera.ts`: screenToWorld, worldToScreen, clampZoom, panBy, zoomAt (14 tests)
- [x] `render.ts`: createFrameScheduler, gridStep (8 tests)
- [x] `viewport.ts`: createViewport (manual check)
- [x] `render.ts`: render (manual check; the board appears)
- [x] `input.ts`: normalizeWheelDelta, wheelZoomFactor, startsPan (10 tests)
- [x] `input.ts`: attachInput (manual check; pan and zoom work)
- [x] Manual checks: ideate success criteria 1–6, mouse + trackpad, Chrome + Firefox

## Notes

_Discoveries, reversals of prep (with the reason), and anything skipped with
"I'm choosing to skip learning this" go here._

- 2026-10-27: `screenToWorld`, `worldToScreen`, `clampZoom` and `zoomAt` were
  written by the user. Claude made two visual explainers to help: a zoomAt lab
  (https://claude.ai/artifact/2PkRgttRnEPJk6EDKE682j) and a panBy lab
  (https://claude.ai/artifact/M37bF2EU5oJZmqFc75ARME).
- 2026-12-02: `user-writes-core-logic` retired by the user to move faster.
  `panBy` was written by Claude, so the user hasn't practised it; the panBy lab
  covers its two traps (sign, and screen px vs world units).
- 2026-12-02: Claude wrote render.ts, viewport.ts and input.ts; 32/32 tests pass.
  Smoke-checked in Chrome (DPR 1.25): board renders, backing store 1920×919 for
  1536×735 CSS, wheel pans, Ctrl+wheel zooms at the cursor and clamps at 10%/1000%,
  Space+drag pans with grab/grabbing cursors, no console errors. Choices made:
  grid steps ×5 (20, 100, 500…); `wheelZoomFactor = exp(-deltaY × 0.003)`
  (≈×1.35 per mouse notch, tune by feel); releasing Space also ends a
  middle-button pan; middle-button autoscroll is blocked on `mousedown` as well
  as `pointerdown`. Not yet checked by a person: real trackpad pinch,
  middle-button drag, Firefox, moving to another monitor.
- 2026-12-02: For success criterion 8, Claude made a "Pointer to Pixel"
  explainer (https://claude.ai/artifact/Q9x4FhZDoxLQbnzSTxnKuQ): a live
  mini-board, a device-pixel magnifier, the transform order, the viewport and
  input wiring, and eight self-check questions. Finding: at a 1.25 pixel ratio
  the half-pixel grid lines are slightly soft. Snapping in device pixels would
  fix it; candidate for /backlog.
- 2026-12-02: The user ran the manual checks for success criteria 1–6 and all
  passed: first load, Space+drag and middle-button pan, Ctrl+wheel and
  trackpad pinch zoom at the cursor, zoom limits and grid readability, crisp
  lines (after the #8 fix), resize and display-scale changes, in Chrome and
  Firefox, with no console errors. Criterion 8 remains.
