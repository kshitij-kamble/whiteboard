// Shapes: geometry (bounds, hit testing) and drawing. Pure apart from draw*,
// which only touch the context they're given.
//
// Spec: shapes.test.ts.

import type { Point } from "./camera.ts";
import type { Shape } from "../../shared/protocol.ts";

export type Bounds = { x: number; y: number; w: number; h: number };

export const TEXT_LINE_HEIGHT = 1.25;
export const TEXT_FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", sans-serif';

export function newId(): string {
    return crypto.randomUUID();
}

/** Axis-aligned bounds in world units, with w and h never negative. */
export function shapeBounds(s: Shape): Bounds {
    if (s.type === "pen" && s.points && s.points.length >= 2) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (let i = 0; i < s.points.length; i += 2) {
            const px = s.points[i]!, py = s.points[i + 1]!;
            if (px < minX) minX = px;
            if (px > maxX) maxX = px;
            if (py < minY) minY = py;
            if (py > maxY) maxY = py;
        }
        return { x: s.x + minX, y: s.y + minY, w: maxX - minX, h: maxY - minY };
    }
    return {
        x: Math.min(s.x, s.x + s.w),
        y: Math.min(s.y, s.y + s.h),
        w: Math.abs(s.w),
        h: Math.abs(s.h),
    };
}

export function boundsIntersect(a: Bounds, b: Bounds): boolean {
    return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}

/** Distance from p to the segment a–b. */
export function distToSegment(p: Point, ax: number, ay: number, bx: number, by: number): number {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 === 0 ? 0 : ((p.x - ax) * dx + (p.y - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p.x - (ax + t * dx), p.y - (ay + t * dy));
}

/**
 * Whether world point `p` touches the shape. `tolerance` is in world units
 * (the caller converts a fixed number of screen pixels using the zoom).
 *
 * Filled shapes and text hit anywhere inside. Outlined rects and ellipses hit only
 * near their outline, so you can click things drawn inside a frame.
 */
export function hitTest(s: Shape, p: Point, tolerance: number): boolean {
    const tol = tolerance + s.strokeWidth / 2;
    const b = shapeBounds(s);
    if (p.x < b.x - tol || p.x > b.x + b.w + tol || p.y < b.y - tol || p.y > b.y + b.h + tol) return false;

    switch (s.type) {
        case "text":
            return true;
        case "rect": {
            if (s.fill) return true;
            const inner =
                p.x > b.x + tol && p.x < b.x + b.w - tol && p.y > b.y + tol && p.y < b.y + b.h - tol;
            return !inner;
        }
        case "ellipse": {
            const rx = b.w / 2, ry = b.h / 2;
            const cx = b.x + rx, cy = b.y + ry;
            // Normalised distance: 1 on the outline. Tolerance scaled by the smaller radius.
            const d = Math.hypot((p.x - cx) / Math.max(rx, 1e-6), (p.y - cy) / Math.max(ry, 1e-6));
            const band = tol / Math.max(Math.min(rx, ry), 1e-6);
            return s.fill ? d <= 1 + band : Math.abs(d - 1) <= band;
        }
        case "arrow":
            return distToSegment(p, s.x, s.y, s.x + s.w, s.y + s.h) <= tol;
        case "pen": {
            const pts = s.points ?? [];
            if (pts.length === 2) return Math.hypot(p.x - (s.x + pts[0]!), p.y - (s.y + pts[1]!)) <= tol;
            for (let i = 0; i + 3 < pts.length; i += 2) {
                if (distToSegment(p, s.x + pts[i]!, s.y + pts[i + 1]!, s.x + pts[i + 2]!, s.y + pts[i + 3]!) <= tol)
                    return true;
            }
            return false;
        }
    }
}

/** The topmost shape under p, or null. `shapes` must be in paint order (bottom first). */
export function topHit(shapes: readonly Shape[], p: Point, tolerance: number): Shape | null {
    for (let i = shapes.length - 1; i >= 0; i--) {
        if (hitTest(shapes[i]!, p, tolerance)) return shapes[i]!;
    }
    return null;
}

/**
 * Every shape that the segment a→b touches, in paint order. For the eraser: a and b are
 * consecutive pointer positions, so a fast drag still catches shapes between two events.
 *
 * Samples the segment every `tolerance` world units and hit-tests each sample. Any point
 * on the segment is then within tolerance/2 of a sample, so nothing it crosses is skipped.
 * The sample count is screen distance / hit pixels, so it stays small at any zoom.
 */
export function shapesAlongPath(shapes: readonly Shape[], a: Point, b: Point, tolerance: number): Shape[] {
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / Math.max(tolerance, 1e-6)));
    const hit: Shape[] = [];
    for (const s of shapes) {
        for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            if (hitTest(s, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, tolerance)) {
                hit.push(s);
                break;
            }
        }
    }
    return hit;
}

