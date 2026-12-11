# Prep — rooms-and-invites

_Entered 2026-12-09._

Slice by slice. Each slice gets its own section here, filled in when the
previous slice is reconciled. Decisions come from ADR 0006.

---

# Slice 1: private room + "My rooms"

**AC covered:** 1 (create a named room from a start page, land on it as
owner), 5 (an outsider can't open it or read its shapes, even with the URL),
7 (My rooms, owned half, after a reload and on another device).

**Not in this slice:** invites, viewers, removal, and the write-side check in
`APPLY_LUA`. Every member is an owner until slice 2, and only members can
join, so nobody can send ops without being allowed to. The write-side check
arrives with viewers in slice 3, where it's first needed.

## 1. Storage

New file **`api/_lib/rooms.ts`**: a `RoomStore` with a memory twin and a Redis
version, the same pattern as `AuthStore`.

```
wb:room:<id>      hash  name, owner (uid), created (ms)
wb:members:<id>   hash  uid → "owner" | "editor" | "viewer"   (slice 1 writes only "owner")
wb:rooms:<uid>    zset  room id → joined at (ms)               (My rooms, newest first)
```

```ts
export type Role = "owner" | "editor" | "viewer";      // in shared/protocol.ts
export interface RoomStore {
    /** New room with a fresh id; `uid` becomes its owner. */
    create(uid: string, name: string): Promise<RoomSummary>;
    /** My rooms, newest first. */
    list(uid: string): Promise<RoomSummary[]>;
    /**
     * The role `uid` has on room `id`, claiming an old board for them first if it
     * has data and no room yet. Null: no access (or no such room). One atomic step.
     */
    access(id: string, uid: string): Promise<{ role: Role; name: string } | null>;
}
```

- **Room ids:** `randomBytes(16).toString("base64url")`, 22 characters. That
  matches `BOARD_ID` and is unguessable. The id isn't what protects a room
  (membership is), but it costs nothing.
- **Names:** trimmed, 1–80 characters (`ROOM_NAME_MAX = 80`). Empty becomes
  "Untitled board". Stored and returned as plain text, and the client renders
  it with `textContent`.
- **Create** is a `MULTI`: `HSET room`, `HSET members uid owner`,
  `ZADD rooms:uid`. The id is new, so there's nothing to race.
- **Claim (`ACCESS_LUA`)**, one script, so there's never an owner without a
  member row:

  ```
  KEYS: room, members, rooms:<uid>, seq, ids, old      ARGV: uid, room id, now, default name
  if HGET room owner     → return { HGET members uid or '', HGET room name }   ('' = no role)
  if none of seq / ids / old EXISTS → return ''             (no such board: refuse)
  HSET room name owner created ; HSET members uid owner ; ZADD rooms:uid now id
  return { "owner", name }
  ```

  `old` (`wb:board:<b>`) matters: a board saved before ADR 0004 and never
  opened since has only that key. It's still "existing" and must be
  claimable. All six keys are passed in KEYS, as the Redis docs require.
- **Memory twin:** the same rules. To know whether a board "has data" it takes
  `hasBoard(id) => boolean` from the memory board store in `api/ws.ts`, so it
  doesn't keep a second copy of the boards. *(align P1)* `hasBoard` is
  `seq > 0 || shapes.size > 0`, read through a new `has(id)` that never
  creates an entry (`get()` does, so "is in the map" would be true for any id
  anyone has asked about).
- *(align P3)* **List** is one `ZREVRANGE wb:rooms:<uid> 0 -1 WITHSCORES`,
  then **one pipeline** of `HGET wb:room:<id> name` and
  `HGET wb:members:<id> <uid>` per room. No N+1 round trips to Upstash.

## 2. HTTP routes

`handleRooms(rooms, auth, cfg, req, res): Promise<boolean>` in `rooms.ts`.
`api/ws.ts` calls it after `handleHttp`. `vercel.json` gets one rewrite:
`/api/rooms` → `/api/ws?__route=rooms`.

| Route | Body → response | Refusals |
|---|---|---|
| `GET /api/rooms` | → `200 { rooms: RoomSummary[] }` | `401` not signed in |
| `POST /api/rooms` | `{ name: string }` → `201 { room: RoomSummary }` | `401`; `403 {error:"origin"}` without same origin; `400` bad JSON, body > 1 KB, name not a string or > 80 after trim |

```ts
// shared/protocol.ts
export type RoomSummary = { id: string; name: string; role: Role; joined: number };
export type RoomsResponse = { rooms: RoomSummary[] };
export type CreateRoomRequest = { name: string };
export type CreateRoomResponse = { room: RoomSummary };
export const ROOM_NAME_MAX = 80;
```

`POST` checks `sameOrigin` like sign-out does. With the `SameSite=Lax` cookie,
that's what stops another site from creating rooms in your name.

## 3. Sync contract changes

- **`join`:** after the socket is authenticated, `rooms.access(board, me.id)`.
  If that's null, close with **4403 `"no-access"`** *before* adding the client
  to the room set or loading anything. So no snapshot, no `ops` and no
  `cursor` ever reach it. Not found and not invited look the same, so nothing
  reveals whether a room exists.
- The client keeps `role` (not used for anything else until slice 3).
- **Snapshot:** `{ t: "snapshot", shapes, acked, role: Role, room: { name: string } }`.
  The client shows the name in the top bar.
- The `join` flow stays queued per socket, so a batch still can't overtake it.

## 4. Client

- **`boot.ts`:** signed in and `?b=` present → `import("./main.ts")` (as
  today). Signed in and no `?b=` → `import("./start.ts")`. Signed out → the
  sign-in screen, as today (`returnTo` keeps `?b=`).
- **`start.ts` (new):** the start page.
  - "New board" form: a name input (`maxlength=80`, placeholder "Untitled
    board") and a Create button. It does `POST /api/rooms`, then
    `location.assign("/?b=" + id)` (AC 1).
  - "My rooms": `GET /api/rooms`, rendered as links `/?b=<id>` showing name,
    role and "joined <date>". Empty state: "No boards yet. Create one above."
    (AC 7)
  - Error states: the network fails → "Couldn't load your boards." with Retry.
    A 401 → the sign-in screen.
- **`main.ts`:** `boardId()` no longer makes up an id. The **Share** button is
  replaced by **"My rooms"** (a link to `/`). Share comes back as **Invite** in
  slice 2: today copying the link would only lead people to a 4403. The room
  name from the snapshot is shown in `#session`.
- **`signin.ts` `showTurnedAway(4403)`:** same text, plus a "Go to my rooms"
  link to `/`.
- **`index.html`:** the start page uses the existing `.gate` card styles, so
  there's no new design system. The board chrome gets the name label.

## 5. Tests

New `server/rooms.test.ts`, run with `describe.each` over memory and two Redis
instances (skipped without Redis), reusing the `serve` / `signIn` helpers
(moved into `server/helpers.ts` so both test files share them).

| # | Test | AC |
|---|---|---|
| 1 | `POST /api/rooms` creates the room; `GET` lists it for the creator with `role: "owner"`, and not for another user | 1, 7 |
| 2 | The same user on a **second session** (another device) gets the same list | 7 |
| 3 | The owner's `join` gets a snapshot with `role: "owner"` and the room name | 1 |
| 4 | Another user's `join` to that room is closed with **4403**, and receives **no** `snapshot`, `ops` or `cursor`, even while the owner draws | 5 |
| 5 | Joining a board id with no data and no room → 4403 | 5 |
| 6 | **Old board claim:** a board with shapes and no room → the first joiner gets `owner` and it shows in their list; a second user then gets 4403 | ideate decision 1 |
| 7 | **Simultaneous claim:** two users join an old board at once (`Promise.all`) → exactly one owner, the other gets 4403 | ADR 0006 |
| 8 | An old **unmigrated** `wb:board:<b>` (Redis only) can be claimed and its shapes load | existing boards reachable |
| 9 | `POST /api/rooms` refusals: no cookie 401, foreign `Origin` 403, name of 81 chars 400, empty name → "Untitled board" | |

Existing `server/sync.test.ts` boards have no room, so every join there would
now be refused. Its helper creates a room for the test's user first. That
change is mechanical, but it touches every test in the file. *(align P4)* The
helper uses the id `rooms.create()` returns. There's no test-only "create with
this id" in the store's API.

**By hand (definition of done):** two GitHub accounts, locally and then on
the production deploy:
1. A creates a room and lands on it, and it's in A's list after a reload and
   on A's phone.
2. B pastes A's URL and gets the "no access" screen. Nothing of the board
   flashes first.
3. An old `?b=` link opened by A becomes A's, and B is then refused.

## 6. Undo

Nothing changes: no new board operations. Undo stays per client (AC 8 is slice 3).

## Risk for align

**Slice 1 on its own breaks sharing.** Once it's deployed, nobody can bring a
second person into a new room until slice 2 ships, and an old board belongs
to whoever opens it first. Choices: (a) keep slices 1 and 2 on one branch and
deploy them together, (b) ship slice 1 and accept a gap with no sharing, or
(c) a flag. Prep proposes **(a)**: merge slice 1's PR into a
`kshitij/feat/rooms` integration branch, and merge to `main` once slice 2 is
reconciled.

**Settled in align (P6): (a).** Not in this slice (P5): a cap on room
creation. It goes into #25 alongside rate-limiting sign-in.
