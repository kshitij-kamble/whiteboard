# Implement — rooms-and-invites

_Entered 2026-12-09._

## Slice 1: private room + "My rooms"

Branch `kshitij/feat/rooms-private`, which merges into `kshitij/feat/rooms`
(align P6).

### What was built

| Prep | Where |
|---|---|
| §1 `RoomStore`, memory + Redis, `ACCESS_LUA` | `api/_lib/rooms.ts` |
| §1 P1 `has()` that never creates a board | `api/ws.ts` `memoryStore().has` |
| §1 P3 My rooms in one pipeline | `redisRoomStore().list` |
| §2 `GET`/`POST /api/rooms` | `handleRooms` in `rooms.ts`, called after `handleHttp`; rewrite in `vercel.json` |
| §3 4403 before the room set; `role` + `room.name` in the snapshot | `api/ws.ts` `join`; `shared/protocol.ts` |
| §4 boot routing, start page, My rooms link, room name, 4403 "Go to my rooms" | `client/src/boot.ts`, `start.ts` (new), `main.ts`, `signin.ts`, `index.html` |
| §5 tests 1–9, P4 | `server/rooms.test.ts` (new), `server/helpers.ts` (moved out of `sync.test.ts`) |

**Tests:** `npm run test:run` passes 131 tests, with 3 skipped (claim tests in
memory mode, see D3), against a local `redis:8-alpine` on 6379. Typecheck and
`vite build` are clean.

**Mutation check:** I replaced the `join` refusal with "everyone is owner",
and 6 tests failed: 4 and 5 on both stores, 6 and 7 on Redis. I restored it
and they pass. So the tests do guard the refusal.

### Divergences from prep

- **D1. `RoomStore.addMember` exists in slice 1.** Prep didn't list it. The
  identity test "who sent an edit comes from the session" puts two *different*
  users on one board, and since boards are rooms now, the second one has to be
  a member. Slice 2's invite accept needs the same method, so it isn't a
  test-only back door (P4 still holds: no "create with this id"). It never
  demotes an owner.
- **D2. A body over 1 KB gets `413`, not `400`.** That's the status for
  "too large". A bad name or bad JSON is still `400`.
- **D3. Claim tests 6–8 run on Redis only.** In memory, a board can only get
  data through a room, so "data without a room" can't happen there. The memory
  twin's claim rules (claimed once, not for an empty board, two at once) are
  unit-tested directly against `memoryRoomStore` with a fake `hasBoard`.
- **D4. `readBody` accepts a body the platform has already read.** If
  Vercel's Node helpers have already put the body on `req.body`, it uses that,
  and otherwise reads the stream. This is the first route that reads a request
  body, and nothing checked yet shows which one happens on Vercel. **Check on a
  preview deploy** before slice 1 counts as done (the identity arc's §0 lesson).
- **D5.** The room name also becomes the tab title (`<name> · Whiteboard`).

None of these changes a contract another layer depends on. Prep held.

### Still open for slice 1

- [x] By hand, locally, with two GitHub accounts (prep §5 checks 1–3).
      *(2026-12-12, all pass, against local Redis. The "phone" part of check 1
      was a second browser signed in as A, since a phone can't reach
      localhost. Check 3 used a seeded old `wb:board:oldboard1`; afterwards
      `wb:room:oldboard1` had an owner and the old key was gone, so it was
      migrated.)*
- [ ] Preview deploy: `POST /api/rooms` creates a room (D4), and checks 1–3
      again across instances.
