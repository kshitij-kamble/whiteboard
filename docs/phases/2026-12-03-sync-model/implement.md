# Implement — sync-model

_Entered 2026-12-03._

## Built

| File | What |
|---|---|
| `shared/protocol.ts` | `Op` (`put` / `set` / `del`), `ops` + `ack` messages, `session` on join, `acked` on snapshot |
| `client/src/ops.ts` (new) | the apply rule, `diffOp`, `mergeOp`, `changedProps` |
| `client/src/doc.ts` | rewritten: confirmed / inflight / unsent, rebase, ack, resend, guarded undo, `gone` |
| `client/src/net.ts` | no offline queue; `session` in join |
| `client/src/main.ts` | session id; snapshot / ops / ack wiring; 40 ms flush through the doc |
| `client/src/tools.ts` | drags built from the current shape (align patch 1) |
| `api/ws.ts` | `createSyncServer`; memory store; Redis store with `APPLY`, `LOAD`, `MIGRATE` Lua scripts; per-client buffering until the snapshot |
| `server/sync.test.ts` (new) | break-it rows 1–9 over real sockets, × {one memory server, two instances on Redis}; old-format migration; number precision |

Tests: 80 pass (`npm run test:run`), typecheck and build clean.

## Diversions from prep

1. **Acks go by session, not socket.** Found while writing the join path:
   a batch sent just before a reconnect can be applied *after* the new socket
   has loaded its snapshot. If its ack went to the dead socket, the new socket
   would get it as someone else's `ops`, then resend the batch, and the dedup
   ack would make the client apply it twice, over newer edits. Routing by
   session makes it an ack on the new socket. Prep said "the sender gets an
   `ack`", which was right in spirit and wrong in detail.
2. **A drag's `before` is also built from the current shape** (original
   `x`/`y`), not the copy from the drag's start. Otherwise a mid-drag recolour
   by someone else shows up as a difference between `before` and `after`, so
   the undo step records it as ours, and an undo would revert their colour.
   Prep's align patch only covered `after`.
3. **Presence stays on the old relay channel** (`wb:relay`, deliver locally
   then publish). Order doesn't matter for cursors, so it doesn't need the
   ordered channel.

## Checking the tests bite

Deliberately broken builds against `server/sync.test.ts`:

| Mutation | Result |
|---|---|
| Whole-shape writes (`diffOp` always `put`) | 8 fail (rows 1, 3, 5, 6 × both setups) |
| Client resends batches the snapshot says landed | 0 fail: the server's dedup covers it |
| …and the server's dedup removed too | row 9 fails on both setups |

The second line first showed that **row 9 wasn't testing what its name
said**: the ack arrived during the wait, so nothing was ever resent. The
harness now discards undelivered messages when it drops a connection, and
the test holds the ack. Both dedup layers are kept: the client's saves a
round trip, the server's is the guarantee.

## Manual check (two tabs, server on Redis)

Chrome, two tabs on one board, `REDIS_URL=redis://localhost:6379`:
- Tab A draws a rectangle; tab B sees it.
- A starts dragging it; B selects it and recolours it red mid-drag; A drops
  100 px right. Both tabs: moved **and** red. (The naive sync lost the red.)
- A presses Ctrl+Z: both tabs and a reload of B show it back at the start,
  still red.
- No console errors in either tab, including over a fresh page load.

## Not verified

- **Production Redis on Vercel.** Tested against Redis 8 in Docker only. The
  scripts use `EVAL` and `PUBLISH` inside a script. Whatever `REDIS_URL` points
  to in production must support both, and the first deploy must be checked
  with two browsers before trusting it.
- **Merging with the eraser PR (#14).** Both change `tools.ts`, in different
  places; expect a small merge.
