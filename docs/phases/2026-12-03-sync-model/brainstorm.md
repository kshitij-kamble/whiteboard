# Brainstorm — sync-model

_Entered 2026-12-03._

## 1. What broke (the naive sync, measured)

Harness: `server/break-naive.ts` and `server/break-instances.ts` (in git
history at the commit that entered this phase). Real client `Doc`s, the real
server, real WebSockets, with messages held back to force each timing.

| # | Timing | A sees | B sees | Reload sees | Verdict |
|---|---|---|---|---|---|
| 1 | A moves, B recolours, same moment | recolour only | move only | recolour only | **diverged**, and a move is lost |
| 2 | A and B both move, same moment | B's x | A's x | B's x | **diverged** |
| 3 | A deletes, B moves, same moment | shape back | deleted | shape back | **diverged** (shape "resurrected") |
| 4 | A moves; later B recolours; A undoes | colour reverted | colour reverted | colour reverted | converged, B's recolour **lost** |
| 5 | A deletes; B moves (unaware); A undoes | B's move gone | same | same | converged, B's move **lost** |
| 6 | A offline recolours; B moves; A reconnects | B's move gone | same | same | converged, B's move **lost** |
| 7 | B drags; A recolours mid-drag; B drops | A's colour gone | same | same | converged, A's recolour **lost** |
| 8 | Two instances + Redis; A on #1, B on #2 move at once; C, D only watch | — | — | — | **20 / 20 runs diverged**, even the watchers C and D disagree |

Found by reading, not reproduced:

9. **Edits lost at disconnect.** `net.ts` hands an edit to the socket and
   forgets it. If the connection dies before the server reads it (on Vercel
   every socket is closed at 300 s), the edit is gone, and nothing notices.
10. **Edits applied twice.** Nothing identifies an edit, so a retry could
    apply an old one again after newer ones.

### Why each one happens

- **1, 2, 3, 8: nobody decides the order.** Each client applies its own edit
  first and everyone else's in arrival order, so "last" means something
  different on every screen. With two instances, each instance delivers to
  its own clients first and relays to the other later, so even watchers
  disagree. *Needs: one order, decided in one place, that everyone follows.*
- **1, 4, 6, 7: the whole shape is the unit.** Every message carries every
  property, so a recolour also writes back an old position. *Needs: changes
  that carry only the properties that changed.*
- **3: a stale write recreates a deleted shape.** An "upsert" can't tell
  "create" from "update". *Needs: create and update as different operations,
  and a rule for delete versus update.*
- **4, 5: undo writes back a whole old copy.** *Needs: undo that reverts only
  what you changed, and leaves alone a property someone has changed since.*
- **9, 10: no acknowledgement and no identity for edits.** *Needs: numbered
  edits, kept until the server confirms them, and deduplicated by the server.*

## 2. Prior art (read from source, 2026-12-03)

- **Figma** (blog, "How Figma's multiplayer technology works", 2019). One
  server process per document **decides the order**. The document is
  object → property → value, and each property is **last-writer-wins in
  server order**. Clients apply their own edits at once and **ignore incoming
  server values for properties they have unacknowledged changes on**, to avoid
  flicker. Creation and deletion are explicit: writing a property to an id
  that doesn't exist does not create it. They rejected OT as too complex for
  a design tool, and full CRDTs as overhead they don't need with a central server.
- **tldraw sync** (`TLSyncClient.ts`, tldraw.dev/docs/sync). The server holds
  the authoritative copy, one room instance per document. Unconfirmed local
  changes ("speculative") are undone, the server's changes applied, then the
  pending ones re-applied on top: a **rebase**. Diffs are per property. The
  server answers each push with commit, discard, or a rewritten diff.
- **Excalidraw** (`reconcile.ts`). No ordering server. Each element carries a
  `version` and a random `versionNonce`, and the higher version wins, ties
  broken by the nonce. **Whole element**, so failure 1 would still happen
  there. Convergent, but it loses independent edits.

## 3. Candidates

