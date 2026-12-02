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
 */
export function screenToWorld(camera: Camera, screen: Point): Point {
    const x = camera.x + screen.x / camera.zoom;
    const y = camera.y + screen.y / camera.zoom;
    return { x, y };
}

/**
 * The screen point where a world point appears.
 */
export function worldToScreen(camera: Camera, world: Point): Point {
    const x = (world.x - camera.x) * camera.zoom;
    const y = (world.y - camera.y) * camera.zoom;
    return { x, y };
}

/**
 * Keep a zoom level inside [MIN_ZOOM, MAX_ZOOM].
 */
export function clampZoom(zoom: number): number {
    if (zoom > MAX_ZOOM) {
        return MAX_ZOOM;
    }
    if (zoom < MIN_ZOOM) {
        return MIN_ZOOM;
    }
    return zoom;
}

/**
 * Move the camera so the board content follows a drag of `screenDelta` pixels.
 * Dragging right by 10px means everything on screen moves right by 10px.
 *
 * The delta is in screen pixels, so it's divided by zoom to get world units. The camera
 * moves opposite to the content, hence the minus.
 */
export function panBy(camera: Camera, screenDelta: Point): Camera {
    const x = camera.x - screenDelta.x / camera.zoom;
    const y = camera.y - screenDelta.y / camera.zoom;
    return { x, y, zoom: camera.zoom };
}

/**
 * Zoom by `factor` (2 = twice as close) around the screen point `anchor`, usually the cursor.
 */
export function zoomAt(camera: Camera, anchor: Point, factor: number): Camera {
    const zoom = clampZoom(camera.zoom * factor);
    const before = screenToWorld(camera, anchor);
    const x = before.x - anchor.x / zoom;
    const y = before.y - anchor.y / zoom;
    return { x, y, zoom };
}
