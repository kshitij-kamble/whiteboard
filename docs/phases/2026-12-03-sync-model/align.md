# Align — sync-model

_Entered 2026-12-03._

## Every success criterion has a home

| Ideate criterion | Where |
|---|---|
| 1. Convergence | one order (server / Lua) + rebase in `doc.ts`; `sync.test.ts` |
| 2. Independent edits survive | `set` carries only changed properties |
| 3. One predictable winner | per-property LWW in server order |
| 4. Delete versus edit | delete wins: `set` on a missing shape is ignored |
| 5. Per-person undo | guarded undo in `doc.ts` |
| 6. Invisible reconnect | session + batch numbers, `acked` in the snapshot, resend |
| 7. Local edits instant | shown = confirmed + pending + unsent |
| 8. Both server setups | `Store` interface; tests run against memory and Redis |
| 9. Failures tested | `sync.test.ts` reruns every break-it row |
| 10. User can explain it | the user's, at reconcile |

## Boundaries that would bite: prep patches

Reading `tools.ts` against the contract turned up two holes. The protocol
would be right, and the tools would still lose edits on their own:

1. **Drags write back stale properties.** The move gesture previews and
   commits copies of the shapes *as they were when the drag began*, moved.
   If someone recolours a shape mid-drag, every preview turns the colour back:
   failure 7 again, made by our own tool. **Patch:** build each preview from
   the shape's *current* properties with only `x`/`y` replaced, and skip
   shapes that have disappeared. `commit` with a `before` sends only the
   properties that differ between `before` and `after`.
2. **Gestures can resurrect deleted shapes.** A drag or a text edit that ends
   after someone deleted its shape would turn into a `put`, which creates.
   **Patch:** the doc remembers ids it has seen deleted, and `preview` and
   `commit` never `put` one of those. Only undo and redo may bring a shape
   back.

Also checked, no change needed:
- A pen stroke being drawn is a `put` and then `set`s of `points`, `w`, `h`:
  own new id, no conflict possible.
- A cancelled draw previews a `del` of the shape's own id: fine.
- Board limit: pending batches aren't limit-checked locally; a `put` over the
  limit shows until the ack, then disappears. Acceptable at 20,000 shapes.
- `MAX_SHAPES_PER_MESSAGE` is 500 and an erase can delete thousands: flush
  splits into batches of at most 400 ops.

**Green light** with patches 1 and 2 added to prep.
