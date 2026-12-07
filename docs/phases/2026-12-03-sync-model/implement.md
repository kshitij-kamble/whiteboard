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

## Production check (2026-12-07, #16)

Deployed `main` at `interactive-whiteboard-beta.vercel.app`, Redis from Upstash
(Vercel Marketplace). Upstash's docs confirm `EVAL`/`EVALSHA` and `SUBSCRIBE`
over TCP with ioredis, but say nothing about `PUBLISH` inside a script or
multi-key scripts, so those were checked by running them. Probes were throwaway
Node scripts speaking the wire protocol, each on a fresh board.

| Check | Result |
|---|---|
| Lua + `PUBLISH` in a script | Works: the server sends acks only after hearing its own batch back on the subscription, and every batch was acked. |
| 6 sockets, 30 rounds of conflicting sets, puts and deletes | All 6 equal a fresh snapshot (~160 shapes), 6 runs out of 6. A put reaches all sockets in ~225 ms. |
| Batch sent just before the socket drops | Acked once by the reconnect snapshot (`acked` = that batch), then edits flow again. |
| Move and recolour the same shape at once (AC 1) | 25 rounds × 4 clients incl. a fresh join: moved **and** red every time. |
| State in Redis, not instance memory | Boards written by an instance read back with the same shape counts (161, 159) after that instance was shut down. |
| Two live instances at once | Two waves of sockets opened 150 s apart closed at 315 s and 466 s, so they were on different instances. Both waves saw both waves' shapes and agreed after 120 conflicting sets. |
| 300 s limit (AC 2) | Vercel closes **every socket on an instance at once** (code 1006, ~300 s after the instance started, not per socket). Reconnect, edit, converge: pass. |
| Two Chrome tabs | Draw in A shows in B with A's cursor; move in B, reload A: moved. No console errors. |
| Old-format board (AC 3) | **Not checkable:** no board from before the change exists in production. Covered only by the local migration test. |

The first two-wave run reported a divergence. It was the probe's bug: it
never applied its own batches on ack, so each client lacked its own last
write. Fixed the probe, re-ran, passed. A probe is code too; a failure in
one is a reason to check the probe before the server.

## Not verified

- **Old-format boards in production.** None exist there; see above.
- **Merging with the eraser PR (#14).** Both change `tools.ts`, in different
  places; expect a small merge.
