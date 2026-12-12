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
- [ ] ~~Preview deploy~~ **Production**, after `kshitij/feat/rooms` merges:
      `POST /api/rooms` creates a room (D4), and checks 1–3 again across
      instances. *(2026-12-13: moved from preview, because previews can't sign
      in: no `PUBLIC_ORIGIN`, so no providers. Identity align A5 already said
      so; prep missed it.)*

## Slice 2: invite an editor

_Implemented 2026-12-12._ Branch `kshitij/feat/rooms-invite`, which merges
into `kshitij/feat/rooms` (P6).

### What was built

| Prep | Where |
|---|---|
| §1 `wb:invite:<sha>`, `wb:roominv:<id>`, show once, reset by replacing the pointer | `api/_lib/rooms.ts`: `createInvite`, `invites`, `acceptInvite` (memory and Redis) |
| §1 accept in two steps, rechecked in `ACCEPT_LUA`; roles never go down | `ACCEPT_LUA`, `RANK`; `addMember` now follows the same rule |
| P7 list only live links, one pipeline | `redisRoomStore().invites` |
| P8 owner check in two steps, with the reason in a comment | `redisRoomStore().createInvite` |
| §2 routes and rewrites | `handleInvites`, `handleAccept` in `rooms.ts`; `vercel.json` |
| §2 types | `shared/protocol.ts` (`InviteRole`, `InviteSummary`, …, `INVITE_TTL_MS`) |
| P9 injected clock | `createSyncServer({ now })`, `serve({ now })` |
| §4 / P10 fragment → `sessionStorage` with a 1 h limit, accept page | `client/src/invite.ts` (new), `boot.ts`, `signin.ts` (`gate` exported, `showSignIn(why)`) |
| §4 Invite panel, owner only | `client/src/invite-panel.ts` (new), `main.ts`, `index.html` |
| §5 tests 1–11 | `server/invites.test.ts` (new), plus a unit test that `addMember` never lowers a role |

**Tests:** `npm run test:run` passes 152 tests with 5 skipped (the 3 claim
tests from slice 1, plus tests 10 and 11, which run on Redis only), against a
local `redis:8-alpine`. Typecheck and `vite build` are clean.

**Mutation check:** I removed the pointer check from `ACCEPT_LUA`, the
pointer check from the memory accept, and the `expires > now` check from both.
Test 6 then failed on both stores and test 5 failed on Redis. I restored them,
and all tests pass. In memory, test 5 still passed, because the memory twin
also deletes the old invite on reset (D10), which is a second guard.

**Browser check (local, Chrome).** Two loopback hosts (`127.0.0.1` and
`127.0.0.2`) gave A and B separate cookie jars, served by one sync server on
local Redis, with test sessions created in Redis. All of this passed:
- A creates a room, opens Invite, creates a link, and sees it once.
- B, signed out, opens the link. The fragment is removed from the address
  bar, and the sign-in screen says "Sign in to join the board you were
  invited to".
- B gets a cookie, the tab goes to `https://example.com` and back, and B
  lands on A's board as an editor. **This closes R1:** `sessionStorage`
  survived a trip to another origin in the same tab.
- Both see each other's shapes live. B's Invite button is hidden. B's My
  rooms shows "Invite check · Can edit".
- A's panel then shows "A link is active until …". A resets it, and C opening
  the old link sees "This invite link doesn't work". B still gets in.
- Both pages reload cleanly, with the board intact and no console errors.

Afterwards I deleted the test sessions.

### Divergences from prep

- **D6. No `postJson` helper.** `server/helpers.ts` already had `request()`,
  which takes method, cookie, origin and body.
- **D7. `hashchange` reloads the page (found in the browser check).** An
  invite link opened in a tab already on `/` changes only the fragment. That's
  a same-document navigation, so `boot.ts` never ran again and nothing
  happened. `watchForInviteLinks()` stores the token and reloads.
- **D8. A `401` during accept puts the token back.** Prep said to remove it
  before the request so a failure can't loop. That still holds, but if the
  session ended in the meantime, removing it would lose the invite on the way
  to sign-in.
- **D9. The invite route matches `BOARD_ID` (4–64 characters), not 22.**
  Claimed old boards keep their old ids. Prep §2 already said "(`BOARD_ID`)".
  The 22 in its regex was a slip.
- **D10. The memory twin deletes the old invite on reset.** Memory has no
  "every key in `KEYS`" constraint, so it cleans up straight away. The answer
  for the old token (`404`) is the same.
- **D11. Keys pressed inside the Invite panel don't reach the board's
  shortcuts** (`stopPropagation`). Otherwise typing or Escape in the panel
  could switch tools.

None of these changes a contract another layer depends on. Prep held.

### Still open for slice 2

- [x] By hand with two real GitHub accounts (prep §5, checks 1–5), locally.
      *(2026-12-13, done by the user.)*
- [ ] ~~Preview deploy~~ **Production**, after `kshitij/feat/rooms` merges to
      `main`: checks 1–5, plus slice 1's D4 (`POST /api/rooms` body on
      Vercel). The new routes also read a body, so D4 covers them too.
      Previews can't sign in (identity align A5), so the check moved to
      production. If D4 fails there, creating rooms is broken until the fix.
