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

/** A person as others on the board see them. Set by the server from the session (ADR 0005). */
export type User = {
    readonly id: string;
    readonly name: string;
    readonly color: string;
};

export type ProviderId = "github" | "google";

/** You, as `GET /api/me` returns you. */
export type Me = User & { readonly avatar: string | null };

/** `GET /api/me`: 200 with `user`, or 401 with `user: null`. `providers`: what you can sign in with here. */
export type MeResponse = { user: Me | null; providers: ProviderId[] };

// ---------------------------------------------------------------- rooms (ADR 0006)

/** A room is a board: its id is the board id. Owner, editor or viewer is per member. */
export type Role = "owner" | "editor" | "viewer";

/**
 * Who may change the board. Keep in step with `canWrite` in api/_lib/rooms.ts and the
 * role check in APPLY_LUA: the server decides, this only shapes the UI.
 */
export const canWrite = (role: Role | null | undefined): boolean => role === "owner" || role === "editor";

/** A room in "My rooms". `joined`: when you became a member (ms). */
export type RoomSummary = { id: string; name: string; role: Role; joined: number };

/** `GET /api/rooms`: your rooms, newest first. */
export type RoomsResponse = { rooms: RoomSummary[] };
/** `POST /api/rooms`. An empty name becomes "Untitled board". */
export type CreateRoomRequest = { name: string };
export type CreateRoomResponse = { room: RoomSummary };

export const ROOM_NAME_MAX = 80;
export const DEFAULT_ROOM_NAME = "Untitled board";

// Invites (ADR 0006, rooms slice 2). A link is `/#invite=<token>`: the token stays in
// the fragment, which browsers never send to a server, and is accepted by POST only.

/** The role an invite link grants. Nobody is invited as owner. */
export type InviteRole = Exclude<Role, "owner">;
/** A live link, as the owner sees it later: no token, only when it stops working. */
export type InviteSummary = { role: InviteRole; expires: number };
/** `GET /api/rooms/:id/invites` (owner only). */
export type InvitesResponse = { invites: InviteSummary[] };
/** `POST /api/rooms/:id/invites` (owner only): a new link, replacing the old one for that role. */
export type CreateInviteRequest = { role: InviteRole };
/** The only time the token is ever shown: the server keeps just its hash. */
export type CreateInviteResponse = { token: string; role: InviteRole; expires: number };
/** `POST /api/invites/accept`. */
export type AcceptInviteRequest = { token: string };
export type AcceptInviteResponse = { room: RoomSummary };

/** How long an invite link works after it's made. */
export const INVITE_TTL_MS = 7 * 24 * 3600_000;

/** Close codes: the server turned this socket away. The client shows why and doesn't reconnect. */
export const CLOSE_SIGNED_OUT = 4401;
/** Signed in, but not a member of this room, or there is no such room (ADR 0006). */
export const CLOSE_NO_ACCESS = 4403;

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
    /**
     * `session` is new on every page load; batch numbers count up from 1 within it.
     * Who you are comes from your sign-in cookie, never from this message.
     */
    | { t: "join"; board: string; session: string }
    | { t: "ops"; batch: number; ops: Op[] }
    | { t: "cursor"; x: number; y: number } // world coordinates
    | { t: "ping" };

export type ServerMessage =
    /**
     * `acked`: the last batch of this session the board has applied (0 if none).
     * `role` and `room`: what you are here, and what the room is called (ADR 0006).
     */
    | { t: "snapshot"; shapes: Shape[]; acked: number; role: Role; room: { name: string } }
    /** Someone else's batch: only the ops that applied. */
    | { t: "ops"; ops: Op[]; from: string }
    /**
     * Your batch is applied, at this point in the order. `refused`: it wasn't, because
     * you can't change this board (a viewer, or no longer a member). Drop it unapplied.
     */
    | { t: "ack"; batch: number; refused?: true }
    | { t: "cursor"; user: User; x: number; y: number }
    | { t: "leave"; userId: string }
    | { t: "pong" };

export const MAX_SHAPES_PER_BOARD = 20_000;
export const MAX_OPS_PER_BATCH = 500;

/** Board ids: what's allowed in ?b=… */
export const BOARD_ID_PATTERN = /^[A-Za-z0-9_-]{4,64}$/;
