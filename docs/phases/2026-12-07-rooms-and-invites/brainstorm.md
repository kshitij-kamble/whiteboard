# Brainstorm — rooms-and-invites

_Entered 2026-12-09._

## Where we start

- `api/ws.ts` checks a socket **once**, when it connects: same origin plus a live
  session (ADR 0005). After that, `join` accepts any `board` that matches
  `BOARD_ID` and loads it. Any signed-in user can read and write any board.
- `client/src/main.ts` `boardId()` makes a new random id whenever `?b=` is
  missing, so opening the site silently creates a board.
- A board in Redis: `wb:shapes:<b>`, `wb:ids:<b>`, `wb:seq:<b>`, `wb:acks:<b>`.
  Every write goes through one atomic Lua script (`APPLY_LUA`), which is the
  single orderer (ADR 0004). The memory store copies it for dev and tests.
- Sign-out already shows the pattern for cutting off live sockets: delete the
  key, publish on `wb:revoke`, and every instance closes matching sockets with
  4401. `CLOSE_NO_ACCESS = 4403` is already reserved for rooms in
  `shared/protocol.ts`.
- The only HTTP routes are `/api/auth/*` and `/api/me`, served by the same
  function through `vercel.json` rewrites.

Ideate already decided: invites are **links** that carry a role, and old
boards go to the **first person who opens them**.

## Prior art

| Product | What a link gives you | Expiry / uses / reset |
|---|---|---|
| **Figma** (help: *Share files and prototypes*) | "view or edit" access to the file. The link *is* the access, under the setting "Who has access". | Expiry is Enterprise only. The page says nothing about use limits or resetting a link. |
| **Slack** (help: *Invite new members*) | "anyone who clicks the link will be able to join". You become a **member**, and you stay one after the link dies. | Active 30 days by default (you can pick another date). Up to 400 people. |
| **Excalidraw** (collab rooms) | The link carries the room id and an encryption key in the `#fragment`. There are no accounts, so whoever holds the link gets in. | Never expires and can't be revoked. You'd have to make a new room. |

Our ideate rules out the Figma and Excalidraw model, where the link itself is
the key: a removed person who still has the link would walk back in. We follow
**Slack's**: a link turns into a membership. Removing the membership is what
the owner controls. The link is only a way in, and it can expire or be reset.

## Axis 1: what is a room?

- **1a. A room is a board (1:1).** The room id is the board id. Room metadata
  sits next to the board's keys. Old `?b=` boards become rooms when someone
  claims them.
- **1b. A room holds several boards** (Miro team → boards, Figma project →
  files). More useful later, but it adds a level that no criterion asks for.

**Choice: 1a.** Every criterion talks about one room with one canvas. Going to
1b later would mean adding a parent above rooms. Rooms and boards wouldn't need
to be renamed.

## Axis 2: where the server checks access

Reads and writes are different problems. **Reads** come from the snapshot at
`join`, then a stream of `ops` pushed to the socket. **Writes** come in as
`ops` batches.

### 2A. Check at join only, and keep the role on the socket
`join` looks up the member's role and refuses with 4403 if there isn't one.
The socket remembers the role and drops `ops` from viewers. Removal publishes
on a new `wb:access` channel, the same way `wb:revoke` works, and every
instance closes that member's sockets.
- **+** One lookup per connection. The same shape as sign-out, which already works.
- **−** **Time-of-check to time-of-use gap.** If an editor is removed while their
  batch is in flight on another instance, the batch can still be applied
  before the kick arrives, because the socket's cached role is stale. It's
  small (milliseconds), but it's a write from someone who no longer has access.

