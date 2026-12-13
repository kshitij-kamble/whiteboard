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

---

## Slice 2: invite an editor

_Aligned 2026-12-12._

### Does every "how" from brainstorm have a home?

| Brainstorm / ADR 0006 | Home in prep (slice 2) | |
|---|---|---|
| 3A: opaque 256-bit token, only its SHA-256 stored | §1 token, test 10 | ✓ |
| One live link per role per room, reset swaps it | §1 `wb:roominv`, test 5 | ✓ (by replacing the pointer, not deleting the old key: justified, all keys known before the script runs) |
| Multi-use until expiry or reset, 7 days | §1 `INVITE_TTL_MS`, tests 6 and 7 | ✓ |
| Token in `#invite=`, never sent to a server | §2 link format, §4 `boot.ts` | ✓ |
| Accept is a `POST`, never a `GET` | §2 route table, test 9 (`405`) | ✓ |
| Same-origin check and the session cookie | §2 refusals, test 9 | ✓ |
| A signed-out invitee keeps the token through sign-in | §4 `sessionStorage`, check by hand 1, R1 | ✓ |
| A membership outlives its link | §1 show once, test 5 | ✓ |
| Routes: make/reset link, accept | §2 | ✓ |

### Does every acceptance criterion have a home?

| AC | Home |
|---|---|
| 2 (edit): the owner invites someone with edit access | §2 `POST …/invites`, §4 Invite panel, tests 1, 3, 5–7 |
| 3: the editor draws, and each side sees the other within ~1 s | §3 (existing sync), test 4, check by hand 2 |
| 7 (invited): the room shows in My rooms after a reload and on another device | §1 `ZADD` on accept, test 3, check by hand 3 |

The half of AC 2 for viewers is slice 3, and prep refuses viewer links until
then (with a reason).

**Definition of done for #19, the items this slice touches:** "invite
links/tokens can't be guessed" (§1, 256 bits, test 10). "Two-browser check
with owner + editor" is the editor half, check by hand 2. Its viewer half is
slice 3.

### Boundaries that will bite

- **A9. "Live links" isn't defined for `GET`.** `wb:roominv` can point at an
  invite that has expired, or whose key Redis has already dropped, so listing
  the pointers would report dead links as active. → **patch P7.**
- **A10. The owner check when making a link.** Checking the owner and then
  writing is two steps. That's safe here only because a room's owner never
  changes (there's no transfer, and the claim happens once, at the first
  join). Prep should say so, so nobody "fixes" it into a script for no reason,
  or adds an ownership transfer without revisiting it. → **patch P8.**
- **A11. An injected clock against Redis's real clock.** `PEXPIREAT` is
  checked against Redis's own time. A test clock starting at a fixed epoch (0,
  or 2020) would make every invite key expire the moment it's written, so
  Redis tests would pass or fail for the wrong reason. → **patch P9.**
- **A12. A stale token in `sessionStorage`.** If B opens an invite, closes
  the sign-in screen, and signs in hours later in the same tab for an
  unrelated reason, they'd silently join the room. → **patch P10.**
- **A13. Making links without limit.** Each reset writes a new
  `wb:invite:<sha>` that lives 7 days, so an owner could fill Redis in a loop.
  It's the same kind of problem as A7 (room creation). → **patch P11.**
- **A14. Two people accepting at once:** different uids, different hash
  fields, no conflict (test 7). **A reset racing an accept:** caught by the
  check in `ACCEPT_LUA`. **Reconnects:** an editor's every reconnect runs
  `access()` again, as in slice 1. **Offline:** an accept that fails on the
  network keeps the token in memory for Retry (§4). **Undo:** unchanged (§6).
  **Large boards:** not affected.

### Is there anything prep can't justify?

The `createSyncServer({ now })` option exists only for tests, but it's how
test 6 runs on both stores without sleeping 7 days. Justified. Check by hand 5
(an unfurler) is close to tautological, because unfurlers fetch `/` without
the fragment. It costs a minute and pins the reason for the `POST`, so keep it.

### Prep patches

- **P7.** §1 `invites()`: read `wb:roominv:<id>`, then **one pipeline** of
  `HGET wb:invite:<sha> expires`. Drop any whose key is gone or whose
  `expires ≤ now`.
- **P8.** §1 `createInvite`: `HGET wb:room:<id> owner`, compare it to `uid`,
  then one `MULTI` (`HSET` the invite, `PEXPIREAT`, `HSET` the pointer). The
  two steps are safe because the owner never changes. Write that down next
  to the code.
- **P9.** §5: the test clock is `() => Date.now() + skew`, never a fixed
  epoch, so Redis's `PEXPIREAT` and the store's `expires > now` agree.
- **P10.** §4: store `{ token, at }`. `boot.ts` ignores and deletes it after
  **1 hour**.
- **P11.** Extend #25: also cap invite-link creation per room, in the same
  limiter.

All five are small, and none changes a contract.
**Green light** once P7–P11 are in prep.

## Slice 3: view-only

_Aligned 2026-12-14, against prep "Slice 3", ADR 0004 and ADR 0006, and the
code it changes (`api/ws.ts`, `client/src/doc.ts`, `client/src/main.ts`)._

### Does every "how" from brainstorm have a home?

