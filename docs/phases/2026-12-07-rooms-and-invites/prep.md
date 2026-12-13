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

---

# Slice 2: invite an editor

_Prepped 2026-12-12. Slice 1 isn't reconciled yet: its preview-deploy check
(implement D4) is still open. Under P6 nothing reaches `main` until slice 2 is
reconciled, so that check moves to the integration branch's preview, which
covers both slices in one deploy._

**AC covered:** 2 (edit half: the owner invites someone with edit access),
3 (the invited editor opens the room and draws, and both sides see each
other's changes within about 1 s), 7 (My rooms, invited half).

**Not in this slice:** view-only links. A viewer link is **refused (400)**
until slice 3. Without the write-side check in `APPLY_LUA`, a "viewer" could
still draw. Also not here: removal (slice 4), and a members list.

Branch `kshitij/feat/rooms-invite`, off `kshitij/feat/rooms`, and its PR
merges back into it (P6).

## 1. Storage

In `api/_lib/rooms.ts`, next to the room keys:

```
wb:invite:<sha>    hash  room, role, expires (ms)     PEXPIREAT expires
wb:roominv:<id>    hash  role → sha of the one live link for that role
```

- **Token:** `newToken()` (256 bits, base64url) from `auth.ts`. Only
  `hashToken(token)` (SHA-256 hex) is stored. That's ADR 0006: a leaked Redis
  dump gives away no working links.
- **Expiry:** `INVITE_TTL_MS = 7 days`. `expires` is stored in the hash *and*
  set as the key's `PEXPIREAT`. Accept checks `expires > now` itself, so tests
  can use an injected clock on both stores, and Redis drops the key on its own.
- **Show once.** The plaintext token exists only in the response that made
  it. The owner can't see a live link again, only that one exists and when it
  expires. A lost link means **Reset**, which cuts off only people who haven't
  accepted yet, because a membership outlives its link. This follows from
  "stored only as a hash", the same way GitHub shows a new token once.
- **Reset without deleting the old key.** Making a link is
  `HSET wb:roominv:<id> role <sha>` plus writing `wb:invite:<sha>`. The old
  `wb:invite:<old>` is left to expire. Accept requires
  `HGET wb:roominv:<room> role == sha`, so a replaced link is dead at once.
  That keeps every key a script touches known *before* the script runs (Redis
  requires keys in `KEYS`, and deleting the old key would mean a key name read
  from inside the script).

```ts
// RoomStore, added
/** A new link for `role` on room `id`, replacing the old one. Null if `uid` isn't the owner. */
createInvite(id: string, uid: string, role: InviteRole): Promise<{ token: string; expires: number } | null>;
/** The live links on room `id`, without tokens. Null if `uid` isn't the owner. */
invites(id: string, uid: string): Promise<InviteSummary[] | null>;
/** Make `uid` a member through `token`. Null: unknown, expired or replaced. */
acceptInvite(token: string, uid: string): Promise<RoomSummary | null>;
```

- **Accept takes two steps, and the second one checks again.**
  1. `HGETALL wb:invite:<sha>` gives the room id, so every key is now known.
  2. `ACCEPT_LUA`, with KEYS `invite, roominv, room, members, rooms:<uid>`
     and ARGV `sha, uid, now`. It checks again that the invite exists, has
     `expires > now`, that `roominv[role] == sha`, and that the room exists.
     Then it writes the membership **without ever lowering a role**
     (owner > editor > viewer) and does `ZADD NX` on My rooms. It returns
     `{ role, name, joined }`.
  A reset that lands between steps 1 and 2 is caught by the check in step 2.
- *(align P7)* **`invites()`** reads `wb:roominv:<id>`, then **one
  pipeline** of `HGET wb:invite:<sha> expires`. It drops any link whose key is
  gone or whose `expires ≤ now`.
- *(align P8)* **`createInvite`** does `HGET wb:room:<id> owner`, compares it
  to `uid`, then one `MULTI` (`HSET` the invite, `PEXPIREAT`, `HSET` the
  pointer). Two steps are safe **only because a room's owner never changes**
  (no transfer, and the claim happens once). Say so in a comment by the code.
- **`addMember`** (slice 1, D1) gets the same "never lower" rule, so the test
  back door and accept agree.
- **Memory twin:** the same rules over maps, with no `await` between the
  check and the write.

## 2. HTTP routes

`vercel.json` gets two rewrites:
`/api/rooms/:id/invites` → `/api/ws?__route=rooms/:id/invites`, and
`/api/invites/accept` → `/api/ws?__route=invites/accept`. `handleRooms` matches
`^/api/rooms/([A-Za-z0-9_-]{22})/invites$` (`BOARD_ID`) and `/api/invites/accept`.

| Route | Body → response | Refusals |
|---|---|---|
| `GET /api/rooms/:id/invites` | → `200 { invites: InviteSummary[] }` | `401`; `403 not-owner` (also for a room that doesn't exist, so it reveals nothing) |
| `POST /api/rooms/:id/invites` | `{ role: "editor" }` → `201 { token, role, expires }` | `401`; `403 origin`; `403 not-owner`; `400` bad JSON or role (`"viewer"` included, until slice 3); `413` over 1 KB |
| `POST /api/invites/accept` | `{ token }` → `200 { room: RoomSummary }` | `401`; `403 origin`; `400` bad JSON or no token; `404 invalid-invite` (unknown, expired or replaced: one answer for all three); `413` |
| `GET /api/invites/accept` | → `405` | Accepting is **never** a GET (brainstorm 3A: link unfurlers fetch URLs) |

```ts
// shared/protocol.ts
export type InviteRole = Exclude<Role, "owner">;
export type InviteSummary = { role: InviteRole; expires: number };
export type CreateInviteRequest = { role: InviteRole };
export type CreateInviteResponse = { token: string; role: InviteRole; expires: number };
export type AcceptInviteRequest = { token: string };
export type AcceptInviteResponse = { room: RoomSummary };
```

The client builds the link as `${location.origin}/#invite=${token}`. The
server never sees a URL that contains the token.

## 3. Sync contract

**No change.** An accepted editor is a member, so `join` lets them in with
`role: "editor"`, and the existing sync carries their ops both ways (AC 3).
There's no message for "someone joined the room": an open My rooms page shows
the new room after a reload.

## 4. Client

- **`boot.ts`, before anything else:** if `location.hash` matches
  `#invite=<token>`, put `{ token, at: Date.now() }` in
  `sessionStorage["wb:invite"]` and remove
  the fragment with `history.replaceState(null, "", pathname + search)`. Then:
  - **signed out:** the sign-in screen, with the line "Sign in to join the
    board you were invited to." The token waits in `sessionStorage` through
    the OAuth round trip.
  - **signed in and a token is waiting:** `import("./invite.ts")`.
    *(align P10)* A stored token older than **1 hour** is deleted and
    ignored, so a sign-in hours later in the same tab doesn't silently join
    a room.
  - otherwise, as in slice 1.
- **Why `sessionStorage` and not `returnTo`:** `returnTo` goes to
  `/api/auth/start` as a **query parameter**. The token would then sit in
  Vercel's request logs and in the stored OAuth state, which defeats the
  fragment. MDN (*Window.sessionStorage*): a page session "lasts as long as
  the tab or the browser is open" and "is accessible only in that particular
  tab". The sign-in round trip happens in the same tab. MDN doesn't
  explicitly cover the trip to another origin and back, so **check by hand 1**
  confirms it.
- **`invite.ts` (new):** `POST /api/invites/accept`. Remove the stored token
  **before** the request, so a failure can't loop.
  - `200`: `location.replace("/?b=" + room.id)`.
  - `404`: "This invite link has expired or was reset. Ask the owner for a new
    one." and a "Go to my rooms" link.
  - `401`: the sign-in screen. Network error: "Couldn't accept the invite."
    and Retry, which keeps the token in memory.
- **`main.ts`, owner only (`role === "owner"` from the snapshot):** an
  **Invite** button in `#session` opens a small `.gate`-styled panel:
  - No live link: "Anyone who signs in with this link can edit. It works for
    7 days." and a **Create link** button.
  - A link was just made: a read-only field with the link, **Copy**
    (`navigator.clipboard.writeText`), and "Copy it now. For security, it
    won't be shown again."
  - A live link exists (from `GET`): "A link is active until <date>." and
    **Reset link**, which asks "Anyone who hasn't joined yet with the old link
    won't be able to." first.
- **`start.ts`:** no change. Invited rooms already list as "Can edit".

## 5. Tests

New `server/invites.test.ts` with `describe.each` over memory and Redis, using
`server/helpers.ts`, plus a small `postJson(url, path, cookie, body, origin?)`
helper there. `createSyncServer` takes no clock today. It gets an optional
`now?: () => number` that it passes to both room stores (they already accept
one), so test 6 can move time forward on memory and Redis alike. *(align P9)* The
test clock is `() => Date.now() + skew`, never a fixed epoch. Redis checks
`PEXPIREAT` against its own clock, so an epoch clock would expire every
invite key the moment it's written.

| # | Test | AC |
|---|---|---|
| 1 | The owner makes an editor link: `201`, a 43-character token, `expires` = now + 7 d. `GET` lists `{ role, expires }` and **no** token | 2 |
| 2 | Making or listing links: an editor member gets `403`, an outsider `403`, a room that doesn't exist `403` | 2 |
| 3 | B accepts: `200` with `role: "editor"`. B's `GET /api/rooms` lists it. B's `join` gets a snapshot with `role: "editor"` | 2, 7 |
| 4 | **Two clients:** after accepting, B draws and A gets the op, then A draws and B gets it (real sockets, `createDoc`) | 3 |
| 5 | **Reset:** a new link makes the old token `404`, and the new one works. B, who accepted before, is still a member | 2 |
| 6 | **Expiry:** with the clock moved past `expires`, accept → `404` | 2 |
| 7 | The link works more than once: B and C both accept the same token | 2 |
| 8 | Roles never go down: the owner accepting their own link stays `owner`, and accepting twice changes nothing (`joined` is kept) | |
| 9 | Refusals: no cookie `401`, foreign `Origin` `403`, `{role:"viewer"}` `400`, `GET /api/invites/accept` `405`, garbage token `404` | |
| 10 | **Redis only:** after creating a link, no key or value in Redis contains the plaintext token (`SCAN` plus `HGETALL`/`GET`) | ADR 0006 |
| 11 | **Redis only, across instances:** a link made through instance 1 is accepted through instance 2 | |

**By hand (definition of done),** with two GitHub accounts and a fresh
browser profile for B:
1. A makes a link. B, **signed out**, opens it, signs in with GitHub, and
   lands on A's board without clicking anything else. This is the
   `sessionStorage` round trip.
2. A and B draw at the same time. Each sees the other within about 1 s, and
   again after a reload (AC 3).
3. The room shows as "Can edit" in B's My rooms, after a reload and in a
   second browser signed in as B (AC 7).
4. A resets the link. The old link in a third profile shows "expired or was
   reset", and B still gets in.
5. Pasting the link into a chat app that unfurls links grants nothing (A's
   member list in Redis is unchanged).

Then all five again on the integration branch's **preview deploy**, together
with slice 1's open D4 check. *(Changed 2026-12-13: on **production** after
the merge to `main`. Previews can't sign in, per identity align A5.)*

## 6. Undo

Nothing changes. An editor's undo stack is their own (`client/src/ops.ts`).
Owner and editor undoing at the same time is the existing per-property LWW
case from ADR 0004.

## Risks for align

- **R1. The `sessionStorage` round trip** is inferred from MDN, not stated
  there. If check 1 fails, the fallback is `localStorage` with a stored
  expiry of 10 minutes. It's still never in a URL that reaches the server.
- **R2. Show once** means a reset whenever the owner loses the link. That's
  acceptable at this scale, and it's what ADR 0006 implies. Keeping the
  plaintext token so it could be shown again would need a new ADR.
- **R3. Who may invite:** the owner only. Editors inviting others isn't in
  any AC.

**Settled in align (2026-12-12):** P7–P11 applied (P11 extended #25).

# Slice 3: view-only

_Prepped 2026-12-14. Slice 2's production checks 1–5 are still open (D4
passed on production on 2026-12-13). Slice 3 doesn't depend on them: it
changes the apply step and the toolbar, not the invite round trip._

**AC covered:** 2 (view-only half: the owner invites someone with view-only
access), 4 (a viewer sees every change live, the tools are disabled, and the
server rejects their ops), 8 (a viewer has nothing to undo).
**Definition of done:** "a view-only member's ops are refused, on both the
memory and Redis stores" and the viewer half of "two-browser check with an
owner plus an editor plus a viewer".

**Not in this slice:** removal (slice 4), changing a member's role, and a
members list.

Branch `kshitij/feat/rooms-viewers`, off `main`. **No integration branch**
this time. Until now a viewer link was refused with a `400`, so production
never had viewers without the write check. This slice adds the check and the
link together, in one PR.

## 1. The write check (ADR 0006: "writes are checked inside the apply step")

The rule, the same in both stores: **a batch is applied only if the sender
is `owner` or `editor` in `wb:members:<board>` at the moment it's applied.**
Anything else is refused: a viewer, someone who isn't a member, or (later,
slice 4) someone who was removed while their batch was on its way.

- **Redis.** `APPLY_LUA` gets `wb:members:<board>` as `KEYS[5]` and the
  sender's uid as one more `ARGV`. `numberOfKeys` goes from 4 to 5. The
  order inside the script:
  1. **Duplicate check, unchanged.** `batch <= acked` → acked again with no
     ops. This stays first: a batch applied earlier stays applied.
  2. **Role check.** `HGET members uid` not `owner` or `editor` →
     `PUBLISH` the event with `"refused":true` and no ops, `return -1`.
     **The batch isn't written to `wb:acks`** and **`wb:seq` doesn't move.**
     The refusal is **published, not sent straight to the socket**, so it
     stays in order with the sender's earlier acks (align A16, P12). Say so in
     a comment on this branch and on the memory twin.
  3. Apply as today.
- **Memory.** `memoryStore` takes one more argument,
  `canWrite(board, uid): boolean`, which reads the memory room store's
  members map **synchronously**. The memory room store is built after
  `memoryStore` (it needs `m.has`), so it's kept in its own variable
  (`memRooms`) and the argument is a closure that reads it when called
  (align P13). The rule is one helper in `shared/protocol.ts`,
  `canWrite(role) = role === "owner" || role === "editor"`, used by the
  memory store and by `canEdit` on the client. Lua keeps its own copy. `apply` calls it with no `await` between the
  check and the write, like the rest of `apply`. The memory room store gets a
  `roleOf(board, uid): Role | null` that isn't on the `RoomStore` interface.
  The Redis side doesn't need one.
- **Node doesn't check `client.role` before applying.** That would be a
  fourth copy of the rule, and a stale one (the role is read at join). The
  store is the only place that decides (ADR 0006: "the access rule exists in
  three places", and it stays three).

### Why a refused batch is neither acked nor recorded

ADR 0006 says "a refused batch is acked with no ops, so the client rebases it
away". **That isn't what the client does today.** `doc.ack()` applies the
in-flight batch's own ops to `confirmed`, because the server applies ops by
the same deterministic rules (`applyOp`). A plain empty ack would make the
viewer's edit stick on their screen until a reload. So:

- **A new ack flag.** `ServerMessage` gets
  `{ t: "ack"; batch: number; refused?: true }`. `Applied` gets
  `refused?: boolean`. `deliverApplied` passes it on to the sender, and sends
  nothing to anyone else (as with any empty batch).
- **`doc.ack(batch, refused)`** drops the in-flight batch **without**
  applying its ops, and rebuilds those ids from `confirmed`. That's the
  rebase the ADR meant. **Undo history is left alone.** The undo steps still
  point at shapes that never became real, so `doc` also clears both stacks
  when a batch is refused. A viewer has no steps anyway (AC 8), so this only
  matters if the UI gate fails.
- **Not recording the refusal in `wb:acks`.** If a refused batch were
  recorded, a resend after a reconnect would hit the duplicate check and get
  a *plain* ack, and the client would apply the edit after all. Not recording
  it means a resend is checked again and refused again.

The ADR's wording stays: it describes the intent. Implement notes the extra
flag.

## 2. HTTP routes

- `POST /api/rooms/:id/invites` accepts `{ role: "viewer" }`. The `400` for
  `"viewer"` goes, along with its comment. `"owner"` and anything else stay
  `400`.
- The routes don't change otherwise. `wb:roominv:<id>` already holds one
  pointer per role, so an editor link and a viewer link live side by side,
  and resetting one leaves the other alone.
- `ACCEPT_LUA` and the memory twin already never lower a role. An editor
  who opens a viewer link stays an editor. A viewer who opens an editor link
  becomes an editor (by design: the owner sent it).

## 3. Sync contract

| Message | Change |
|---|---|
| `snapshot` | none: it already carries `role` |
| `ack` | `refused?: true` (§1) |
| `ops`, `cursor` | none. A viewer **does** send cursors: the others see where they're looking |

A viewer's open socket isn't told if they're upgraded to editor. They get the
new role at the next snapshot (a reload or a reconnect). Writes are allowed
from the moment of the upgrade, because the check reads Redis.

## 4. Client

**One flag, `canEdit = canWrite(role)`**, set on every
`snapshot` in `main.ts`. Until the first snapshot it's `false`.

- **Toolbar:** with `canEdit` false, the drawing tools, colours, widths, fill,
  undo, redo and delete are hidden, and a **"View only"** label shows in
  `#session`, next to the room name. Panning and zoom stay (they're
  `input.ts`, not tools). **With `canEdit` false, a left-drag on the canvas
  pans** and the cursor is the grab hand (align P15).
- **`tools.ts`:** `ToolDeps` gets `canEdit(): boolean`. `onPointerDown` and
  `onDoubleClick` return straight away when it's false, before any `preview`
  or `commit`. The pointer still moves, so cursors are still sent.
- **Keyboard:** with `canEdit` false, every shortcut except Escape is
  ignored: tool keys, undo, redo, Ctrl+A and Delete.
- **Invite panel (`invite-panel.ts`):** two sections, one per role, each with
  the slice 2 states (none, just made, active until …):
  - "Can edit: anyone who signs in with this link can draw."
  - "Can view: anyone who signs in with this link can watch, but not change
    anything."
  `GET` already returns both roles.
- **`start.ts`:** no change. "Can view" is already in `ROLE_LABEL`.

## 5. Tests

In `server/invites.test.ts` (or a new `server/viewers.test.ts` if that file
gets long), `describe.each` over memory and Redis:

| # | Test | AC / DoD |
|---|---|---|
| 1 | The owner makes a viewer link: `201`. `GET` lists both roles when both exist. Resetting the viewer link leaves the editor link working | 2 |
| 2 | C accepts the viewer link: `role: "viewer"` in My rooms and in the snapshot | 2, 7 |
| 3 | **Two clients:** A draws, C receives the op | 4 |
| 4 | **C's batch is refused:** C sends a `put`. C gets `{ t: "ack", batch, refused: true }`. A gets nothing. A fresh join shows the board without C's shape | 4, DoD |
| 5 | **A refused batch stays refused on resend:** C sends the same batch again (a reconnect) and is refused again, never plainly acked | 4 |
| 6 | **A refusal doesn't move the order:** `seq` is the same before and after a refused batch, and A's next batch applies normally | |
| 7 | **No lowering:** B (editor) accepts the viewer link and stays an editor. C (viewer) accepts the editor link and becomes an editor, and C's next batch is applied | 2 |
| 8 | **Not a member at all (Redis only):** `HDEL wb:members:<board> <uid>` (stand-in for slice 4), then that socket's batch is refused. Slice 4 runs it on both stores through `removeMember` (align P14) | ADR 0006 |
| 9 | **Redis only, across instances:** C's batch sent to instance 2 is refused, while A's on instance 1 is applied | |

Client (`client/src/doc.test.ts`):

| # | Test |
|---|---|
| 10 | `ack(batch, true)` drops the in-flight batch without applying it: the shape is gone from `ordered()`, and confirmed shapes are untouched |
| 11 | A refused ack clears undo and redo |

**By hand (definition of done),** on localhost with three browser profiles
(A owner, B editor, C viewer), and again on production after the merge:
1. A makes a viewer link. C opens it signed out, signs in, and lands on the
   board with "View only" and no drawing tools.
2. A and B draw. C sees both within about 1 s. A and B see C's cursor.
3. C tries everything: clicking and dragging on the canvas, every shortcut
   (P, R, Ctrl+Z, Ctrl+A then Delete). Nothing changes on any screen.
4. **The server refusal, by hand:** in C's console,
   `wb.doc.commit([shape], [])` with a made-up shape. It flashes on C's screen
   and disappears. A and B never see it, and it isn't there after a reload.
5. C reloads: still view only. C's My rooms shows "Can view".
6. C left-drags on the canvas: the board pans, nothing is drawn or selected.

## 6. Undo

AC 8: the UI gate means a viewer never calls `commit`, so there's nothing to
undo. If something gets through anyway, the refused ack clears the history
(§1).

## Risks for align

- **R4. The ADR's "acked with no ops" isn't enough** with today's client
  (§1). The fix adds a flag to `ack`, not a new message. Worth checking
  against ADR 0004's batch and ack rules.
- **R5. Refused batches aren't recorded.** A viewer can make the server run
  the script again and again by sending batches. Each costs one `HGET`, and
  the existing ops-per-message limit still applies. Rate limits are #25.
- **R6. Upgrade on a live socket** (§3): C's toolbar stays view only until a
  reload. Acceptable: upgrades only happen through a new link, which already
  means opening a page.

**Settled in align (2026-12-14):** P12–P15 applied.
