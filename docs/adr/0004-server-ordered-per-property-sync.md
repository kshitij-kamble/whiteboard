# 0004. Sync by server-ordered, per-property last-writer-wins

- Status: accepted
- Date: 2026-12-03
- Supersedes: —
- Superseded-by: —

## Context

The first sync was deliberately naive: every client broadcast whole shapes and
everyone kept the last copy they received (`layers-in-order`). Breaking it on
purpose (arc `2026-12-03-sync-model`, brainstorm §1) showed:

- **Divergence.** Concurrent edits left clients disagreeing until a reload
  (3 timings), and two server instances sharing Redis diverged in 20 of 20
  runs, even for clients that only watched.
- **Lost edits.** Whole-shape writes, whole-copy undo and offline replay wrote
  back stale properties over newer ones (4 timings).
- By reading: edits lost when a socket drops, and no protection against
  applying one twice.

Alternatives considered (brainstorm §3):
- **Per-property LWW CRDT with clocks.** No ordering server needed, works
  peer-to-peer. But we already have a server, nothing in scope needs
  peer-to-peer, and it costs clock handling and permanent tombstones.
- **Whole-shape versions (Excalidraw).** Converges, but still loses
  independent edits to the same shape (failure 1).
- **Operational transform.** Built for text. Far more complex than our
  object-and-property model needs.

## Decision

- **One order.** The server applies batches one at a time and everyone,
  sender included, receives the results in that order. With several
  instances, an atomic Redis Lua script is the single orderer: it applies the
  batch, numbers it, and publishes it in one step, and instances deliver only
  what the subscription returns.
- **Operations, per property.** `put` creates (or restores) a shape, `set`
  changes some properties, `del` deletes. Each property is last-writer-wins in
  server order.
- **Delete wins.** `set` on a missing shape does nothing; only `put` creates.
- **Clients rebase.** A client shows the confirmed server state with its own
  unacknowledged batches re-applied on top.
- **Exactly once.** Batches are numbered per session, acked, deduplicated by
  the server, and resent after a reconnect only if the snapshot says they
  didn't land.
- **Undo by property, guarded.** Undo reverts only the properties its step
  changed, and only where they still hold the value that step set.
- **Storage.** In Redis, one hash field per shape property, JSON written by
  Node, so Lua never re-encodes a value. Boards in the old whole-shape format
  are migrated on first load.

No library: the model is hand-built (`learn-before-library`).

## Consequences

- Every failure in the break-it table has a named part that fixes it, and an
  automated multi-client test that runs against both server setups.
- The client has real sync state (confirmed, pending, unsent) instead of one
  map, and the server's apply rule exists three times: client fold, Node
  memory store, Lua. Tests keep them agreeing.
- Concurrent edits to one property still pick one winner: text and pen points
  are single values.
- Clients need the server to order edits: no peer-to-peer, no long offline
  work. Moving to a CRDT later would mean a new wire format and storage, but
  the operations (`put`, `set`, `del`) would carry over.
