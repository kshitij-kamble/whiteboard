# Brainstorm — identity

_Entered 2026-12-07._

## Where we start

- `api/ws.ts`: the client says who it is in `join` (`user: {id, name, color}`)
  and the server believes it. `from` on every op is that client-claimed id.
  Anyone can join any board id.
- It runs as a Vercel Function (`maxDuration: 300`, so every socket is closed
  and reconnects at least every 5 minutes) and as plain Node in dev. State
  lives in Upstash Redis (ADR 0004). There are no HTTP routes besides `/api/ws`.
- The browser `WebSocket` constructor takes only a URL and subprotocols, with
  no way to add headers (MDN, *WebSocket() constructor*). So a socket proves who
  it is with a cookie sent on the upgrade, or with a token in the URL or the
  first message.

## Candidates

### A. Sign in with an existing account (OAuth), hand-built, server sessions

The user clicks "Sign in with Google/GitHub". We run the authorization-code
flow ourselves: `state` + PKCE `S256`, exact redirect URI (RFC 9700 §2.1,
§2.1.1; GitHub docs, *Web application flow*). The callback finds or creates our
own user record, keyed by `provider:subject`. It starts a session: a random
256-bit id in a cookie, with Redis holding its SHA-256 hash → user id
(OWASP Session Management, *Session ID Entropy*, *Server-Side Session Token Storage*).

- **+** Same identity on every device (criterion 1). No passwords to store,
  no email to send. The provider has already verified the email, so the owner
  can invite by email.
- **+** Revocable right away: delete the session key. It fits the Redis we already have.
- **+** No new dependencies: `node:crypto` and `fetch`.
- **−** Every environment (localhost, preview, prod) needs its own registered
  callback URL. Users need a Google/GitHub account.
- **−** Each provider is its own small flow, and its user-info call returns a
  different shape.

### B. Email magic link, hand-built

The user types an email and clicks a one-time signed link that we send. After
that, sessions work the same as in A.

- **+** Works for anyone with an email address, with no third-party account.
- **−** Needs an email-sending service (an account, a domain, deliverability,
  spam folders). Each sign-in waits on an inbox. The link is a bearer token
  sitting in email.

### C. Username and password

- **+** No outside services at all.
- **−** We store password hashes (scrypt) and own the breach risk. Without
  email there is no recovery, so a forgotten password loses the account and its
  rooms. With email it becomes B plus passwords.

### D. Contrarian: no accounts, the link is the key

Each browser gets an anonymous key. An invite is a signed link that grants a
role to whoever opens it. Excalidraw's free collaboration works this way,
with the key in the URL fragment (from general knowledge, not checked against
their docs). A "link this device" code moves an identity to a phone.

- **+** No sign-in at all and the lowest friction. Nothing is stored about people.
- **−** It fails what ideate asked for. The owner can't name or remove a
  *person*, only a link, and a forwarded link grants access to anyone. Clearing
  storage loses every room (criterion 1).

### E. Hosted auth (Clerk, Auth0, Supabase Auth)

- **+** The fastest way to polished sign-in UI, more providers, MFA.
- **−** A third-party account and pricing tier. Their tokens are JWTs, which we
  would still verify on the WebSocket and could only revoke through their API or
  a denylist. The auth layer becomes a black box. Allowed by the rules (auth
  isn't a whiteboard core layer in `learn-before-library`), but it buys little
  over A at this size.

## Cross-cutting choices (any of A–C)

- **Session token: opaque id in Redis, not a JWT.** We already have Redis, and
  a lookup on connect is cheap. Revoking means deleting a key, while a JWT stays
  valid until it expires. OWASP: invalidate sessions on the server, because
  clearing the cookie doesn't kill a stolen id.
- **Cookie:** `__Host-sid`, `Secure`, `HttpOnly`, `Path=/`, `SameSite=Lax`
  (OWASP *Cookie Name Prefixes*, *SameSite Attribute*). Lax, not Strict: an
  invite link opened from email or chat is a cross-site navigation, and Strict
  would make the invitee look signed out on arrival.
- **Expiry:** sliding idle timeout plus an absolute cap. OWASP's 15–30 minute
  idle figure suits low-risk *apps you sign into each visit*. A whiteboard you
  come back to over days needs longer. We'll pick numbers in prep and write down
  the trade-off.
- **WebSocket auth:** check the session cookie and the `Origin` header on the
  upgrade (OWASP CSRF, *Checking the Origin Header*; that guards against
  cross-site WebSocket hijacking). The server takes identity from the session
  and ignores `user.id` in `join`.
  - **Unverified:** Vercel's WebSocket docs don't say the function sees the
    upgrade request's Cookie header. **Prep spike.** Fallback: `POST
    /api/ws-ticket` (cookie-authenticated) returns a single-use, 30-second
    ticket that the client puts in the socket URL.
- **Being turned away mid-session (criterion 4):** the server closes the socket
  with an app close code (e.g. 4401 not signed in, 4403 no access) and a reason.
  The client shows the explanation screen for those codes instead of
  reconnecting. Revoking a session publishes on Redis so every instance closes
  its sockets. The 5-minute Vercel cap is a backstop: every reconnect checks again.

## Prior art (general knowledge, not verified)

Figma, Miro and tldraw.com all require an account before you can share with
named people, and they invite by email. Excalidraw's free mode is option D,
and its paid tier adds accounts. Tools that do what #19 describes (owner,
invitees, roles, removal) use accounts.

## Chosen

**A: hand-built OAuth sign-in with Google and GitHub, plus opaque sessions in
Redis** (user's pick, 2026-12-07). It's the only option that meets every
ideate criterion without a new service or storing secrets we'd have to
protect. Both providers from the start: Google for reach, GitHub because it's
the simplest flow to get working first. The ADR records it.

## References

- MDN, *WebSocket() constructor*: no custom handshake headers.
- Vercel, *Functions → WebSockets*: one instance per socket, closes at max
  duration, keep shared state in Redis. Silent on upgrade headers.
- OWASP Session Management Cheat Sheet; OWASP CSRF Prevention Cheat Sheet.
- RFC 9700 *OAuth 2.0 Security Best Current Practice* §2.1, §2.1.1.
- GitHub Docs, *Authorizing OAuth apps* (supports PKCE `S256`).
- Code: `api/ws.ts` (`parse` → `join`, `validUser`), `client/src/net.ts:26`.
