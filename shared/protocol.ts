// Wire format shared by client and server. Types only, so the Vercel function
// never needs to import runtime code from outside api/.
//
// Sync model (deliberately naive, see docs/rules/layers-in-order.md): every
// change is a whole-shape upsert or a delete, and the last write the server
// sees wins, per shape.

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

export type ClientMessage =
    | { t: "join"; board: string; user: User }
    | { t: "put"; shapes: Shape[] }
    | { t: "del"; ids: string[] }
    | { t: "cursor"; x: number; y: number } // world coordinates
    | { t: "ping" };

export type ServerMessage =
    | { t: "snapshot"; shapes: Shape[] }
    | { t: "put"; shapes: Shape[]; from: string }
    | { t: "del"; ids: string[]; from: string }
    | { t: "cursor"; user: User; x: number; y: number }
    | { t: "leave"; userId: string }
    | { t: "pong" };

/** Board ids: what's allowed in ?b=… */
export const BOARD_ID_PATTERN = /^[A-Za-z0-9_-]{4,64}$/;
