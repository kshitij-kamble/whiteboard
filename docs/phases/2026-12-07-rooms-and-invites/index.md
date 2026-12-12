---
topic: rooms-and-invites
started: 2026-12-07
updated: 2026-12-12
backlog: b-20261207-001
status: implement
---

# rooms-and-invites

Today anyone holding a board's `?b=` link can edit it, and opening the site
silently creates a new board, so there is no ownership and no way to keep
someone out. Rooms add both: a user creates a named room and owns it, invites
others with edit or view-only access, can remove them, and only invited people
get in. Each user sees a "My rooms" list. This needs a notion of who a user is,
which is a hard-to-reverse choice (ADR). Existing boards must stay reachable.

**Depends on:** the [identity](../2026-12-07-identity/index.md) arc (#21).
Rooms stay in ideate until identity has an accepted ADR. *(Met 2026-12-09:
identity is done, ADR 0005 accepted.)*
