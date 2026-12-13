// Tools: what a left-button drag on the board does.
//
// Panning (Space + drag, middle button) is input.ts. Its pointerdown listener is
// added first and calls preventDefault when it starts a pan, so tools skip any
// pointerdown that is already defaultPrevented.

import { screenToWorld, type Camera, type Point } from "./camera.ts";
import type { Doc } from "./doc.ts";
import {
    boundsIntersect,
    measureText,
    newId,
    shapeBounds,
    shapesAlongPath,
    topHit,
    TEXT_FONT_FAMILY,
    TEXT_LINE_HEIGHT,
    type Bounds,
} from "./shapes.ts";
import type { Shape } from "../../shared/protocol.ts";

export type ToolName = "select" | "pen" | "rect" | "ellipse" | "arrow" | "text" | "eraser";

export type Style = {
    stroke: string;
    strokeWidth: number;
    fill: boolean;
    fontSize: number;
};

/** State the renderer reads. Mutated in place by the tools. */
export type ToolState = {
    selection: Set<string>;
    marquee: Bounds | null;
    /** A text shape hidden while its editor is open. */
    editing: string | null;
    /** Shapes the eraser has touched in the current drag; drawn faded, deleted on release. */
    erasing: Set<string>;
};

export type ToolDeps = {
    canvas: HTMLCanvasElement;
    camera(): Camera;
    doc: Doc;
    tool(): ToolName;
    style(): Style;
    state: ToolState;
    invalidate(): void;
    /** Pointer position in world units, for presence. */
    onPointer(world: Point): void;
    /** After drawing a shape, go back to the select tool? (Keeps pen and shapes sticky; text returns.) */
    onTextDone(): void;
    /** False for a viewer: no gesture starts, so nothing is previewed or committed. */
    canEdit(): boolean;
};

/** Hit tolerance in screen pixels. */
const HIT_PX = 6;
/** Shapes smaller than this on screen, in both directions, are discarded as accidental clicks. */
const MIN_DRAW_PX = 3;

function nextZ(doc: Doc): number {
    const all = doc.ordered();
    return all.length ? all[all.length - 1]!.z + 1 : 0;
}

