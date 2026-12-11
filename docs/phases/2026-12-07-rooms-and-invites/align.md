# Align — rooms-and-invites

_Entered 2026-12-09._

## Slice 1: private room + "My rooms"

### Does every "how" from brainstorm have a home?

| Brainstorm | Home in prep | |
|---|---|---|
| 1a: a room is a board | §1 room id = board id | ✓ |
| Storage sketch (`room`, `members`, `rooms`) | §1 | ✓ |
| 2B, read side: checked at join | §3, 4403 before the client joins the room set | ✓ |
| 2B, write side: checked in `APPLY_LUA` | Deferred to slice 3, with a reason (every member is an owner until then) | ✓ justified |
| Axis 4: claim with set-if-missing | §1 `ACCESS_LUA`, tests 6–8 | ✓ |
| 5a: REST routes | §2 create and list | ✓ |
| 3A invites, `wb:access` removal | Slices 2 and 4 | n/a |

### Does every acceptance criterion have a home?

| AC | Home |
|---|---|
| 1: create a named room, land on it as owner | §2 `POST`, §4 `start.ts` → `/?b=`, tests 1 and 3 |
| 5: an outsider can't open it or read shapes, even with the URL | §3 refusal before the room set, tests 4 and 5, check by hand 2 |
| 7: My rooms (owned), after a reload and on another device | §2 `GET`, §4 list, tests 1 and 2, check by hand 1 |

Definition-of-done items for this slice: "a non-member's join is refused" on
memory and Redis (test 4), and "existing `?b=` boards" (decided in ideate,
tests 6–8). The rest belongs to later slices.

### Boundaries that will bite

- **A1. "Has data" in the memory store.** `memoryStore.get()` *creates* a
  board entry when one is read, so "the board exists in the map" is true for
  any id anyone has asked about. `hasBoard` must mean `seq > 0 || shapes.size > 0`,
  never "is in the map". → **patch P1.**
- **A2. Lua `false` inside a returned table.** `{ HGET… or false, name }`
  depends on how Redis turns a Lua table into a reply. Returning a plain string
  (`''` for no role) avoids the question. → **patch P2.**
- **A3. "My rooms" is N+1 round trips.** `ZREVRANGE` and then one `HGET` per
  room means about 200 round trips to Upstash for 200 rooms. → **patch P3:**
  one pipeline.
- **A4. Reconnects.** Vercel closes every socket within 300 s, and each
  reconnect runs `access()` again. That's one more Redis script per reconnect,
  which is fine. It also means slice 4 gets a backstop for free: a removed
  member who somehow missed the kick is refused at their next reconnect.
- **A5. Claim order versus migration.** `access()` runs before `load()`, so for
  an unmigrated board `wb:board:<b>` still exists when the claim looks for it.
  The order matters, and §3 has it right. Test 8 pins it.
- **A6. The existing `sync.test.ts` boards.** They use made-up ids. Adding a
  test-only "create with this id" would put a back door into the store's API.
  → **patch P4:** the helper calls `create()` and uses the id it returns.
- **A7. Unlimited room creation.** One account could create rooms forever.
  It isn't an acceptance criterion, and it's the same kind of problem as #25
  (rate-limit sign-in). → **patch P5:** extend #25 to cover `POST /api/rooms`
  rather than doing it here.
- **A8. Concurrent edits, offline, undo across users:** unchanged. This slice
  adds no board operation.

### Is there anything prep can't justify?

Moving the test helpers into `server/helpers.ts` is justified: two test files
need them now. Nothing else.

### Prep patches

- **P1.** §1 memory twin: `hasBoard(id)` is `seq > 0 || shapes.size > 0`.
  The memory board store gets a `has(id)` that never creates an entry.
- **P2.** §1 `ACCESS_LUA` returns `{ role or '', name }` (empty string = no
  role), or `''` alone for "no such board".
- **P3.** §1 `list`: `ZREVRANGE … WITHSCORES`, then one pipeline of
  `HMGET wb:room:<id> name` and `HGET wb:members:<id> uid`.
- **P4.** §5: `sync.test.ts` boards come from `rooms.create()`.
- **P5.** A7 goes into the backlog as an addition to #25, not into this slice.
- **P6. Branch (prep's open risk): (a).** Slice 1's PR merges into
  `kshitij/feat/rooms`, and that branch merges to `main` (which deploys to
  production) after slice 2 is reconciled. Production never has rooms without
  invites.

The list is short and nothing is structural.
**Green light** once P1–P6 are in prep.

**2026-12-09: P1–P6 applied** (prep §1, §5 and the risk section; #25
extended). Slice 1 is clear to implement.