| | A. Server order + per-property LWW + rebase (Figma, tldraw) | B. Per-property LWW CRDT (timestamps, no ordering server) | C. Whole-shape versions (Excalidraw) | D. Operational transform |
|---|---|---|---|---|
| Fixes divergence (1, 2, 3, 8) | yes: one order | yes: timestamps + tie-break | yes | yes |
| Keeps independent edits (1, 6, 7) | yes | yes | **no** | yes |
| Delete vs edit | explicit rule | needs tombstones forever | tombstones | explicit |
| Lost and duplicate edits (9, 10) | acks + per-session dedup | idempotent by design | idempotent | acks |
| Fits our setup | we already have a server; Redis can be the single orderer across instances | doesn't need the server to order, which we don't need | — | — |
| What it teaches | ordering, optimistic UI, ack, rebase, idempotence | clocks (Lamport/hybrid), tombstones, merge functions | versions | transform functions |
| Cost | rebase logic on the client; atomic apply in Redis | clock skew handling, growing metadata | small | large, and built for text, not objects |

**The contrarian option: B.** A CRDT would make the server a dumb relay, and
work peer-to-peer and offline for days. But we *have* a server, all our
failures are about ordering and granularity, and none needs peer-to-peer. The
cost is clocks and permanent tombstones, for a capability that's out of scope
(ideate). It stays the natural next step if offline-first ever becomes a goal.

## 4. Chosen: A

**The server decides the order. Each property of a shape is last-writer-wins
in that order. Clients rebase their unconfirmed edits on top.** Recorded as
ADR 0004.

The parts, and the failure each one exists for:

1. **Operations, not copies:** `put` (create a shape, or bring back one you
   deleted), `set` (change some properties), `del` (delete). → 1, 3, 4, 6, 7
2. **One order:** every batch of operations is applied by one serialised step:
   the server process, or an atomic Redis script when there are several
   instances. Every client, including the sender, sees results in that order.
   → 1, 2, 3, 8
3. **Delete wins.** `set` on a shape that doesn't exist does nothing. Only
   `put` creates. So delete-then-move and move-then-delete both end deleted.
   No tombstones needed. → 3
4. **Confirmed + pending on the client:** the client keeps the server's state
   ("confirmed") and its own unacknowledged batches ("pending"). What it shows
   is confirmed with pending re-applied on top. Because pending is applied last,
   a local edit is never flickered over by an older server value. → 1, 2, 7
5. **Numbered batches, acked and deduplicated:** each page load has a
   session id; batches are numbered; the server acks each one and remembers
   the last batch it applied per session. On reconnect the snapshot says which
   batches already landed, and the client resends only the rest. → 9, 10
6. **Undo by property, guarded:** undo sets back only the properties that
   step changed, and only where the current value is still the one that step
   set. Undoing a create deletes the shape; undoing a delete `put`s it back.
   → 4, 5

### Decisions inside A

- **Granularity: shape properties** (`x`, `y`, `w`, `h`, `points`, `text`,
  `stroke`, …). `points` and `text` are single values: two people editing one
  pen stroke's points or one text box's text get last-writer-wins (ideate, out
  of scope).
- **Ordering across instances: an atomic Redis Lua script** applies the batch,
  bumps a per-board sequence number and `PUBLISH`es the result, all in one
  step. Every instance, the sender's included, delivers only what comes back
  from the subscription, so all sockets see one order. Redis docs: scripts run
  atomically and `PUBLISH` is allowed inside them as a write command; every
  key must be passed in `KEYS`.
- **No re-encoding in Lua.** Redis's `cjson` encodes an empty table as `{}`,
  and doesn't print numbers with full precision, so a value that passed through
  it could differ from what clients hold, which is divergence again. So the
  board is stored **one hash field per shape property**, holding JSON written
  by Node, and Lua only moves strings. That changes the saved format (`wb:board:`
  → `wb:shapes:`), with a migration on first load.
- **Join race (Redis):** the snapshot is read by a script that returns the
  sequence number too. Events that arrive before the snapshot are buffered,
  and only those with a higher number are delivered after it.
- **Presence (cursors, leave) stays as it is:** never stored, and order
  doesn't matter.

## 5. Rejected details

- **Echo the server's merged shape back to everyone.** Simpler clients, but
  every move of a 2,000-point stroke would resend the points.
- **Client timestamps to pick "last".** Clock skew decides who wins, and we
  already have a single orderer.
- **Clear undo history on reconnect** (what `load` did). On Vercel that's every
  five minutes. Guarded undo makes history safe to keep.
