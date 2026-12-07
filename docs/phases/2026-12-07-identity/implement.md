# Implement — identity

_Entered 2026-12-07._

## What was built

- `api/_lib/auth.ts`: stores (memory and Redis), PKCE and token helpers,
  `safeReturnTo`, cookies, the same-origin check, GitHub and Google providers,
  and the routes `/api/me`, `/api/auth/start`, `/api/auth/callback/:provider`
  and `/api/auth/signout`.
- `api/ws.ts`: the same `http.Server` answers those routes. Each socket is
  checked when it connects (1008 for the wrong origin, 4401 without a session),
  and identity comes from the session. Sign-out closes the session's sockets
  through `wb:revoke` on every instance.
- `shared/protocol.ts`: `join` drops `user`. New types `Me`, `MeResponse`,
  `ProviderId` and the close codes.
- Client: `boot.ts` (new entry: `/api/me` first, then the board or the sign-in
  screen), `signin.ts` (sign-in, signed-out and no-access screens), `net.ts` (no
  reconnect after 4401/4403), `main.ts` (user comes from the server; a **Sign
  out** button replaces the rename button).
- `vercel.json` rewrites, Vite proxies all of `/api`, and `dev:server` loads
  `.env` with `--env-file-if-exists`.
- Tests: `api/_lib/auth.test.ts` (23: helpers, sessions, the whole flow over
  HTTP against a fake GitHub that checks PKCE), plus 4 identity tests in
  `server/sync.test.ts`, each run in memory and on two Redis instances.

## Departures from prep

- **GitHub scope `user:email` only, not `read:user user:email`.** The GitHub
  docs say `/user` public fields need no scope, and `/user/emails` needs
  `user:email`. Asking for less is better.
- **`snapshot.you` dropped.** `/api/me` already gives the client its id, name
  and colour before the socket opens. A second copy would only be a chance to
  disagree.
- **`wb:usess:<uid>` dropped.** It only served "sign out everywhere", which is
  out of scope. Add it with that feature.
- **Vercel rewrite carries `__route`.** It isn't documented whether a
  rewritten function sees the original path in `req.url`, so the original path
  is passed as a query parameter (`routeOf`). It's checked on a preview deploy
  (below).
- **Renaming yourself is gone.** The name comes from GitHub/Google and is
  refreshed each sign-in. Choosing a display name could come back as a backlog
  item.
- **Tests use the `ws` client, not Node's global `WebSocket`.** A browser can't
  set handshake headers, and the tests need to send `Cookie` and `Origin`.

## Checks

- `npm run test:run`: 100 pass. The 15 skipped are the Redis variants, because
  Docker wasn't running on this machine. **To do:** start Redis and run them
  before merge.
- `npm run build`: OK. The sign-in screen is a separate 2 kB chunk, and the
  board code isn't loaded when signed out.
- Local, in Chrome: the signed-out screen and the `auth_error` message render
  over the board. `/api/auth/start` redirects to GitHub with `state`, S256
  challenge, `user:email` and the localhost callback.
- **Still open:** a real GitHub sign-in (the user does it, on localhost), the
  two-browser and second-device checks (prep §6), and on a preview deploy, that
  the rewrites reach `/api/me`.

## Checks after merge (2026-12-07)

- **Redis tests:** with Redis 7 in Docker, `npm run test:run` gives 114 pass
  and 0 skipped. Without Redis it's 99 pass and 15 skipped. "100 pass" above
  was off by one.
- **Redis auth store, directly** (scratch script against local Redis, because
  the suite runs these parts only in memory):
  - The sign-in `state` has a 10-minute TTL and works only once (`GETDEL`).
  - One uid per `provider:subject`. Two racing first sign-ins get the same uid.
    The name is refreshed on each sign-in and `created` is kept.
  - Only the token's hash is a key. The TTL is the 30-day idle limit, and use
    after more than an hour slides it back.
  - A session past the idle TTL or the 90-day cap is refused.
  - Sign-out deletes the session and publishes its hash on `wb:revoke`.
  - All pass.
- **Manual, localhost (Chrome, two tabs, same account):**
  - Signed out: the sign-in screen, not the board.
  - GitHub sign-in returns to the same `?b=` board.
  - The second tab is signed in and has the board. Edits sync live.
  - Reload keeps you signed in, with the shapes.
  - Sign out in one tab gives the other tab "You've been signed out". Afterwards
    `/api/me` returns 401.
- **Manual, production:**
  - Already signed in from an earlier visit, so a real sign-in on the Redis
    store worked.
  - The cookie is `HttpOnly` (not visible to JS).
  - Two tabs sync live, and reload keeps you signed in.
  - Sign out in one tab closes the other tab's board with the signed-out
    screen. That's `wb:revoke` across Vercel instances.
  - Signing in again gives the same name and cursor colour. The colour is
    derived from the uid, so it's the same user.
- **Second device (production):** done by the user. The same GitHub account
  on another device signs in as the same user.
- **Not checked:** a second *person* in a browser. Two different users
  syncing is covered by `server/sync.test.ts` (memory and two Redis
  instances), but not by hand.

## Notes

- `.env` with `GOOGLE_CLIENT_ID=...` counts as "keys set", so the Google
  button shows and fails at Google. Leave those lines empty or delete them
  until real keys exist.
