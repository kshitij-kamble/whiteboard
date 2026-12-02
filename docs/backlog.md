# Backlog

Single source of truth for work items. Managed with `/backlog`; hand edits are fine.
Item format, tags and statuses: `.claude/skills/backlog/SKILL.md`.

<!-- Items go below this line, oldest first. -->

## grid-soft-at-fractional-dpr  <!-- id: b-20261202-001 -->
- **tag:** bug
- **status:** done — grid drawn in device pixels via snapGridLine; verified by pixel readback at DPR 1.25, unit tests at 1, 1.25, 1.5, 2
- **created:** 2026-12-02
- **linked-phase:**
- **issue:** #8
- **title:** Keep grid lines sharp at fractional pixel ratios

At a pixel ratio of 1.25, grid lines drawn by `client/src/render.ts` look
slightly soft. They are snapped to whole CSS pixels plus 0.5 and drawn 1 CSS
pixel wide, which is 1.25 device pixels, so each line straddles pixel
boundaries. Snap the position and width to whole device pixels instead. Found
during canvas-camera (#6).
