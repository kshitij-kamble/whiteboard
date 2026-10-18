// The camera: which part of the endless board this viewer is looking at.
//
// View state, not document state: every viewer has their own camera, and it is
// never synced or saved with the board. Pure functions only, with no DOM, so
// everything here runs in Vitest's Node environment.
//
// Coordinate spaces:
//   screen: CSS pixels relative to the canvas's top-left corner (what pointer events give you,
//           minus the canvas's position on the page).
//   world:  board units. Shapes live here. At zoom 1, one world unit is one CSS pixel.
//
// Spec: camera.test.ts.

import { todo } from "./todo.ts";

export type Point = {
    readonly x: number;
    readonly y: number;
};

export type Camera = {
    /** World x at the canvas's top-left corner. */
    readonly x: number;
    /** World y at the canvas's top-left corner. */
    readonly y: number;
    /** Screen pixels per world unit. 1 = 100%, 2 = 200%. */
    readonly zoom: number;
};

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 10;

/**
 * The world point shown at a screen point.
 *
 * TODO(you): by definition, screen (0, 0) shows world (camera.x, camera.y).
 * Moving one screen pixel right moves 1 / zoom world units right.
 */
export function screenToWorld(camera: Camera, screen: Point): Point {
    return todo("screenToWorld");
}

/**
 * The screen point where a world point appears.
 *
 * TODO(you): the exact inverse of screenToWorld.
 */
export function worldToScreen(camera: Camera, world: Point): Point {
    return todo("worldToScreen");
}

/**
 * Keep a zoom level inside [MIN_ZOOM, MAX_ZOOM].
 *
 * TODO(you)
 */
export function clampZoom(zoom: number): number {
    return todo("clampZoom");
}

/**
 * Move the camera so the board content follows a drag of `screenDelta` pixels.
 * Dragging right by 10px means everything on screen moves right by 10px.
 *
 * TODO(you): returns a new camera with the same zoom. Careful with the sign, and
 * with units: the delta is in screen pixels, the camera position is in world units.
 */
export function panBy(camera: Camera, screenDelta: Point): Camera {
    return todo("panBy");
}

/**
 * Zoom by `factor` (2 = twice as close) around the screen point `anchor`, usually the cursor.
 *
 * TODO(you): the new zoom is clampZoom(camera.zoom * factor). Invariant: the
 * world point under `anchor` before the zoom is still under `anchor` after it.
 * Work out the new x and y from that invariant; brainstorm.md §2 explains why
 * changing only the zoom isn't enough.
 */
export function zoomAt(camera: Camera, anchor: Point, factor: number): Camera {
    return todo("zoomAt");
}
