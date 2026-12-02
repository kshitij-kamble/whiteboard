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
