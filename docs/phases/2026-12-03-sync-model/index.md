---
topic: sync-model
started: 2026-12-03
updated: 2026-12-03
backlog:
issue: 15
status: brainstorm
---

# sync-model

Several people can edit one board. Each change is broadcast as a whole shape
("put shape X") and the server keeps the latest copy. Nothing decides what
happens when two people's edits meet: the same shape changed at once, an undo
landing on someone else's newer edit, edits made while disconnected, or
messages arriving in different orders on different clients. Until we see how
this naive sync actually fails, we can't choose a sync model or storage with
reasons. This arc breaks it on purpose, records each failure, compares sync
models in an ADR, and builds the chosen one by hand.
