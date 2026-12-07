# Ideate — identity

_Entered 2026-12-07._

## Problem

The server can't tell one person from another. Every connection is anonymous,
and a board belongs to whoever holds its `?b=` link. So there is no way to
work on different boards with different people. A board shared with one group
is open to anyone the link reaches, and nobody can be kept out or removed.
Rooms (#19) need to say "these people may edit, these may only view, everyone
else is out". That needs a stable answer to *who is this?* on every request
and every live connection.

## For whom

- **Room members:** anyone the room's owner invited. The site is public on
  the internet, so everyone else who finds the URL must be treated as a
  stranger and kept out.
- **The owner:** needs to point at a specific person when inviting or removing
  them, so a user has to be something the owner can name.

## Success looks like

1. A person has one identity that stays the same across a reload, a closed
   browser and a second device (laptop and phone show the same rooms).
2. Every request and every live board connection is tied to an identity the
   server has checked, not one the client merely claims.
3. A stranger with no identity, or one without access, gets nothing from the
   board: not its contents, not its edits.
4. When a person is turned away (never signed in, sign-in expired, access
   removed), they see a simple screen saying what happened and what they can
   do next, not a blank or broken board. This holds when it happens in the
   middle of a live session.
5. Boards that exist today stay reachable (how they map to owners is decided
   in the rooms arc).

## If we don't

There are no rooms, no owners and no invites. Every board stays open to
anyone with its link. Working on separate boards with separate groups only
works as long as nobody shares a link further.

## What other people on the board experience

- Members who are still allowed carry on uninterrupted when someone else is
  turned away.
- The person turned away sees the explanation screen (criterion 4). Their
  in-flight edits are not applied.

## Out of scope

Rooms, invites, roles and the "My rooms" list belong to #19. This arc only
establishes who a user is and how the server checks it.

## Open

- Criterion 1 (same identity on any device) is the recommended default:
  invites name a person, not a browser, and an identity tied to one browser
  is lost when its storage is cleared. Confirm or relax it before brainstorm.
