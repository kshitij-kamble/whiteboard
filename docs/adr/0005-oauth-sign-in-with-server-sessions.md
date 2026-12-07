# 0005. Identify users by hand-built OAuth sign-in with server sessions in Redis

- Status: accepted
- Date: 2026-12-07
- Supersedes: —
- Superseded-by: —

## Context

The server has no idea who anyone is. The client names itself in `join`
(`user: {id, name, color}`) and `api/ws.ts` believes it. Any board id is open
to whoever has it. Rooms (#19) need owners, invitees, roles and removal, so
they need a person the server has verified on every request and every live
socket. Arc `2026-12-07-identity` (ideate) asked for one identity per person
that is the same on every device, checked by the server, with strangers getting
nothing, and a clear screen for anyone turned away mid-session.

Alternatives (arc brainstorm):

- **Email magic link:** needs an email-sending service, and every sign-in
  waits on an inbox.
- **Username and password:** we would store password hashes and own the breach
  risk. Without email, a forgotten password loses the account.
- **No accounts, the link is the key:** the owner could only name or remove a
  link, never a person, and clearing storage loses every room. It fails ideate.
- **Hosted auth (Clerk, Auth0, Supabase Auth):** a third-party account and
  pricing tier, and JWTs we could only revoke through their API. It buys little
  at this size.

The constraints are Vercel Functions (sockets closed at `maxDuration`, any
instance), Upstash Redis already in place (ADR 0004), and a browser
`WebSocket` that can't send custom headers.

## Decision

- **Sign-in:** "Sign in with Google" and "Sign in with GitHub" use the OAuth 2.0
  authorization-code flow, built by hand with `fetch` and `node:crypto` and no
  auth library. Each flow uses a one-time `state`, PKCE `S256` and an exact
  redirect URI (RFC 9700 §2.1).
- **Users:** our own user record with its own random id. Separate keys map
  `provider:subject` → user id, so a second provider can link to the same person
  later. We store display name, avatar and verified email (needed to invite by
  email).
- **Sessions:** an opaque random token of at least 256 bits. The cookie is
  `__Host-sid` (`Secure`, `HttpOnly`, `Path=/`, `SameSite=Lax`), and Redis keeps
  only its SHA-256 hash, mapped to the user id. A sliding idle expiry plus an
  absolute cap (numbers set in prep). Sign-out and revocation delete the key. No
  JWTs.
- **Live sockets:** identity is checked at connect time (session plus `Origin`
  check). The server stamps `from` and `user.id` from the session and ignores
  what the client claims. Turning someone away closes the socket with an app
  close code (4401 not signed in, 4403 no access), and the client shows an
  explanation screen instead of reconnecting. Revoking a session reaches every
  instance through Redis pub/sub.

## Consequences

- **Easier:** rooms can say "this person" with confidence. Revocation takes
  effect at once. No passwords, no email service, no new dependencies.
- **Harder:** each environment (localhost, preview, production) needs its own
  registered callback URL and client secret per provider. Users need a Google or
  GitHub account. Two providers return two user-info shapes to normalize.
- **Open, checked in prep:** whether a Vercel Function sees the upgrade
  request's `Cookie` header. If not, a cookie-authenticated `POST
  /api/ws-ticket` hands out a single-use, 30-second ticket for the socket URL.
- **To reverse:** the user record and session layer stay the same if the
  sign-in method changes later. Magic link or hosted auth would only replace how
  a user record is found. Dropping accounts entirely would undo rooms.
