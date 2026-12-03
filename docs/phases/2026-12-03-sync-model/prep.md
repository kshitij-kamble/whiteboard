# Prep — sync-model

_Entered 2026-12-03._

The contracts below are the whole design; implement fills them in.

## Board model

`Shape` is unchanged. A shape's **properties** are every field except `id`.
`type` can't change after creation (`set` may not carry `id` or `type`).

## Operations — `shared/protocol.ts`

```ts
type ShapeProps = Omit<Shape, "id" | "type">;
type Op =
    | { k: "put"; shape: Shape }                                 // create, or restore a deleted shape
    | { k: "set"; id: string; props: Partial<ShapeProps> }       // ignored if the shape doesn't exist
    | { k: "del"; id: string };                                  // ignored if it doesn't exist
```

**Apply rule** (the same in three places: `client/src/ops.ts`, the memory
store in `api/ws.ts`, the Lua script):
- `put`: store the shape, unless it's new and the board already holds
  `MAX_SHAPES_PER_BOARD` shapes.
- `set`: if the shape exists, overwrite the given properties.
- `del`: remove it.

## Sync contract

```ts
ClientMessage =
    | { t: "join"; board; user; session: string }   // session: one per page load
    | { t: "ops"; batch: number; ops: Op[] }        // batch: 1, 2, 3… per session, ≤ 500 ops
    | { t: "cursor"; x; y } | { t: "ping" }

ServerMessage =
    | { t: "snapshot"; shapes: Shape[]; acked: number }  // acked: last batch applied for this session
    | { t: "ops"; ops: Op[]; from: string }              // someone else's batch, only the ops that applied
    | { t: "ack"; batch: number }                        // your batch is applied, in this position
    | { t: "cursor"; … } | { t: "leave"; … } | { t: "pong" }
```

- Every client receives `ops` and `ack` in the one server order.
- A batch numbered ≤ the session's last applied batch is not applied again,
  only acked.
- Between `join` and `snapshot` the server buffers events for that socket.

## Client — `client/src/doc.ts` (rewritten), `client/src/ops.ts` (new)

`ops.ts`, pure:
- `applyOp(shapes: Map, op, limit?)`: the apply rule.
- `diffOps(current: Shape | undefined, next: Shape | undefined): Op[]`: the
  operations that turn one into the other (`put`, `set` with only the changed
  properties, or `del`).
- `mergeOp(a, b)`: two operations on one id as one (for the unsent queue).

`doc.ts`:

```ts
createDoc({ send(batch: number, ops: Op[]): void; changed(): void; unsent(): void }): Doc
Doc = {
    get, ordered,                         // what's shown: confirmed + pending + unsent
    load(shapes, acked),                  // snapshot: replace confirmed, drop batches ≤ acked, resend the rest
    receive(ops),                         // someone else's batch → confirmed
    ack(batch),                           // own batch → confirmed (must be the oldest in flight)
    flush(),                              // unsent → numbered batches (≤ 400 ops each) in flight, sent
    preview(put, del?), commit(after, del, before?),   // unchanged signatures: tools.ts doesn't change
    undo, redo, canUndo, canRedo,
}
```

- **State:** `confirmed: Map`, `inflight: {batch, ops}[]`, `unsent: Map<id, Op>`
  (merged), `shown: Map` (rebuilt per touched id).
- **Undo step:** each touched id's shape `before` and `after` (as now).
  Undo: create → `del` if it still exists; delete → `put(before)` if it's
  still gone; change → `set` each property that differs between before and
  after **and** still equals `after`. Redo is the same with the two swapped.
  History is kept across reconnects.

## Transport

- `net.ts`: `join` carries `session`. No offline queue: sends only while
  online, and drops otherwise (the doc owns resending).
- `main.ts`: snapshot → `doc.load`, ops → `doc.receive`, ack → `doc.ack`.
  `doc` reports unsent work and `main` flushes it every 40 ms.

## Server — `api/ws.ts`

- `createSyncServer({ redisUrl? })` for tests; default export as now.
- `Store` interface: `load(board, session) → { shapes, acked, seq }`,
  `apply(board, session, batch, ops, socket, from)`, and an `onEvent`
  callback with `{ board, seq, socket, batch, ops, from }`. Both stores
  deliver **only** through `onEvent`.
- Memory store: plain maps, applies synchronously.
- Redis store, keys per board: `wb:shapes:<b>` (hash, field `<id>|<prop>` →
  JSON), `wb:ids:<b>` (set), `wb:seq:<b>`, `wb:acks:<b>` (hash, session →
  batch, expires after 7 days). Scripts `APPLY` and `LOAD`. Old
  `wb:board:<b>` is migrated on first load.
- Validation: `put` needs a valid shape; `set` props each of the right type,
  with no `id` or `type`.

## Tests

- `client/src/ops.test.ts`: apply rule, diff, merge.
- `client/src/doc.test.ts`: rebase (remote edit under pending one), ack,
  reconnect resend and dedup, guarded undo, batch splitting.
- `server/sync.test.ts`: real clients over real sockets, every row of the
  break-it table plus disconnect, run against **memory** and **two instances
  on Redis** (skipped with a note if no Redis on `localhost:6379`).

## Patches from align

- `tools.ts`: drag previews and commits are built from each shape's current
  properties with only `x`/`y` replaced; shapes deleted mid-drag are skipped.
- `doc.ts`: `commit` with `before` sends only properties that differ between
  `before` and `after`. The doc remembers ids it has seen deleted, and
  `preview`/`commit` never `put` one of those (undo and redo may).
