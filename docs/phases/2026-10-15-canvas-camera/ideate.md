# Ideate — canvas-camera

_Entered 2026-10-15._

## Problem

A whiteboard is an endless surface viewed through a window. The screen shows a
small part of it, and the person moves that window around (pan) and changes
how much of the surface it shows (zoom). Without that:

- No later layer has a coordinate system. A shape at "x = 300" has no meaning
  until we know whether that's screen pixels or a position on the board.
- Every layer would do its own screen ↔ board conversion, and they would drift
  apart. Hit testing would then disagree with what's drawn.

## Why now / why first

Every layer depends on this one. Shapes are stored in world coordinates,
clicks arrive in screen coordinates, and the camera is what converts between
them. It's also the smallest self-contained problem in the project: mostly
math, easy to test, with no networking.

## Who it's for

- **The learner (user).** First real contact with immediate-mode rendering
  and coordinate spaces.
- **Anyone using the board.** Moving around should feel like Excalidraw, Miro
  or Figma, not like a web page that happens to scroll.

## What other people on the board experience

**Nothing, on purpose.** The camera belongs to each viewer, not to the board.
Two people on the same board look at different places at different zooms.
That means the camera is never synced and never saved as part of the board.
This is the first time we separate *document state* (shared, saved) from
*view state* (per-person, short-lived). Sync and presence depend on that
split later.

## Success looks like

1. Opening the dev server shows a full-window canvas with a background grid
   (or dots) and two or three fixed test shapes placed in world coordinates.
2. **Pan:** dragging (with a key or button to be agreed) moves the view, and
   the content follows the pointer exactly, with no slipping.
3. **Zoom toward the cursor:** the point on the board under the cursor stays
   under the cursor while zooming in or out.
4. Zoom stays within sensible limits, and the grid stays readable at every
   zoom level.
5. **Sharp on high-DPI screens:** no blurry lines on a laptop display.
6. Resizing the window or moving it to another monitor neither breaks the
   view nor blurs it.
7. Converting screen → world → screen returns the starting point (tested).
8. The user can explain, without notes, how a screen point becomes a world
   point and why zoom toward the cursor works.

## What if we don't

There's nowhere to put shapes, so nothing else can start.

## Learning goals

- Coordinate spaces: screen (CSS pixels), canvas backing store (device
  pixels), world.
- The camera as a transform: offset + scale, and its inverse.
- Zoom toward a point: why plain scaling drifts, and the fix.
- Immediate-mode rendering: clear and redraw, with at most one redraw per frame.
- `devicePixelRatio` and why canvases blur.
- Pointer events: dragging with pointer capture, and wheel events from a mouse
  versus a trackpad.

## Out of scope

Shape model and editing, selection, hit testing on real shapes, tools other
than pan, undo, any networking, and remembering the camera across reloads.

## Input decisions (resolved with the user)

- **Mouse and trackpad must both work.** Browsers can't reliably tell them
  apart: both send `wheel` events, and trackpad momentum defeats guesses based
  on timing or sideways movement. So gestures must make sense on both,
  without detecting the device.
- **Wheel pans, Ctrl + wheel zooms** (Figma/Excalidraw convention). Trackpad
  two-finger swipe pans in any direction. Pinch arrives as `wheel` with
  `ctrlKey: true`, so it zooms through the same path. Mouse: the wheel pans
  up and down, Shift + wheel pans sideways, Ctrl + wheel zooms.
- **Mouse drag-to-pan: Space + drag and middle-button drag.** Left-drag stays
  free for tools. A hand tool (`H`) comes with the tools layer, for touch
  screens and people without a keyboard.
