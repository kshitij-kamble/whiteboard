# Ideate — sync-model

_Entered 2026-12-03._

## Problem

The board is shared, but nothing defines what "the board" is when two people
change it at once. Today every client sends whole shapes ("here is shape X,
all of it") and every client, and the server, simply keeps the last copy it
received. Nobody decides an order, so each place can end up with a different
"last copy". Undo works by writing old copies back, which can overwrite
other people's later work. Reconnecting replays old copies the same way.

So the problem is not "make sync faster" or "add a library". It's that the
board has **no single agreed history**, and **no rule for what a change
means** when it meets someone else's change.

## Why now

Shapes, tools, undo and a naive broadcast sync all work for one person, and
mostly for two people who take turns (the `layers-in-order` rule). The
naive layer exists so it can be broken. It is also the core of what this
project is meant to teach: what a sync model actually has to guarantee.

## Who it's for

- **The learner.** The first real distributed-systems problem in the project:
  ordering, convergence, intent, offline.
- **People on a shared board.** Mostly they edit different things. The cases
  that matter are the rare ones where they don't, and the very common one where
  a connection drops for a few seconds (on Vercel, every socket closes after
  300 s).

## What the other people on the board experience

Each person sees their own edits **immediately**, with no round trip. Other
people's edits appear within about a second. When edits really clash, the
result may not please both people, but:

- everyone ends up seeing **the same board**, and a reload shows that board too;
- a change you didn't touch is never undone by someone else's unrelated change;
- your undo takes back **your** change and nothing anyone did after it.

## Success looks like

1. **Convergence.** After everyone stops editing and messages arrive, every
   client and a fresh reload show the same board. Always, whatever the timing.
2. **Independent edits both survive.** One person moves a shape while another
   recolours it: the shape ends up moved *and* recoloured.
3. **A real clash has one predictable winner.** Two people move the same shape:
   one position wins, the same on every screen.
4. **Delete versus edit is decided by a rule**, and every client applies the
   same one. No shape is "deleted for me but alive for you".
5. **Undo is per person.** Undo reverts only what you changed, and doesn't
   overwrite a property someone else has changed since.
6. **Reconnect is invisible.** Edits made while the connection was down reach
   the board once, and no other edit is lost or applied twice.
7. **Local edits stay instant.** Nothing waits on the server before it draws.
8. **Both server setups behave the same.** The single Node process (local dev)
   and several Vercel instances sharing Redis give the same results.
9. Every failure found while breaking the naive sync is written down, and an
   automated multi-client test shows each one fixed.
10. The user can explain, from the failures, why the chosen model needs each
    of its parts.

## What if we don't

Every new feature makes the clashes more likely: more tools, more people,
longer sessions. Boards drift apart without anyone noticing, until a reload
"loses" work. Every later layer (persistence, presence, performance) would be
built on top of a board that has no single truth.

## Learning goals

- Why "last write wins" needs a definition of *last*, and who defines it.
- Convergence versus intent: everyone agreeing isn't the same as everyone
  being happy.
- Optimistic local edits, acknowledgements, and rebasing local changes on top
  of the server's order.
- Granularity: whole object versus per property.
- Deletes as tombstones, and why "delete wins" or "edit wins" has to be chosen.
- Undo in a multi-user document.
- Idempotence and exactly-once on reconnect.
- Ordering across several server instances.

## Out of scope

- Merging two people's typing inside one text box character by character.
  Text stays a single value; the last edit wins.
- Erasing or merging parts of a pen stroke.
- Peer-to-peer sync, or offline for hours with no server.
- Permissions, history browsing, and board versions.
- Storage beyond what sync needs (where boards live long-term is the
  persistence arc).
