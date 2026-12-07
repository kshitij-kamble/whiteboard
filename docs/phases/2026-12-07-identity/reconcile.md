# Reconcile — identity

_Entered 2026-12-07._

## Against ideate's criteria

| # | Criterion | Outcome |
|---|---|---|
| 1 | One identity across reload, browser restart and a second device | **Met.** Checked by hand on production, including a second device. |
| 2 | Every request and socket tied to an identity the server checked | **Met.** `join` no longer carries `user`. A test sends a fake one and `from` is still the session's uid. |
| 3 | A stranger gets nothing | **Met.** `4401` before `join` is read, and a foreign `Origin` gets `1008`. Tested on memory and two Redis instances. |
| 4 | Turned away mid-session → a screen that explains it | **Met** for sign-out: other tabs show "You've been signed out", including across Vercel instances. Expiry is noticed only at the next reconnect (≤300 s), which align accepted (A4). |
| 5 | Existing boards stay reachable | **Met** for now: any signed-in user can open any `?b=` board. Who owns old boards is left to rooms (#19). |

**Not checked by hand:** two *different* people on one board. Two users
syncing is covered by `server/sync.test.ts`. The rooms arc needs two
accounts anyway, so its manual checks pick this up.

## Where we followed the plan

The brainstorm choice (A: hand-built OAuth, opaque sessions in Redis, no auth
library) shipped as ADR 0005 describes. The prep skeleton was filled in
without going back to prep: routes, stores, close codes, revocation over
`wb:revoke`, the turned-away screens, the cookie attributes and the same-origin
check.

## Where we diverted (all justified in implement.md)

- **Google deferred** (prep, before implement). Google Cloud requires
  2-Step Verification first. The provider is written and tested with a fake,
  and turns on when its keys are set.
- **The spike removed the ticket fallback.** The upgrade on Vercel carries
  cookies.
- **GitHub scope `user:email` only.** The docs show `/user` needs no scope.
- **`snapshot.you` and `wb:usess` dropped.** `/api/me` already gives the
  client's identity. `wb:usess` only served "sign out everywhere", which is now
  #24.
- **`__route` rewrite parameter.** It isn't documented whether a rewritten
  function sees the original path, so the path is passed along.
- **Renaming yourself removed.** Brought back as #23.

None of these changed a contract another layer depends on, so prep held.

## Rules and ADRs

- No new ADR. ADR 0005 already covers the decision, and the departures are
  details below it.
- No new rule. A possible one: *spike undocumented platform behaviour on a
  preview deploy before designing around it*. This is the second time
  (#16, then §0 here). Wait for a third before writing it down.

## Punted → backlog

- `b-20261207-002` Choose a display name (#23)
- `b-20261207-003` Sign out of every device (#24)
- `b-20261207-004` Rate-limit sign-in routes (#25)
- Not added: Google sign-in needs only keys once 2-Step Verification is on.
  Linking Google and GitHub to one user waits until Google is live.

## Stories

- Captured: the cookie-on-upgrade spike (`docs/career/`, private).
- Still available: hand-built OAuth + PKCE without a library; revocation
  across serverless instances through Redis pub/sub.

## Definition of done

There's no backlog id, so only the arc's own checks apply. All pass:
114 tests with Redis (0 skipped), the build, and the manual checks on
localhost and production.

## Next

Rooms and invites (#19) can leave ideate. ADR 0005 is accepted, and
`4403` / `CLOSE_NO_ACCESS` are reserved for it.
