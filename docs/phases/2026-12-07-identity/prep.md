# Prep — identity

_Entered 2026-12-07._

Implements ADR 0005. In this arc, **any signed-in user may open any board**.

**Google is deferred (2026-12-07).** Google Cloud requires 2-Step Verification
on the owner's account before it will create an OAuth client, and that isn't on
yet. This arc ships GitHub sign-in. Google's provider module is written and
tested with a fake, but it's only offered when `GOOGLE_CLIENT_ID` and
`GOOGLE_CLIENT_SECRET` are set. Adding it later means adding the keys, with no
code change.
Strangers get nothing. Who may open *which* board is the rooms arc (#19).

## 0. Spike first: does the upgrade carry the cookie on Vercel?

Vercel's WebSocket docs don't say (brainstorm). The probe goes on a throwaway
branch's preview deploy:

- `api/probe.ts`: `GET` sets `__Host-probe=1; Secure; HttpOnly; Path=/; SameSite=Lax`.
- `api/ws.ts`: on `connection(socket, req)`, send
  `{t:"probe", cookie: /__Host-probe=1/.test(req.headers.cookie ?? ""), origin: req.headers.origin}`.
- In the browser: open `/api/probe`, then the board, and read the message in DevTools.

Also confirm on the same deploy: `api/_lib/*.ts` is bundled into `api/ws.ts`
and not deployed as its own function.

**Result (2026-12-07, preview deploy of commit 5619d0f, Chrome): it does.**
The socket's upgrade request carried `__Host-probe` (and Vercel's own
`_vercel_jwt`), `Origin` was the deploy's origin, and the helper in
`api/_lib/probe.ts` ran inside `api/ws.ts`. `GET /api/_lib/probe` returned 404,
so `_lib` is not deployed as a function. The ticket fallback isn't needed and
is dropped. The spike branch has been deleted.

## 1. Storage (Redis, with a memory twin for dev and tests)

| Key | Type | Holds | TTL |
|---|---|---|---|
| `wb:user:<uid>` | hash | `id, name, email, avatar, created` | none |
| `wb:login:<provider>:<subject>` | string | `uid` | none |
| `wb:sess:<sha256(token) hex>` | hash | `uid, created` | idle |
| `wb:usess:<uid>` | set | session hashes (for "sign out everywhere") | none |
| `wb:oauth:<state>` | string | JSON `{provider, verifier, returnTo}` | 10 min, read with `GETDEL` |

- `uid`: 16 random bytes, base64url. `subject` is the provider's stable id
  (GitHub numeric `id`, Google `sub`). It is never the email, which can change.
- **Session lifetime:** idle 30 days (sliding), absolute 90 days (`created`).
  The TTL is refreshed at most once an hour per session, to limit writes. The
  numbers are longer than OWASP's examples on purpose: board contents are
  low-value, and signing in again is one click. A user can sign out.
- The interface mirrors the sync `Store`:
  `AuthStore { saveState, takeState, upsertUser, getUser, createSession, getSession, touchSession, deleteSession }`.

## 2. HTTP routes

All auth code lives in `api/_lib/` (see the spike). One handler,
`handleHttp(req, res)`, is used both by Vercel functions and by
`server/dev.ts`.

| Route | Does | Responds |
|---|---|---|
| `GET /api/auth/start?provider=google\|github&returnTo=/path` | Saves `state`, PKCE verifier and `returnTo` | 302 to the provider |
| `GET /api/auth/callback/:provider?code&state` | `takeState`, exchanges the code, fetches the profile, upserts the user, creates a session | `Set-Cookie: __Host-sid=…`, 302 to `returnTo` |
| `GET /api/me` | Reads the cookie | 200 `Me` \| 401 |
| `POST /api/auth/signout` | Checks `Origin`, deletes the session, publishes the revoke, clears the cookie | 204 |

