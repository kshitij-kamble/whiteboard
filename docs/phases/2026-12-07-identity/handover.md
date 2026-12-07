# Handover — identity

_Written 2026-12-07, at the end of implement. For whoever picks up next._

## Where it stands

- **Code is on `main`** (PR #22, merged). GitHub sign-in, sessions in Redis,
  checked sockets, and sign-out that closes every tab are all live in
  production.
- **Every check has passed** except one by-hand check: two *different*
  people on one board. The tests cover two users syncing. See "Checks after
  merge" in [implement.md](implement.md).
- **The arc is still `status: implement`.** Reconcile hasn't been written, and
  issue #21 is still open.

## Next step: reconcile

Run `/arc reconcile` on this arc.

1. Compare the outcome with [ideate.md](ideate.md)'s five criteria:
   - Criteria 1–4 are met (see implement.md).
   - Criterion 5 (existing boards reachable) holds because any signed-in user
     can open any `?b=` board. How old boards get owners is left to the rooms
     arc.
2. Reasons for the departures from prep are already in implement.md:
   - GitHub scope is `user:email` only.
   - `snapshot.you` and `wb:usess` were dropped.
   - The `__route` rewrite parameter was added.
   - Renaming yourself is gone.
3. Candidate backlog items for what was put off:
   - Google sign-in: blocked until 2-Step Verification is on, then add the
     keys. No code change needed.
   - Choosing a display name.
   - "Sign out everywhere": needs `wb:usess:<uid>` back.
   - Rate-limiting sign-in.
   - Linking a Google and a GitHub account to one user.
4. Candidate stories (`/story`):
   - Hand-built OAuth with PKCE, without an auth library.
   - The spike that showed the Vercel WebSocket upgrade does carry cookies,
     which dropped the ticket fallback.
   - Revocation across serverless instances through Redis pub/sub.
5. Set `index.md` to `status: done`, then run `/state refresh`. Comment on #21
   with the summary and close it. There's no backlog id, so the
   definition-of-done gates don't apply.

After that, the **rooms-and-invites** arc (#19) can leave ideate. It was
waiting on this arc having an accepted ADR (0005, accepted). Close codes
`4403` and `CLOSE_NO_ACCESS` are already reserved for it.

## Uncommitted on `main`

- `.env.example`: the Google lines removed and the GitHub lines blanked. This
  is the user's own edit. The new form `GITHUB_CLIENT_ID = ` has spaces
  around `=`. Node 24's `--env-file` accepts that, with the key and value
  trimmed and `# comments` dropped (tested).
- `docs/STATE.md`: regenerated (identity → implement). Don't hand-edit it.
- `docs/phases/2026-12-07-identity/implement.md`: post-merge check results.
- This file.

Commit them on a branch (`kshitij/docs/identity-checks`), not on `main`.

## Local environment left running

- Docker Desktop, with a `wb-redis` container (Redis 7) on `localhost:6379`.
  Stop it with `docker stop wb-redis`, start it again with
  `docker start wb-redis`. The Redis variants of the tests run only while it's
  up.
- Your own `npm run dev` (5173) and `npm start` (8787) were already running
  before this session. They use the in-memory store, because `.env` has no
  `REDIS_URL`. To test locally against Redis, start the server with
  `REDIS_URL=redis://localhost:6379`.

## Action for the user

- **Rotate the local GitHub OAuth app's client secret.** It was printed in a
  Claude session's terminal output while `.env` was being checked. It went
  nowhere else. Then update `.env`.

## Gotchas learned

- A `GOOGLE_CLIENT_ID=...` placeholder counts as "keys set": the Google button
  shows and then fails. Leave the lines out or empty.
- "N here" counts remote cursors this tab has seen. A tab that hasn't seen
  any movement shows "1 here" even when another tab is open. This is old
  behaviour, not an identity bug.
- Preview deploys can't sign in, because each preview URL would need its own
  registered callback. Run manual auth checks on localhost and production.
