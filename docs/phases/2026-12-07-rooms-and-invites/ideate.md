# Ideate — rooms-and-invites

_Entered 2026-12-07._

Unblocked 2026-12-09: identity (#21) is done and ADR 0005 is accepted. Every
socket now carries a user the server has checked.

## The problem

Right now a board is just an id in the URL. Any signed-in user who has the id
can read and edit everything on it. Opening the site without `?b=` silently
makes a new board that nobody owns. So nobody can:

- **keep a board private.** The link is the only lock, and links get forwarded.
- **share a board for reading only.** A demo, a review or a teacher's board all
  hand out edit access along with the link.
- **take access back.** Once someone has the link, nothing revokes it.
- **find their boards again** on another device without the URL.

## For whom

| Who | Wants |
|---|---|
| **Owner**: makes the room | Decides who gets in and at what level, and can take that back. |
| **Editor**: invited to edit | Opens the room from any device and draws live with the others. |
| **Viewer**: invited to watch | Sees every change live and can't change anything by accident. |
| **Outsider**: not invited, or removed | Gets nothing: no shapes, no names, not even a sign that the room exists. |

## What the other people on the board experience

- An editor joins: the others see their changes live, as they do today.
- A viewer joins: nothing on the board changes. They only receive.
- A member is removed while connected: **their** tab loses access and says so.
  Nobody else notices anything, and their shapes stay where they are.
- A viewer tries to draw (tampered client): the server refuses the op, and no
  other client ever sees it.

## Success looks like

Acceptance criteria 1–8 for `b-20261207-001` in `docs/acceptance-criteria.md`.
In one line: **the server, not the URL, decides who can read and who can
write, and the owner controls it.**

## If we don't

The whiteboard stays a toy for one trusted group. Every board is open to any
signed-in user who has the link, so you can't use it for anything private, and
read-only sharing can't exist.

## Out of scope (for this feature)

- Public "anyone with the link" rooms
- Transferring ownership, co-owners, deleting or renaming rooms
- Teams and organizations
- Email or push notifications about invites
- Display names (#23). Members are shown by their GitHub login until then.

## Product decisions (2026-12-09)

1. **Boards made before rooms: the first person to open one claims it.** The
   first signed-in user to open an ownerless `?b=` board becomes its owner, and
   it becomes a private room. Rejected: leaving old boards open as legacy (two
   access models side by side), and a read-only archive.
   *Known risk:* a stranger who has the link could claim the board first. We
   accept that, because old links were only ever shared with trusted people.
2. **Invites go out as links.** The owner makes a link that carries a role
   (edit or view). Whoever signs in and opens it becomes a member. It works
   even if the invitee has never signed in. Rejected for now: inviting by
   GitHub login (you'd need the exact login, and it ties invites to one
   provider). Expiry, single use vs many uses, and revoking a link are left to
   brainstorm.

## Slices (agreed 2026-12-09)

| # | Slice | AC covered |
|---|---|---|
| 1 | **Private room.** Create a named room from a start page, land on it as owner, see it in "My rooms". Nobody else can open it. | 1, 5, 7 (owned) |
| 2 | **Invite an editor.** Owner invites someone. They see the room in "My rooms" and draw live with the owner. | 2 (edit), 3, 7 (invited) |
| 3 | **View-only.** Invite as viewer. Tools are disabled and the server rejects ops. Undo has nothing to act on. | 2 (view), 4, 8 |
| 4 | **Remove a member.** Their open session is cut off and nobody else is affected. | 6 |

This arc runs brainstorm for the whole feature: room model, access check and
invite mechanism. Each slice then gets its own prep → reconcile.