export function attachTools(deps: ToolDeps): { editText(shape: Shape): void } {
    const { canvas, doc, state } = deps;

    const toWorld = (event: { clientX: number; clientY: number }): Point => {
        const rect = canvas.getBoundingClientRect();
        return screenToWorld(deps.camera(), { x: event.clientX - rect.left, y: event.clientY - rect.top });
    };

    type Gesture =
        | { kind: "draw"; pointerId: number; start: Point; shape: Shape }
        | { kind: "move"; pointerId: number; start: Point; originals: Map<string, Shape>; moved: boolean }
        | { kind: "marquee"; pointerId: number; start: Point; base: Set<string> }
        | { kind: "erase"; pointerId: number; last: Point };

    let gesture: Gesture | null = null;

    // ------------------------------------------------------------ text editing

    let editor: HTMLTextAreaElement | null = null;

    const closeEditor = (save: boolean) => {
        if (!editor) return;
        const el = editor;
        editor = null;
        const id = el.dataset.id!;
        const existing = doc.get(id);
        const text = el.value.replace(/\s+$/, "");
        el.remove();
        state.editing = null;
        if (save) {
            if (!text) {
                if (existing) doc.commit([], [id]);
            } else {
                const fontSize = Number(el.dataset.fontSize);
                const size = measureText(canvas.getContext("2d")!, text, fontSize);
                const base: Shape = existing ?? {
                    id,
                    type: "text",
                    x: Number(el.dataset.x),
                    y: Number(el.dataset.y),
                    w: 0,
                    h: 0,
                    stroke: deps.style().stroke,
                    fill: false,
                    strokeWidth: 1,
                    fontSize,
                    z: nextZ(doc),
                };
                doc.commit([{ ...base, text, w: size.w, h: size.h }], []);
                state.selection = new Set([id]);
            }
        }
        deps.invalidate();
        deps.onTextDone();
    };

    const openEditor = (at: Point, existing: Shape | null) => {
        closeEditor(true);
        const camera = deps.camera();
        const fontSize = existing?.fontSize ?? deps.style().fontSize;
        const id = existing?.id ?? newId();
        const pos = existing ? { x: existing.x, y: existing.y } : at;
        const rect = canvas.getBoundingClientRect();

        const el = document.createElement("textarea");
        el.className = "text-editor";
        el.dataset.id = id;
        el.dataset.x = String(pos.x);
        el.dataset.y = String(pos.y);
        el.dataset.fontSize = String(fontSize);
        el.value = existing?.text ?? "";
        el.spellcheck = false;
        Object.assign(el.style, {
            left: `${rect.left + (pos.x - camera.x) * camera.zoom}px`,
            top: `${rect.top + (pos.y - camera.y) * camera.zoom}px`,
            font: `${fontSize * camera.zoom}px ${TEXT_FONT_FAMILY}`,
            lineHeight: String(TEXT_LINE_HEIGHT),
            color: existing?.stroke ?? deps.style().stroke,
        });
        const autosize = () => {
            el.style.width = "1px";
            el.style.height = "1px";
            el.style.width = `${el.scrollWidth + fontSize * camera.zoom}px`;
            el.style.height = `${el.scrollHeight}px`;
        };
        el.addEventListener("input", autosize);
        el.addEventListener("keydown", (e) => {
            e.stopPropagation(); // keep tool shortcuts and Delete away from the board
            if (e.key === "Escape") closeEditor(true);
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) closeEditor(true);
        });
        el.addEventListener("blur", () => closeEditor(true));
        document.body.append(el);
        editor = el;
        state.editing = existing ? id : null;
        autosize();
        // Focus after the pointerdown that opened it has finished, or the canvas takes focus back.
        requestAnimationFrame(() => el.focus());
        deps.invalidate();
    };

    /**
     * Each dragged shape as it is now, placed (dx, dy) from where the drag began.
     * Built from the current shape, not the copy taken at the start, so a recolour
     * someone makes mid-drag isn't written back over. Shapes deleted meanwhile drop out.
     */
    const movedFrom = (originals: Map<string, Shape>, dx: number, dy: number): Shape[] => {
        const out: Shape[] = [];
        for (const [id, o] of originals) {
            const cur = doc.get(id);
            if (cur) out.push({ ...cur, x: o.x + dx, y: o.y + dy });
        }
        return out;
    };

    // ------------------------------------------------------------ eraser

    const markErased = (a: Point, b: Point) => {
        let added = false;
        for (const s of shapesAlongPath(doc.ordered(), a, b, HIT_PX / deps.camera().zoom)) {
            if (state.erasing.has(s.id)) continue;
            state.erasing.add(s.id);
            added = true;
        }
        if (added) deps.invalidate();
    };

    // ------------------------------------------------------------ pointer handlers

    const onPointerDown = (event: PointerEvent) => {
        if (event.defaultPrevented || event.button !== 0 || gesture || !deps.canEdit()) return;
        const p = toWorld(event);
        const camera = deps.camera();
        const tool = deps.tool();
        const style = deps.style();

        if (editor) {
            closeEditor(true);
            if (tool === "text") return;
        }

        if (tool === "text") {
            event.preventDefault();
            const hit = topHit(doc.ordered(), p, HIT_PX / camera.zoom);
            openEditor(p, hit?.type === "text" ? hit : null);
            return;
        }

        canvas.setPointerCapture(event.pointerId);

        if (tool === "eraser") {
            // Mark now, delete on release: one undo step and one message for the whole drag,
            // and a remote client never sees half an erase.
            state.erasing.clear();
            gesture = { kind: "erase", pointerId: event.pointerId, last: p };
            markErased(p, p);
            return;
        }

        if (tool === "select") {
            const hit = topHit(doc.ordered(), p, HIT_PX / camera.zoom);
            if (hit) {
                if (event.shiftKey) {
                    if (state.selection.has(hit.id)) state.selection.delete(hit.id);
                    else state.selection.add(hit.id);
                } else if (!state.selection.has(hit.id)) {
                    state.selection = new Set([hit.id]);
                }
                const originals = new Map<string, Shape>();
                for (const id of state.selection) {
                    const s = doc.get(id);
                    if (s) originals.set(id, s);
                }
                gesture = { kind: "move", pointerId: event.pointerId, start: p, originals, moved: false };
            } else {
                const base = event.shiftKey ? new Set(state.selection) : new Set<string>();
                state.selection = new Set(base);
                gesture = { kind: "marquee", pointerId: event.pointerId, start: p, base };
                state.marquee = { x: p.x, y: p.y, w: 0, h: 0 };
            }
            deps.invalidate();
            return;
        }

        state.selection.clear();
        const shape: Shape = {
            id: newId(),
            type: tool,
            x: p.x,
            y: p.y,
            w: 0,
            h: 0,
            ...(tool === "pen" ? { points: [0, 0] } : {}),
            stroke: style.stroke,
            fill: tool === "rect" || tool === "ellipse" ? style.fill : false,
            strokeWidth: style.strokeWidth,
            z: nextZ(doc),
        };
        gesture = { kind: "draw", pointerId: event.pointerId, start: p, shape };
        if (tool === "pen") doc.preview([shape]);
    };

    const onPointerMove = (event: PointerEvent) => {
        const p = toWorld(event);
        deps.onPointer(p);
        if (!gesture || event.pointerId !== gesture.pointerId) return;
        const zoom = deps.camera().zoom;

        if (gesture.kind === "draw") {
            const s = gesture.shape;
            if (s.type === "pen") {
                const pts = s.points!;
                const lx = s.x + pts[pts.length - 2]!, ly = s.y + pts[pts.length - 1]!;
                // Skip points closer than ~1.5 screen px: they add size, not detail.
                if (Math.hypot(p.x - lx, p.y - ly) * zoom < 1.5) return;
                gesture.shape = { ...s, points: [...pts, p.x - s.x, p.y - s.y] };
            } else {
                let w = p.x - gesture.start.x, h = p.y - gesture.start.y;
                if (event.shiftKey && s.type !== "arrow") {
                    const side = Math.max(Math.abs(w), Math.abs(h));
                    w = Math.sign(w || 1) * side;
                    h = Math.sign(h || 1) * side;
                }
                gesture.shape = { ...s, w, h };
            }
            doc.preview([gesture.shape]);
            return;
        }

        if (gesture.kind === "erase") {
            markErased(gesture.last, p);
            gesture.last = p;
            return;
        }

        if (gesture.kind === "move") {
            const dx = p.x - gesture.start.x, dy = p.y - gesture.start.y;
            if (!gesture.moved && Math.hypot(dx, dy) * zoom < 2) return;
            gesture.moved = true;
            doc.preview(movedFrom(gesture.originals, dx, dy));
            return;
        }

        // marquee
        const m: Bounds = {
            x: Math.min(gesture.start.x, p.x),
            y: Math.min(gesture.start.y, p.y),
            w: Math.abs(p.x - gesture.start.x),
            h: Math.abs(p.y - gesture.start.y),
        };
        state.marquee = m;
        const next = new Set(gesture.base);
        for (const s of doc.ordered()) if (boundsIntersect(m, shapeBounds(s))) next.add(s.id);
        state.selection = next;
        deps.invalidate();
    };

    const finish = (event: PointerEvent, cancelled: boolean) => {
        if (!gesture || event.pointerId !== gesture.pointerId) return;
        const g = gesture;
        gesture = null;
        if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
        const zoom = deps.camera().zoom;

        if (g.kind === "draw") {
            const s = g.shape;
            const b = shapeBounds(s);
            const tiny = s.type !== "pen" && b.w * zoom < MIN_DRAW_PX && b.h * zoom < MIN_DRAW_PX;
            if (cancelled || tiny) {
                if (doc.get(s.id)) doc.preview([], [s.id]);
            } else {
                // `before` says the shape didn't exist, even though previews already added it.
                doc.commit([s], [], new Map([[s.id, null]]));
            }
        } else if (g.kind === "move") {
            if (g.moved) {
                const p = toWorld(event);
                if (cancelled) doc.preview(movedFrom(g.originals, 0, 0));
                else {
                    const dx = p.x - g.start.x, dy = p.y - g.start.y;
                    const before = movedFrom(g.originals, 0, 0);
                    doc.commit(movedFrom(g.originals, dx, dy), [], new Map(before.map((s) => [s.id, s])));
                }
            }
        } else if (g.kind === "erase") {
            // Someone else may have deleted a marked shape meanwhile: only erase what's still here.
            const ids = [...state.erasing].filter((id) => doc.get(id));
            state.erasing.clear();
            if (!cancelled && ids.length) doc.commit([], ids);
        } else {
            state.marquee = null;
        }
        deps.invalidate();
    };

    const onDoubleClick = (event: MouseEvent) => {
        if (deps.tool() !== "select" || !deps.canEdit()) return;
        const p = toWorld(event);
        const hit = topHit(doc.ordered(), p, HIT_PX / deps.camera().zoom);
        if (hit?.type === "text") openEditor(p, hit);
    };

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", (e) => finish(e, false));
    canvas.addEventListener("pointercancel", (e) => finish(e, true));
    canvas.addEventListener("dblclick", onDoubleClick);

    return { editText: (shape) => openEditor({ x: shape.x, y: shape.y }, shape) };
}