/** The same shape moved by (dx, dy) world units. */
export function moveShape(s: Shape, dx: number, dy: number): Shape {
    return { ...s, x: s.x + dx, y: s.y + dy };
}

/** Width and height of a text block, for hit testing and selection. */
export function measureText(ctx: CanvasRenderingContext2D, text: string, fontSize: number): { w: number; h: number } {
    ctx.save();
    ctx.font = `${fontSize}px ${TEXT_FONT_FAMILY}`;
    const lines = text.split("\n");
    let w = 0;
    for (const line of lines) w = Math.max(w, ctx.measureText(line).width);
    ctx.restore();
    return { w: Math.max(w, fontSize / 2), h: lines.length * fontSize * TEXT_LINE_HEIGHT };
}

/** A fill colour from a stroke colour: same hue, mostly transparent. */
export function fillOf(stroke: string): string {
    return /^#[0-9a-f]{6}$/i.test(stroke) ? `${stroke}33` : stroke;
}

/** Draw a shape. Expects the context already in world coordinates. */
export function drawShape(ctx: CanvasRenderingContext2D, s: Shape): void {
    ctx.strokeStyle = s.stroke;
    ctx.fillStyle = s.fill ? fillOf(s.stroke) : s.stroke;
    ctx.lineWidth = s.strokeWidth;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    switch (s.type) {
        case "rect": {
            const b = shapeBounds(s);
            if (s.fill) ctx.fillRect(b.x, b.y, b.w, b.h);
            ctx.strokeRect(b.x, b.y, b.w, b.h);
            break;
        }
        case "ellipse": {
            const b = shapeBounds(s);
            ctx.beginPath();
            ctx.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, 0, 0, Math.PI * 2);
            if (s.fill) ctx.fill();
            ctx.stroke();
            break;
        }
        case "arrow": {
            const x2 = s.x + s.w, y2 = s.y + s.h;
            const angle = Math.atan2(s.h, s.w);
            const head = Math.max(10, s.strokeWidth * 4);
            ctx.beginPath();
            ctx.moveTo(s.x, s.y);
            ctx.lineTo(x2, y2);
            ctx.moveTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
            ctx.lineTo(x2, y2);
            ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
            ctx.stroke();
            break;
        }
        case "pen": {
            const pts = s.points ?? [];
            if (pts.length < 2) break;
            if (pts.length === 2) {
                ctx.beginPath();
                ctx.arc(s.x + pts[0]!, s.y + pts[1]!, s.strokeWidth / 2, 0, Math.PI * 2);
                ctx.fillStyle = s.stroke;
                ctx.fill();
                break;
            }
            // Quadratic curves through the midpoints: smooths the polyline without extra points.
            ctx.beginPath();
            ctx.moveTo(s.x + pts[0]!, s.y + pts[1]!);
            for (let i = 2; i + 3 < pts.length; i += 2) {
                const mx = (pts[i]! + pts[i + 2]!) / 2, my = (pts[i + 1]! + pts[i + 3]!) / 2;
                ctx.quadraticCurveTo(s.x + pts[i]!, s.y + pts[i + 1]!, s.x + mx, s.y + my);
            }
            ctx.lineTo(s.x + pts[pts.length - 2]!, s.y + pts[pts.length - 1]!);
            ctx.stroke();
            break;
        }
        case "text": {
            const size = s.fontSize ?? 24;
            ctx.font = `${size}px ${TEXT_FONT_FAMILY}`;
            ctx.textBaseline = "top";
            ctx.fillStyle = s.stroke;
            const lines = (s.text ?? "").split("\n");
            lines.forEach((line, i) => ctx.fillText(line, s.x, s.y + i * size * TEXT_LINE_HEIGHT));
            break;
        }
    }
}
