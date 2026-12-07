# Reconcile — sync-model

_Entered 2026-12-03._

## Intent versus outcome

| Ideate criterion | Outcome |
|---|---|
| 1. Convergence | **Met.** Every `sync.test.ts` case checks all clients and a fresh reload agree, on both setups. |
| 2. Independent edits survive | **Met.** Rows 1, 6, 7 and the manual drag-recolour check. |
| 3. One predictable winner | **Met.** Row 2: the later batch in server order wins everywhere. |
| 4. Delete versus edit | **Met.** Delete wins (row 3); only undo brings a shape back (row 5). |
| 5. Per-person undo | **Met.** Row 4 and the manual check: undo kept the other person's colour. |
| 6. Invisible reconnect | **Met.** Rows 6 and 9; dedup proven by mutation. |
| 7. Local edits instant | **Met.** Pending is shown at once; the doc test checks no flicker. |
| 8. Both server setups | **Met.** Every case runs against memory and two Redis instances locally (watchers diverged 20/20 before). In production (Upstash, #16): two live Vercel instances converged, and state survived an instance shutting down. See implement.md, "Production check". |
| 9. Failures tested | **Met.** Every break-it row is a test. |
| 10. User can explain it | **Open: the user's.** |

## Followed the plan

Model A from brainstorm, part for part. Align's two patches (stale drags,
resurrecting gestures) were both needed. Without them the protocol would have
been right and the tools would still have lost edits.

## Diversions (all recorded in implement.md)

- Acks by session instead of socket: a reconnect race prep didn't see.
  Justified; without it a batch could apply twice.
- A drag's `before` built from the current shape: needed so undo records only
  our own change. Justified.
- Test 9 didn't test anything until mutation testing caught it.

## Lessons

- **"It passed first time" is a reason to check the test, not to celebrate.**
  Mutation testing found a test that couldn't fail. Candidate rule: for sync
  and other concurrency tests, break the code on purpose once and see the
  test fail before trusting it. Not written as a rule yet: offered to the
  user.
- **A protocol fix isn't the whole fix.** The tools held stale copies of
  shapes and would have re-created failure 7 on their own. Anything that
  holds a copy of shared state across time (a drag, an open text editor) is a
  sync participant.

## Punted

- Verify the deployed version with production Redis and two browsers →
  backlog (#16). Done 2026-12-07.
- Character-level merging of concurrent text edits: out of scope by ideate,
  stays out until it hurts.

## Definition-of-done gates (universal)

- [x] Tests exist and pass; typecheck and build clean.
- [x] No console errors (two tabs, including a fresh load).
- [x] Shared board state checked with two clients and after a reload.
- [x] Undo/redo affect only the acting user's changes (row 4, manual check).
- [x] Saved format changed → old boards migrate on first load (tested).
- [x] Reconcile filled in; punted work → backlog.

## Interview story candidates

- Breaking a naive real-time sync on purpose: 3 timings diverged, 8 lost
  edits, and 20/20 runs diverged across two instances. Then choosing a model
  part by part, with each part tied to the failure it fixes.
- Using an atomic Redis Lua script as the single orderer for several
  stateless server instances, and why values never pass through Lua's JSON
  encoder.
- Mutation testing a sync test suite and finding a test that could never fail.