### 2B. 2A, plus the role is checked again inside the apply script
Same as 2A for reads and kicks. In addition, `APPLY_LUA` gets the room's
members hash as one more KEY, and refuses the batch if the sender isn't an
editor or owner. The memory store does the same.
- **+** No gap. Redis runs a script atomically ("all server activities are
  blocked during its entire runtime", Redis docs *Scripting with Lua*). So
  "is this person still an editor" and "apply the batch" are one step, and
  removal (an `HDEL` on the members hash) lands strictly before or after it.
- **+** One more key. Redis requires every key a script touches to be passed
  in `KEYS` ("all names of keys that a script accesses must be explicitly
  provided as input key arguments"), and this one is.
- **−** The access rule now lives in three places: Node at join, Lua, and the
  memory store. It's the same "write it three times, test them against each
  other" cost that ADR 0004 already accepted.

### 2C. Look up the role in Node before every batch
- **−** It costs a Redis round trip per batch and **still** has the 2A gap,
  because the check and the apply are two separate commands. It's the worst
  of both.

### 2D. Contrarian: capability tokens, no lookups
At join, the server hands the socket a signed `{room, uid, role, exp}` token.
Each instance trusts the signature and never looks anything up.
- **+** No Redis reads for access at all.
- **−** You can't take a token back before it expires without a denylist,
  and once you have a denylist you're doing lookups again. ADR 0005 already
  turned down JWTs for this reason. Removal (AC 6) needs to take effect at once.

**Choice: 2B.** Reads are gated at join. Writes are gated inside the step that
orders them. Removal gets pushed to live sockets. The race 2A leaves open is
exactly the kind this project is here to learn to see.

**How it looks on the client:** the snapshot carries `role`. A viewer's tools
are disabled. If a tampered client sends a batch anyway, the server still acks
it with no ops applied, the client rebases, and the stray change disappears.
No new message type is needed. Undo (AC 8) is already a per-client stack
(`client/src/ops.ts`), so a viewer has nothing to undo.

## Axis 3: what an invite link is

### 3A. A random token, stored hashed (like a session)
`newToken()` (256 bits). Redis keeps `wb:invite:<sha256>` → `{room, role,
expires}`. You revoke it by deleting the key.
- **+** Revocable right away. The code is already written (`newToken`,
  `hashToken`). It's the same thinking as ADR 0005: a leaked Redis dump
  doesn't give away working links.

### 3B. An HMAC-signed token `{room, role, exp}`, not stored
- **+** No storage.
- **−** "Reset link" needs a per-room secret that you rotate, so you're
  storing something anyway. Same objection as 2D.

### 3C. Figma-style: the room id is the link, plus a per-room toggle
- **−** Ideate rejected this: removal has to beat a link the person still has.

**Choice: 3A.** Details for prep:
- **One live link per role per room.** "Reset link" swaps in a new token, and
  the old one stops working (Zoom/Slack-style). There's no use limit: it's
  multi-use until it expires or is reset. Expiry default: **7 days** (Slack's
  default is 30, but ours carries edit access to a whole board).
- **The token goes in the `#fragment`: `/#invite=<token>`.** The browser never
  sends the fragment to any server (MDN *URI fragment*), so it stays out of
  Vercel request logs and every `Referer` header. (Even the default
  `strict-origin-when-cross-origin` sends the full URL on same-origin
  requests.)
- **Accepting is a `POST`, never a `GET`.** Slack "must fetch every URL in a
  message" to unfurl it, and RFC 9110 §9.2.1 says safe methods (GET) are
  there so robots can fetch them freely. If a link page accepted the invite
  on `GET`, pasting it into a chat would be enough to trigger it. With 3A the
  page only reads the fragment and `POST /api/invites/accept`s it. The
  session cookie (`SameSite=Lax`) plus the existing same-origin check keep
  other sites from posting on your behalf.
- **Signed-out invitee.** The fragment has to survive the OAuth round trip.
  Prep picks the mechanism: stash it in `sessionStorage` before sign-in, or
  pass it through `returnTo`.

## Axis 4: claiming an old board

On `join` to a board that has no room record:
- **If the board has data** (`wb:seq:<b>` exists), make the joiner the owner
  with a set-if-not-exists (`SET … NX` "only set[s] the key if it does not
  already exist"; Redis docs). If two people open it at once, exactly one of
  them wins. The loser gets 4403, unless the winner has invited them.
- **If it has no data**, there's nothing to keep reachable, so it's refused
  with 4403/"no such room". Only the start page creates rooms now.

The claim plus the first membership write go in one small Lua script, so
there's never an owner without a membership row, or the other way round.
Default name: "Untitled board". Renaming is out of scope.

## Axis 5: where the room routes live

- **5a. REST routes** on the same function (more `vercel.json` rewrites):
  create a room, list my rooms, make or reset an invite link, accept an invite,
  list members, remove a member.
- **5b. Everything over the socket.** The start page would need a socket
  before it has a room, and request/response over a socket means building
  correlation ids for nothing.

**Choice: 5a.** The board socket stays about the board.

## Storage sketch (finished in prep)

```
wb:room:<id>       hash  name, owner, created
wb:members:<id>    hash  uid → "owner" | "editor" | "viewer"   (the apply script reads this)
wb:rooms:<uid>     zset  room id → joined at                   ("My rooms", AC 7)
wb:invite:<sha>    hash  room, role, expires                   (PEXPIRE at expiry)
wb:roominv:<id>    hash  role → current token hash             (so reset can delete the old one)
wb:access          channel  "<room>|<uid>": close that member's sockets with 4403
```

## Chosen direction

**1a + 2B + 3A + 4 + 5a:** a room is a board. Membership lives in Redis. Reads
are checked at join, writes inside the atomic apply script, and removal is
pushed out over pub/sub. Invites are opaque hashed tokens in the URL fragment,
accepted by `POST`. Old boards are claimed with `SET NX`.

The room/membership model and checking access inside the apply step are hard
to reverse: every room key and the apply script depend on them. That makes it
**[ADR 0006](../../adr/0006-rooms-membership-and-access-checks.md)**, accepted 2026-12-09.

## How it maps onto the slices

| Slice | Takes from this brainstorm |
|---|---|
| 1 Private room + My rooms | 1a, storage (`room`, `members`, `rooms`), join check (2B read side), axis 4 claim, routes: create, list |
| 2 Invite an editor | 3A, routes: make/reset link and accept, fragment through sign-in |
| 3 View-only | 2B write side (Lua and memory), `role` in the snapshot, disabled tools |
| 4 Remove a member | `wb:access` pub/sub, 4403 screen, route: remove |
