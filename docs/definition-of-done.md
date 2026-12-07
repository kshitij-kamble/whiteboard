# Definition of done

`/backlog done <id>` and `/arc reconcile` check the universal gates below **plus**
the item's own section. An unmet gate blocks `done`.

## Universal gates

- [ ] Every acceptance criterion for the item is met (`docs/acceptance-criteria.md`).
- [ ] Tests for the change exist and pass; build, lint and typecheck are clean.
- [ ] No new errors or warnings in the browser console.
- [ ] If it changes shared board state: verified with two clients at once, and after a reload.
- [ ] If it adds a board operation: undo and redo work, and only affect the acting user's changes.
- [ ] If it changes the saved board format: existing boards still load (migration in place).
- [ ] Linked arc's `reconcile.md` is filled in; punted work is in the backlog.

<!-- Per-item sections go below this line: ## <id> — <slug>  (`<tag>`) -->

## b-20261202-001 — grid-soft-at-fractional-dpr  (`bug`)

- [x] Unit test for the snapping function at pixel ratios 1, 1.25, 1.5 and 2.
- [x] Checked by eye with a device-pixel magnifier (the "Pointer to Pixel" explainer or DevTools). Done as a pixel readback in Chrome at DPR 1.25: every line 1 device px, no soft greys.

## b-20261203-001 — eraser-tool  (`feature`)

- [ ] Unit tests for the hit test: an eraser path against each shape type, including thin pen strokes and arrows at different zoom levels.
- [ ] Unit test showing one drag produces a single undo entry.
- [ ] Two-browser check: erase in one, it disappears in the other, and it stays gone after a reload.

## b-20261207-001 — rooms-and-invites  (`feature`)

- [ ] ADR for identity and room access (accounts vs invite tokens, where membership lives).
- [ ] Server tests: a non-member's join is refused, and a view-only member's ops are refused, on both the memory and Redis stores.
- [ ] Two-browser check with an owner plus an editor plus a viewer, and after a reload.
- [ ] Removed member's live socket is cut off (tested).
- [ ] Existing `?b=` boards: what happens to them is decided and documented (for example, they become rooms with no owner, or are claimed by whoever opens them first).
- [ ] No secrets in the public repo; invite links/tokens can't be guessed.

## b-20261207-002 — display-name  (`feature`)

- [ ] Server test: a new sign-in doesn't overwrite a chosen name.
- [ ] Two-browser check: the name changes on the other user's view of the cursor, and stays after a reload.

## b-20261207-003 — sign-out-everywhere  (`feature`)

- [ ] Tests on the memory and Redis stores: every session of the user is deleted and every one of their sockets closes with 4401.
- [ ] Check by hand on production with two devices.
