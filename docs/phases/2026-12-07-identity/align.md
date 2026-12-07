# Align — identity

_Entered 2026-12-07._

## Every "how" from brainstorm has a home in prep

| Brainstorm / ADR 0005 | Prep |
|---|---|
| Hand-built code flow, `state` + PKCE `S256`, exact redirect URI | §2 routes, §3 providers, §6 tests |
| Our own user record, `provider:subject` → uid | §1 `wb:user`, `wb:login` |
| Opaque token, only its hash stored, idle + absolute expiry | §1 `wb:sess`, lifetimes |
| `__Host-sid`, `Secure`, `HttpOnly`, `SameSite=Lax` | §2 callback, §4 (patched A3) |
| Socket checks session + Origin, server stamps identity | §4 |
| Close codes 4401/4403, explanation screen, no reconnect | §4, §5 |
| Revocation reaches every instance | §4 `wb:revoke` |
| Cookie on upgrade (unverified in brainstorm) | §0, verified on Vercel |

## Ideate criteria

1. Same identity across reload, browser restart, second device: the cookie
   plus `wb:login:github:<id>` → one uid. Manual check in §6.
2. Checked by the server, not claimed: §4. A test sends a fake `user` in `join`.
3. Strangers get nothing: `4401` before `join` is read. Covered by tests.
4. Turned away mid-session → screen: `4401` on revoke, §5 screen. Tested.
   Expiry is only noticed at the next reconnect (A4).
5. Existing boards reachable: any signed-in user can open any `?b=` id in this arc.

There's no backlog id, so there are no acceptance criteria to check.

## Patches applied to prep

- **A1. One server for HTTP and sockets.** In prep, auth lived in a separate
  function from `api/ws.ts`. That meant two Redis clients and, in dev, two
  memory stores that couldn't see each other's sessions. Now `api/ws.ts`'s
  `http.Server` routes plain requests too.
- **A2. Origin check against `Host`, not `PUBLIC_ORIGIN`.** Comparing with
  `PUBLIC_ORIGIN` would close every socket on preview deploys, which don't set
  it. Same-origin is what blocks cross-site WebSocket hijacking anyway.
- **A3. Cookie name per origin.** `__Host-` requires `Secure`, and dev runs on
  plain http. Check whether Chrome allows it on localhost, and fall back to `sid`.
- **A4. Limits accepted:** expiry is noticed only at reconnect, and old client
  tabs loop until reloaded after deploy. Both are written in §4.
- **A5. Manual checks run on localhost and production.** Preview deploys can't
  sign in.
- **Google deferred:** the provider is only offered when its keys exist.

## Boundaries that could bite

- **Concurrent edits, offline:** unchanged. Identity only replaces who `from` is.
- **Test churn:** every existing sync test needs a signed-in socket (helper in §6).
- **Rooms next:** `4403` and `CLOSE_NO_ACCESS` are reserved but unused, so
  rooms can add access checks without changing the protocol again.

## Verdict

**Green light.** The patches are small and already in `prep.md`.