| Brainstorm / ADR 0006 | Home in prep (slice 3) | |
|---|---|---|
| Writes are checked inside the apply step, both stores | §1, tests 4, 8, 9 | ✓ |
| The rule exists in three places (join, `APPLY_LUA`, memory twin), not four | §1 "Node doesn't check `client.role`" | ✓ |
| A refused batch is rebased away on the client | §1 `refused` flag, `doc.ack(batch, true)`, tests 10, 11 | ✓ (needs a flag on `ack`, R4: see A15) |
| Roles never lower on accept | §2, test 7 | ✓ (already in `ACCEPT_LUA`) |
| The snapshot tells the client its role | §3, §4 `canEdit` | ✓ (already sent) |

### Does every acceptance criterion have a home?

| AC | Home |
|---|---|
| 2 (view-only): the owner invites someone with view-only access | §2 route, §4 Invite panel, tests 1, 2, 7 |
| 4: a viewer sees every change live; tools disabled; the server rejects their ops | live: test 3, by hand 2. Tools: §4 toolbar, `tools.ts`, keyboard, by hand 3. Server: §1, tests 4–6, 8, 9, by hand 4 |
| 8 (viewer half): a viewer has nothing to undo | §4 keyboard gate, §6, test 11 |

AC 4 says "disabled"; prep hides them. Hidden meets it and leaves less to
misread. **Definition of done:** "a view-only member's ops are refused, on
both stores" is test 4 under `describe.each`. The viewer half of the
two-browser check is by hand 1–5.

### Boundaries that will bite

- **A15. R4 against ADR 0004 ("exactly once").** Holds. A refused batch is
  never recorded, so the snapshot's `acked` never covers it. The client has
  already dropped it on the refused ack, so it isn't resent. If that ack was
  lost to a reconnect, the resend is refused again (test 5). The duplicate
  check staying first keeps "applied once, applied for good". ✓, no patch.
- **A16. Why the refusal goes through `PUBLISH` and not straight back to
  the socket.** Tempting: return `-1` and have Node send the refused ack
  directly, with no fan-out to every instance (R5). It breaks ordering. The
  acks for the sender's earlier batches arrive through pub/sub, so a direct
  refused ack for batch N can overtake the plain ack for N−1. `doc.ack` then
  sees `inflight[0]` is N−1, ignores the refusal, and batch N sits in
  `inflight` until a reload. A viewer has no earlier applied batches, but a
  removed editor (slice 4) does. → **patch P12** (write it down next to the
  script).
- **A17. The memory stores are built in the wrong order for `canWrite`.**
  `memoryStore(events)` is created first, and `memoryRoomStore` takes
  `m.has` from it, so `memoryStore` can't be handed the room store. Also
  `roomStore` is typed `RoomStore`, which won't have `roleOf`. → **patch P13.**
- **A18. Test 8 has no handle on the memory store.** "Membership deleted
  directly in the store" is an `HDEL` in Redis, but the memory members map
  isn't reachable from a test, and `removeMember` is slice 4. → **patch P14.**
- **A19. What a viewer's left-drag does.** With the tools gone,
  `tools.ts` returns on `pointerdown` and a left-drag does nothing. Panning
  is space-drag, middle-drag or the wheel, which a viewer won't guess, and
  looking around is all a viewer does. → **patch P15.**
- **A20. Every way to edit, checked:** pointer (`tools.ts` `onPointerDown`),
  double-click into text (`onDoubleClick`, the only caller of `editText`),
  shortcuts (`main.ts` keydown: undo, redo, Ctrl+A, Delete, tool keys). No
  paste and no drop exist. The prep gates cover all of them. `wb.doc` is on
  `window` in production too, so by hand 4 works on both.
- **A21. Concurrency and the rest.** Messages from one socket are handled
  in order (the `queue` in `ws.ts`), so a viewer's batches are refused in
  order. An upgrade mid-socket (R6): writes allowed at once, the toolbar
  after a reload. Accepted. **Reconnect:** `access()` runs again and sends
  the role again. **Large boards:** a refused batch costs one `HGET` before
  any op is read. **Undo across users:** unchanged.

### Is there anything prep can't justify?

The `Applied.refused` field could look like overhead for something only a
viewer who gets past the UI sees. A16 is why it's there. Clearing the undo
stacks on a refusal (test 11) only matters if the UI gate fails, but it's
two lines and keeps undo from pointing at shapes that never existed. Keep
both. R5 (refused batches cost a script run each) is accepted and belongs
to #25.

### Prep patches

- **P12.** §1: a comment on the refused branch of `APPLY_LUA` (and the memory
  twin) saying the refusal is published, not sent directly, so it stays in
  order with the sender's earlier acks (A16).
- **P13.** §1 Memory: keep the memory room store in its own variable
  (`memRooms`), and pass `memoryStore` a closure,
  `(b, u) => canWrite(memRooms.roleOf(b, u))`, that reads it when called.
  The rule itself is one shared helper, `canWrite(role) = role === "owner"
  || role === "editor"`, used by the memory store and by `canEdit` on the
  client, so the client copy can't drift (Lua keeps its own copy).
- **P14.** §5 test 8: Redis only in this slice (`HDEL wb:members:<board>
  <uid>`). Slice 4 runs it on both stores through `removeMember`.
- **P15.** §4: with `canEdit` false, a left-drag on the canvas pans
  (`input.ts`), and the cursor is the grab hand. One more by-hand step:
  C drags to pan.

All four are small, and none changes a contract.
**Green light** once P12–P15 are in prep.
