---
topic: identity
started: 2026-12-07
updated: 2026-12-07
backlog:
issue: 21
status: implement
---

# identity

Nothing on the server knows who a person is: a board is reachable by anyone holding its `?b=` link, and every connection is anonymous. Rooms (#19) need owners, invitees and per-person access, and a "My rooms" list, all of which need a stable notion of a user that the sync server can check on every connection. This arc decides what a user is (real accounts, anonymous per-browser identity, signed tokens, or something else), how the server verifies it over HTTP and WebSocket, and how it survives a reload or a second device. The choice is hard to reverse, so it gets an ADR. Rooms are out of scope here; this arc only establishes identity.
