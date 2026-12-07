# Acceptance criteria

One section per backlog item: `## <id> — <slug>`, then numbered "User can…" outcomes.
`/arc align` checks every criterion has a home in prep.

Tag a line `@undefined` to record behaviour that is **deliberately unspecified**
(e.g. "what happens when two users drag the same shape at once @undefined").
It documents the gap; it is never a criterion and must not be built to.

For anything touching shared board state, include what a *second* user sees.

<!-- Per-item sections go below this line. -->

## b-20261202-001 — grid-soft-at-fractional-dpr

1. User can view the grid at pixel ratios 1, 1.25, 1.5 and 2 and every line is crisp: each covers whole device pixels.
2. User can pan and zoom and the grid lines stay crisp, with no shimmer between frames.

## b-20261203-001 — eraser-tool

1. User can pick the eraser from the toolbar or with E. The cursor shows that erase mode is on.
2. User can drag the eraser across shapes, and every shape it touches is removed: pen, rectangle, ellipse, arrow and text.
3. User can see which shapes will be erased while dragging, before releasing.
4. User can undo one eraser drag in a single step, which restores every shape that drag removed. Redo removes them again.
5. User can delete selected shapes with a visible Delete button, not only the keyboard.
6. A second user sees erased shapes disappear within about a second.
7. Undo only restores the acting user's erases and never removes a collaborator's newer shapes.
8. After a reload, erased shapes stay gone.
- Erasing part of a pen stroke, splitting it in two. @undefined

## b-20261203-002 — verify-sync-on-vercel

1. User can open one deployed board in two browsers, move and recolour the same shape at once, and both end up showing the same, with both edits kept.
2. User can keep a board open past a socket reconnect (300 s on Vercel) and lose no edit made around it.
3. User can open a board saved before this change and see its shapes.

## b-20261207-001 — rooms-and-invites

1. User can create a named room from a start page and lands on its canvas as the owner.
2. User can invite someone to a room with edit or view-only access.
3. An invited editor can open the room and draw. The owner sees their changes within about 1 s, and the editor sees the owner's.
4. A view-only member sees every change live but can't change the board: the tools are disabled, and the server rejects their ops.
5. Someone who wasn't invited, or was removed, can't open the room or read its shapes, even with the URL.
6. The owner can remove a member. That member's open session loses access without the board breaking for anyone else.
7. User can see "My rooms" (owned and invited) and reopen any of them, including after a reload or on another device.
8. Undo affects only the acting user's changes. A view-only member has nothing to undo.

## b-20261207-002 — display-name

1. User can set a display name from the toolbar.
2. A second user sees the new name on that user's cursor within about 1 s.
3. The name survives a reload, a new sign-in and a second device.

## b-20261207-003 — sign-out-everywhere

1. User can sign out of every device from one tab.
2. Every other tab and device shows "You've been signed out" within about 1 s.
3. Afterwards, no old session cookie can open a board.
