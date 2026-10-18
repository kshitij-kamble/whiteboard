---
topic: canvas-camera
started: 2026-10-15
updated: 2026-10-15
backlog:
issue: 6
status: brainstorm
---

# canvas-camera

The board needs an endless drawing surface that a person can pan and zoom
smoothly, and that stays sharp on any screen. Every later layer (shapes, hit
testing, tools, sync) places things in world coordinates. Each of them needs
one trusted way to convert between world and screen. Right now there is
nothing: no page, no canvas, no coordinate system.
