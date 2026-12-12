# 0006. Rooms: membership in Redis, access checked at join and inside the apply script

- Status: accepted
- Date: 2026-12-09
- Supersedes: —
- Superseded-by: —

## Context

Any signed-in user who has a board's `?b=` id can read and write it, and
opening the site without one silently creates a board (`client/src/main.ts`).
Rooms (#19, arc `2026-12-07-rooms-and-invites`) need an owner, members with
edit or view-only access, removal that takes effect on open sessions, and a
"My rooms" list. ADR 0005 gives every socket a user the server has verified,
but checks it only once, at connect. Every write already goes through one
atomic Lua script that orders it (ADR 0004).

Ideate settled two product choices: invites are **links that carry a role**,
and old boards go to the **first person who opens them**.

Alternatives (arc brainstorm):

- **A room holds several boards** (Miro, Figma projects): a level no
  criterion asks for.
- **Check access at join only, with the role kept on the socket:** while a
  removed editor's batch is in flight on another instance, it is still applied
  before the kick arrives (a time-of-check to time-of-use gap).
- **Look up the role in Node before each batch:** a round trip per batch, and
  the check and the apply are still two steps, so the same gap remains.
- **Signed capability tokens per socket:** you can't take one back without a
  denylist, which ADR 0005 already turned down for JWTs.
- **Invites as HMAC-signed tokens:** resetting a link needs a per-room secret
  stored anyway. **The room URL as the key** (Figma "anyone with the link",
  Excalidraw): a removed person who still has the link walks back in.

## Decision

- **A room is a board.** The room id is the board id. Redis gets
  `wb:room:<id>` (name, owner, created), `wb:members:<id>` (uid →
  `owner`|`editor`|`viewer`) and `wb:rooms:<uid>` ("My rooms").
- **Reads are checked at `join`.** No membership means close with 4403
  before any snapshot is sent. The snapshot tells the client its `role`.
- **Writes are checked inside the apply step.** `APPLY_LUA` takes the members
  hash as one more KEY and applies nothing unless the sender is an editor or
  owner. The memory store does the same. A refused batch is acked with no ops,
  so the client rebases it away.
- **Removal is pushed.** Removing a member deletes their membership and
  publishes on `wb:access`. Every instance closes that member's sockets on
  that room with 4403, the same way sign-out works on `wb:revoke`.
- **Invites are opaque tokens** (`newToken`, 256 bits), stored only as a
  SHA-256 hash with room, role and expiry. There's one live link per role per
  room, and resetting it deletes the old one. Default expiry: 7 days. The token
  travels in the URL fragment (`#invite=`), and accepting it is a `POST`
  (never a `GET`), behind the session cookie and the same-origin check.
  Accepting creates a membership that outlives the link.
- **Old boards are claimed atomically.** On `join` to a board that has data but
  no room, one Lua script sets the owner if none exists yet and writes the
  owner's membership. Exactly one person wins a simultaneous open. A board id
  with no data and no room is refused, and rooms are created only from the
  start page.
- **Room management is REST** on the same function (`vercel.json` rewrites).
  The board socket stays about the board.

No library (`learn-before-library`).

## Consequences

- **Easier:** removal and view-only are enforced where edits are ordered, so
  no edit from a removed member can slip in, on any instance. Invite links can
  leak into chats and previews without granting anything until a signed-in
  person POSTs them, and they can be reset.
- **Harder:** the access rule exists in three places (join in Node, Lua,
  memory store), and tests have to keep them agreeing, as with the apply rule
  in ADR 0004. Every apply reads one more key.
- **Accepted risk:** whoever opens an old `?b=` link first owns that board.
  Old links were only shared with trusted people.
- **To reverse:** putting several boards in a room adds a parent key above
  `wb:room`. Moving to "anyone with the link" would add a per-room flag and
  leave memberships alone. Dropping the check in the apply script would bring
  back the race, so don't.
