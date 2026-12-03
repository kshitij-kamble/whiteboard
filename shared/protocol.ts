// Wire format shared by client and server. Types only, so the Vercel function
// never needs to import runtime code from outside api/.
//
// Sync model (ADR 0004): clients send numbered batches of operations; the server
// applies them one at a time, and that order is the only order. Each property of a
// shape is last-writer-wins in it. Clients show the confirmed state with their own
// unacknowledged batches re-applied on top.

export type ShapeType = "pen" | "rect" | "ellipse" | "arrow" | "text";

export type Shape = {
    readonly id: string;
    readonly type: ShapeType;
    /**
     * World position. rect / ellipse / arrow: start corner, and w / h may be negative
     * (an arrow points from (x, y) to (x + w, y + h)). pen: origin that `points` are
     * relative to. text: top-left.
     */
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    /** pen only: flat [x0, y0, x1, y1, …], relative to (x, y). */
    readonly points?: readonly number[];
    /** text only. */
    readonly text?: string;
    readonly fontSize?: number;
    readonly stroke: string;
    readonly fill: boolean;
    readonly strokeWidth: number;
    /** Paint order: higher draws on top. */
    readonly z: number;
};

export type User = {
    readonly id: string;
    readonly name: string;
    readonly color: string;
};

/** Everything about a shape that `set` may change. */
export type ShapeProps = Omit<Shape, "id" | "type">;

/**
 * One change to the board. The apply rule (client/src/ops.ts, the memory store and
 * the Lua script in api/ws.ts all follow it):
 * - put: store the shape, unless it's new and the board is full.
 * - set: if the shape exists, overwrite the given properties. Otherwise nothing:
 *   only `put` creates, so a delete beats a concurrent edit.
 * - del: remove the shape, if it exists.
 */
export type Op =
    | { k: "put"; shape: Shape }
    | { k: "set"; id: string; props: Partial<ShapeProps> }
    | { k: "del"; id: string };

export type ClientMessage =
    /** `session` is new on every page load; batch numbers count up from 1 within it. */
    | { t: "join"; board: string; user: User; session: string }
    | { t: "ops"; batch: number; ops: Op[] }
    | { t: "cursor"; x: number; y: number } // world coordinates
    | { t: "ping" };

export type ServerMessage =
    /** `acked`: the last batch of this session the board has applied (0 if none). */
    | { t: "snapshot"; shapes: Shape[]; acked: number }
    /** Someone else's batch: only the ops that applied. */
    | { t: "ops"; ops: Op[]; from: string }
    /** Your batch is applied, at this point in the order. */
    | { t: "ack"; batch: number }
    | { t: "cursor"; user: User; x: number; y: number }
    | { t: "leave"; userId: string }
    | { t: "pong" };

export const MAX_SHAPES_PER_BOARD = 20_000;
export const MAX_OPS_PER_BATCH = 500;

/** Board ids: what's allowed in ?b=… */
export const BOARD_ID_PATTERN = /^[A-Za-z0-9_-]{4,64}$/;