- `returnTo` must start with a single `/`. Reject `//`, `/\`, schemes and
  anything else (fall back to `/`). That avoids an open redirector (RFC 9700 §2.1).
- `redirect_uri` is built from the `PUBLIC_ORIGIN` env var, never from `Host`.
- Errors on the callback (denied, bad state, provider down) → 302
  `/?auth_error=<code>`, which the sign-in screen explains.
- Env: `PUBLIC_ORIGIN`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
  `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`. Add an `.env.example`. Real values
  go only in Vercel and a git-ignored `.env`.
- **One server for HTTP and sockets** (align A1). `api/ws.ts`'s `http.Server`
  answers plain requests through `handleHttp` instead of 426, so auth and sync
  share one store and one Redis connection, in dev and on Vercel. Vercel:
  rewrites send `/api/auth/(.*)` and `/api/me` to `/api/ws`. Vite: proxy all of
  `/api`, not just `/api/ws`.
- **Providers offered** = those whose two env vars are set. `start` with any
  other provider → `/?auth_error=provider`. `GET /api/me` and the 401 body list
  them as `providers: string[]`, so the sign-in screen draws only those buttons.

## 3. Providers

```ts
type Provider = {
  authorizeUrl(state: string, challenge: string, redirectUri: string): string;
  exchange(code: string, verifier: string, redirectUri: string, fetch: typeof globalThis.fetch): Promise<Profile>;
};
type Profile = { provider: "google" | "github"; subject: string; name: string; email: string | null; avatar: string | null };
```

- **GitHub:** authorize `github.com/login/oauth/authorize` (scope `read:user user:email`),
  token `POST github.com/login/oauth/access_token` with `Accept: application/json`,
  then `GET api.github.com/user` and `/user/emails` (primary and verified only).
- **Google:** authorize `accounts.google.com/o/oauth2/v2/auth` (scope `openid email profile`),
  token `oauth2.googleapis.com/token`, then the OIDC userinfo endpoint (`sub`,
  `email`, `email_verified`, `name`, `picture`). Using userinfo with the access
  token avoids verifying an ID-token signature.
- `fetch` is injected so tests can use a fake.
- **Check against provider docs at implement:** endpoints, field names, and
  the GitHub email scope. These are written from memory.

## 4. Sync contract changes (`shared/protocol.ts`, `api/ws.ts`)

- On `connection(socket, req)`: if `Origin`'s host ≠ the request's `Host`
  (same-origin check, align A2), close `1008`. If
  there's no valid session, close **`4401`** with the reason `"signed-out"`.
  Otherwise keep `{uid, sessionHash, user}` on the client. The server accepts
  the upgrade and then closes it, because a refused upgrade shows up in the
  browser as `1006`, which looks the same as a network drop and would retry forever.
- `join` loses `user`: `{t:"join", board, session}`. The server builds
  `User {id: uid, name, color}`, with `color` derived from the uid. `from` and
  cursor `user` come only from it.
- `snapshot` gains `you: User`, so the client knows its own id and colour.
- Close codes in `protocol.ts`: `CLOSE_SIGNED_OUT = 4401`,
  `CLOSE_NO_ACCESS = 4403` (reserved for rooms).
- **Revocation:** the Redis channel `wb:revoke` carries the session hash. Every
  instance closes matching sockets with `4401`, `"signed-out"`. In memory, a
  direct call does the same.

- **Cookie name per origin** (align A3): `__Host-sid` with `Secure` when
  `PUBLIC_ORIGIN` is `https:`, else `sid` without `Secure` (local dev over
  http). Check at implement whether Chrome accepts `__Host-` on
  `http://localhost`. If it does, use one name everywhere.
- **Limits accepted** (align A4): a session that expires while its socket is
  open stays connected until the next reconnect (≤300 s on Vercel). Tabs still
  running the old client after deploy get `4401`, which they don't know, so they
  retry with backoff until reloaded.

## 5. Client

- `main.ts` boot: `GET /api/me`.
  - 401 → sign-in screen (`client/src/signin.ts`): two buttons linking to
    `/api/auth/start?provider=…&returnTo=<current path+query>`, plus the
    `auth_error` message if present.
  - 200 → the board as today. The profile name replaces `Guest NNN`, and
    `makeUser`'s random id goes away.
- `net.ts`: `connect(board, session, onMessage, onStatus, onTurnedAway)`. Close
  code `4401`/`4403` → no reconnect, and call `onTurnedAway(code)`.
- Turned-away screen (same module): `4401` says "You've been signed out" with
  the sign-in buttons. `4403` says "You don't have access to this board".
  Pending edits are dropped, as ideate says.
- Toolbar: the user's avatar or initials, and **Sign out** (`POST`, then reload).

## 6. Tests

- `api/_lib/auth.test.ts`
  - `returnTo`: accepts `/x?b=1`, rejects `//evil.com`, `/\evil`,
    `https://evil.com`, `javascript:`.
  - PKCE: the challenge is base64url(SHA-256(verifier)) with no padding.
  - State is single-use and expires. A callback with an unknown or reused state → `auth_error=state`.
  - The callback with a fake provider creates a user once per `provider:subject`
    and a session. The cookie has all four attributes.
  - Sessions: lookup by hash only (the raw token is never stored), idle expiry,
    absolute cap, delete.
- `server/sync.test.ts`: every existing test connects without a cookie and
  would now get `4401`. Add a `signedIn(server)` helper that creates a user and
  session in the store and returns the cookie header for `new WebSocket(url, { headers })`
  (the Node `ws` client can send headers; browsers can't).
- `server/sync.test.ts` (two clients)
  - No cookie → closed `4401`. Foreign `Origin` → closed `1008`.
  - Two signed-in clients sync. `from` is the sender's uid even when the client
    sends a fake `user` in `join`.
  - Revoking A's session closes A with `4401` within a tick, and B is unaffected.
- **Where manual checks run** (align A5): preview deploys can't sign in (each
  needs its own registered callback), so run them on `localhost` with two
  browsers, then on production after merge.
- **Manual,** on localhost and then production: sign in with GitHub (and
  Google once its keys exist). The same account on a
  second device shows the same name. Sign out in one tab closes the board in
  another tab with the signed-out screen. Reload keeps you signed in. A private
  window with no session sees the sign-in screen, not the board.

## Out of scope

Linking Google and GitHub to one user (the schema allows it later), deleting
an account, rate-limiting sign-in, signing in on preview deploys (each preview
URL would need its own registered callback).
