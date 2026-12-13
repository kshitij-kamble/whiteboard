# Backlog

Single source of truth for work items. Managed with `/backlog`; hand edits are fine.
Item format, tags and statuses: `.claude/skills/backlog/SKILL.md`.

<!-- Items go below this line, oldest first. -->

## grid-soft-at-fractional-dpr  <!-- id: b-20261202-001 -->
- **tag:** bug
- **status:** done — grid drawn in device pixels via snapGridLine; verified by pixel readback at DPR 1.25, unit tests at 1, 1.25, 1.5, 2
- **created:** 2026-12-02
- **linked-phase:**
- **issue:** #8
- **title:** Keep grid lines sharp at fractional pixel ratios

At a pixel ratio of 1.25, grid lines drawn by `client/src/render.ts` look
slightly soft. They are snapped to whole CSS pixels plus 0.5 and drawn 1 CSS
pixel wide, which is 1.25 device pixels, so each line straddles pixel
boundaries. Snap the position and width to whole device pixels instead. Found
during canvas-camera (#6).

## eraser-tool  <!-- id: b-20261203-001 -->
- **tag:** feature
- **status:** done — eraser tool (E): drag marks touched shapes faded, release deletes them as one undo step; checked with two clients and a reload. The Delete button already existed (disabled with no selection), kept as is
- **created:** 2026-12-03
- **linked-phase:**
- **issue:** #12
- **title:** Erase shapes with an eraser tool

The only ways to remove something drawn are undo, or the Delete key with shapes
selected, which has no button. Add an eraser tool to the toolbar (shortcut E).
Dragging it across the board deletes every whole shape it touches. Add a Delete
button that appears when shapes are selected. Erasing part of a pen stroke is
out of scope.

## verify-sync-on-vercel  <!-- id: b-20261203-002 -->
- **tag:** spike
- **status:** done — Upstash runs the Lua scripts and PUBLISH; two live Vercel instances converged; move+recolour kept both; edits survive the 300 s close (which drops every socket on an instance at once). No pre-change board exists in production, so AC 3 rests on the local migration test
- **created:** 2026-12-03
- **linked-phase:** 2026-12-03-sync-model
- **issue:** #16
- **title:** Check the new sync on Vercel with production Redis

The sync-model arc (ADR 0004) was tested against Redis 8 in Docker with two
local instances. The deployed version uses whatever `REDIS_URL` / `KV_URL`
points to, and the new server runs Lua scripts that call `PUBLISH`. Check
that the provider supports both, and that two browsers on the deployed board
converge, including across a socket reconnect (Vercel closes them at 300 s).

## rooms-and-invites  <!-- id: b-20261207-001 -->
- **tag:** feature
- **status:** in-progress
- **created:** 2026-12-07
- **linked-phase:** 2026-12-07-rooms-and-invites
- **issue:** #19
- **title:** Create rooms and invite collaborators

Today anyone with a board's `?b=` link can edit it, and opening the site
silently creates a new board. Add rooms: a start page where a user creates a
named room and becomes its owner. The owner invites others with edit or
view-only access and can remove them. Only invited people can open the room.
Each user has a "My rooms" list of the rooms they own or were invited to.
This needs a notion of who a user is (accounts or signed invite tokens). That
choice gets an ADR. Boards that already exist must stay reachable.

Slices:
1. Private room + "My rooms" (AC 1, 5, 7)
2. Invite an editor by link (AC 2, 3, 7)
3. View-only role (AC 2, 4, 8)
4. Remove a member (AC 6)

## display-name  <!-- id: b-20261207-002 -->
- **tag:** feature
- **status:** open
- **created:** 2026-12-07
- **linked-phase:**
- **issue:** #23
- **title:** Choose a display name

Since the identity arc, a user's name comes from GitHub and is refreshed on
every sign-in, and the old rename button is gone. Let a user set their own
display name and keep it across sign-ins.

## sign-out-everywhere  <!-- id: b-20261207-003 -->
- **tag:** feature
- **status:** open
- **created:** 2026-12-07
- **linked-phase:**
- **issue:** #24
- **title:** Sign out of every device

Sign-out ends only the current session. Bring back the `wb:usess:<uid>` set
(dropped in the identity arc) and add a button that deletes all of a user's
sessions and closes all their sockets through `wb:revoke`.

## rate-limit-sign-in  <!-- id: b-20261207-004 -->
- **tag:** tech-debt
- **status:** open
- **created:** 2026-12-07
- **linked-phase:**
- **issue:** #25
- **title:** Rate-limit sign-in routes

`/api/auth/start` and `/api/auth/callback/:provider` have no limits, and each
`start` writes a `wb:oauth:<state>` key (10-minute TTL). Limit requests per IP
in Redis.

Also `POST /api/rooms` (rooms slice 1, align A7): one account can create
rooms without limit. Cap rooms per user and rate-limit creation, in the same
limiter.

Also `POST /api/rooms/:id/invites` (rooms slice 2, align A13): each reset
writes a `wb:invite:<sha>` key that lives 7 days. Cap link creation per room
in the same limiter.

## test-redis-leftovers  <!-- id: b-20261213-001 -->
- **tag:** tech-debt
- **status:** open
- **created:** 2026-12-13
- **linked-phase:**
- **issue:** #31
- **title:** Tests leave their keys in local Redis

The Redis-backed tests write users, sessions, rooms and boards to local Redis
(`localhost:6379`, database 0) and never delete them. About 3,200 keys had
built up by 2026-12-13, and every run adds more. That slowed the
plaintext-token test past its 5 s timeout (fixed in #30 by batching its
reads), and it buries local dev data among test junk.

Proposed fix: tests use their own database (`redis://localhost:6379/15`) and
flush it before a run, so dev data in database 0 stays untouched.
