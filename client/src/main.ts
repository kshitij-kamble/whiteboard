// Wiring only: creates the pieces and connects them.

import { screenToWorld, zoomAt, type Camera, type Point } from "./camera.ts";
import { createDoc } from "./doc.ts";
import { attachInput } from "./input.ts";
import { connect, type Status } from "./net.ts";
import { createFrameScheduler, render } from "./render.ts";
import { attachTools, type Style, type ToolName, type ToolState } from "./tools.ts";
import { createViewport } from "./viewport.ts";
import { currentMe, showTurnedAway, signOut } from "./signin.ts";
import { attachInvitePanel } from "./invite-panel.ts";
import { canWrite, type Role, type Shape, type User } from "../../shared/protocol.ts";

const canvasEl = document.querySelector<HTMLCanvasElement>("#board");
if (!canvasEl) throw new Error('index.html is missing <canvas id="board">');
const canvas: HTMLCanvasElement = canvasEl;
const ctxOrNull = canvas.getContext("2d");
if (!ctxOrNull) throw new Error("2D canvas context not available");
const ctx: CanvasRenderingContext2D = ctxOrNull;

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

// ---------------------------------------------------------------- board and user

/** The room. boot.ts only loads this module when `?b=` holds a valid id. */
const board = new URL(location.href).searchParams.get("b")!;
/** From the snapshot: what the room is called and what we may do in it (ADR 0006). */
let roomName = "";
let role: Role | null = null;
/** Owner or editor. False until the first snapshot. The server checks too: this only shapes the UI. */
let canEdit = false;
/** From the server (signin.ts): the same name, id and colour on every device. */
const user: User = currentMe();

// ---------------------------------------------------------------- state

let camera: Camera = { x: -80, y: -80, zoom: 1 };
let tool: ToolName = "pen";
const style: Style = { stroke: "#1e1e1e", strokeWidth: 3, fill: false, fontSize: 24 };
const toolState: ToolState = { selection: new Set(), marquee: null, editing: null, erasing: new Set() };
const cursors = new Map<string, { user: User; x: number; y: number; seen: number }>();

const frames = createFrameScheduler(() => {
    // Drop selected ids that someone else deleted.
    for (const id of toolState.selection) if (!doc.get(id)) toolState.selection.delete(id);
    render(ctx, viewport.get(), camera, {
        shapes: doc.ordered(),
        selection: toolState.selection,
        hidden: toolState.editing,
        faded: toolState.erasing,
        marquee: toolState.marquee,
        cursors: cursors.values(),
    });
    updateChrome();
});
const invalidate = () => frames.invalidate();
const viewport = createViewport(canvas, invalidate);

// ---------------------------------------------------------------- sync

/** New on every page load: the server deduplicates our batches by it (ADR 0004). */
const session = crypto.randomUUID();

/** Unsent edits are merged per shape in the doc and flushed every 40 ms: a drag sends ~25 batches/s, not one per pointermove. */
let flushTimer: ReturnType<typeof setTimeout> | undefined;

const doc = createDoc({
    send: (batch, ops) => conn.send({ t: "ops", batch, ops }),
    changed: invalidate,
    unsent() {
        flushTimer ??= setTimeout(() => {
            flushTimer = undefined;
            doc.flush();
        }, 40);
    },
});

let status: Status = "connecting";
const conn = connect(
    board,
    session,
    (msg) => {
        switch (msg.t) {
            case "snapshot":
                roomName = msg.room.name;
                role = msg.role;
                setCanEdit(canWrite(role));
                document.title = `${roomName} · Whiteboard`;
                showInviteButton();
                doc.load(msg.shapes, msg.acked);
                break;
            case "ops":
                doc.receive(msg.ops);
                break;
            case "ack":
                doc.ack(msg.batch, msg.refused === true);
                break;
            case "cursor":
                cursors.set(msg.user.id, { user: msg.user, x: msg.x, y: msg.y, seen: Date.now() });
                invalidate();
                break;
            case "leave":
                cursors.delete(msg.userId);
                invalidate();
                break;
        }
    },
    (s) => {
        status = s;
        invalidate();
    },
    showTurnedAway,
);

// Forget cursors that went quiet (closed laptop, lost connection).
setInterval(() => {
    const cutoff = Date.now() - 60_000;
    let changed = false;
    for (const [id, c] of cursors) if (c.seen < cutoff) changed = cursors.delete(id) || changed;
    if (changed) invalidate();
}, 5_000);

let lastCursorSent = 0;
let cursorTimer: ReturnType<typeof setTimeout> | undefined;
let lastPointer: Point | null = null;
function sendCursor(p: Point) {
    lastPointer = p;
    const now = Date.now();
    const wait = 50 - (now - lastCursorSent);
    if (wait <= 0) {
        lastCursorSent = now;
        conn.send({ t: "cursor", x: p.x, y: p.y });
    } else {
        cursorTimer ??= setTimeout(() => {
            cursorTimer = undefined;
            if (lastPointer) sendCursor(lastPointer);
        }, wait);
    }
}

// ---------------------------------------------------------------- input

attachInput(
    canvas,
    {
        get: () => camera,
        set: (next) => {
            camera = next;
            invalidate();
        },
    },
    () => !canEdit,
);

attachTools({
    canvas,
    camera: () => camera,
    doc,
    tool: () => tool,
    style: () => style,
    state: toolState,
    invalidate,
    onPointer: sendCursor,
    onTextDone: () => setTool("select"),
    canEdit: () => canEdit,
});

/** View only (slice 3): no toolbar, a "View only" label, left-drag pans, no selection. */
function setCanEdit(next: boolean) {
    canEdit = next;
    $("#tools").hidden = !next;
    $("#view-only").hidden = next;
    if (next) delete canvas.dataset.viewOnly;
    else canvas.dataset.viewOnly = "";
    $("#help").textContent = next
        ? "Space + drag or scroll to pan · Ctrl + scroll to zoom · Shift for squares"
        : "Drag or scroll to pan · Ctrl + scroll to zoom";
    if (!next) toolState.selection.clear();
    invalidate();
}

// ---------------------------------------------------------------- toolbar

function setTool(next: ToolName) {
    tool = next;
    if (next !== "select") toolState.selection.clear();
    canvas.dataset.tool = next;
    invalidate();
}

/** Apply a style change to the selection too, as one undo step. */
function restyleSelection(patch: Partial<Shape>) {
    const changed: Shape[] = [];
    for (const id of toolState.selection) {
        const s = doc.get(id);
        if (s) changed.push({ ...s, ...patch });
    }
    if (changed.length) doc.commit(changed, []);
}

function deleteSelection() {
    if (toolState.selection.size === 0) return;
    doc.commit([], [...toolState.selection]);
    toolState.selection.clear();
}

document.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((b) =>
    b.addEventListener("click", () => setTool(b.dataset.tool as ToolName)),
);
document.querySelectorAll<HTMLButtonElement>("[data-color]").forEach((b) => {
    b.style.setProperty("--swatch", b.dataset.color!);
    b.addEventListener("click", () => {
        style.stroke = b.dataset.color!;
        restyleSelection({ stroke: style.stroke });
        invalidate();
    });
});
document.querySelectorAll<HTMLButtonElement>("[data-width]").forEach((b) =>
    b.addEventListener("click", () => {
        style.strokeWidth = Number(b.dataset.width);
        style.fontSize = Number(b.dataset.font);
        restyleSelection({ strokeWidth: style.strokeWidth });
        invalidate();
    }),
);
$("#fill").addEventListener("click", () => {
    style.fill = !style.fill;
    restyleSelection({ fill: style.fill });
    invalidate();
});
$("#undo").addEventListener("click", () => doc.undo());
$("#redo").addEventListener("click", () => doc.redo());
$("#delete").addEventListener("click", deleteSelection);

$("#signout").addEventListener("click", () => void signOut());

/** Only the owner invites (slice 2, prep R3). Wired once, on the first snapshot that says owner. */
let inviteWired = false;
function showInviteButton() {
    const btn = $<HTMLButtonElement>("#invite");
    btn.hidden = role !== "owner";
    if (role === "owner" && !inviteWired) {
        inviteWired = true;
        attachInvitePanel(btn, board);
    }
}

$("#zoom").addEventListener("click", () => {
    const vp = viewport.get();
    camera = zoomAt(camera, { x: vp.cssWidth / 2, y: vp.cssHeight / 2 }, 1 / camera.zoom);
    invalidate();
});

function updateChrome() {
    document.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((b) =>
        b.classList.toggle("active", b.dataset.tool === tool),
    );
    document.querySelectorAll<HTMLButtonElement>("[data-color]").forEach((b) =>
        b.classList.toggle("active", b.dataset.color === style.stroke),
    );
    document.querySelectorAll<HTMLButtonElement>("[data-width]").forEach((b) =>
        b.classList.toggle("active", Number(b.dataset.width) === style.strokeWidth),
    );
    $("#fill").classList.toggle("active", style.fill);
    $<HTMLButtonElement>("#undo").disabled = !doc.canUndo();
    $<HTMLButtonElement>("#redo").disabled = !doc.canRedo();
    $<HTMLButtonElement>("#delete").disabled = toolState.selection.size === 0;
    $("#status").dataset.status = status;
    $("#status").title = status === "online" ? "Connected" : status === "offline" ? "Offline, reconnecting…" : status === "turned-away" ? "Disconnected" : "Connecting…";
    $("#people").textContent = `${cursors.size + 1} here`;
    $("#name").textContent = user.name;
    $("#room-name").textContent = roomName;
    $("#room-name").title = role ? `${roomName} (${role})` : "";
    $("#name").style.setProperty("--me", user.color);
    $("#zoom").textContent = `${Math.round(camera.zoom * 100)}%`;
}

// ---------------------------------------------------------------- keyboard

const TOOL_KEYS: Record<string, ToolName> = { v: "select", p: "pen", r: "rect", o: "ellipse", a: "arrow", t: "text", e: "eraser" };

window.addEventListener("keydown", (e) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();

    // A viewer has only Escape: no tools, undo, redo, select-all or delete.
    if (!canEdit && e.key !== "Escape") return;

    if (mod && key === "z") {
        e.preventDefault();
        if (e.shiftKey) doc.redo();
        else doc.undo();
    } else if (mod && key === "y") {
        e.preventDefault();
        doc.redo();
    } else if (mod && key === "a") {
        e.preventDefault();
        setTool("select");
        toolState.selection = new Set(doc.ordered().map((s) => s.id));
        invalidate();
    } else if (!mod && (e.key === "Delete" || e.key === "Backspace")) {
        deleteSelection();
    } else if (e.key === "Escape") {
        toolState.selection.clear();
        invalidate();
    } else if (!mod && !e.altKey && TOOL_KEYS[key]) {
        setTool(TOOL_KEYS[key]);
    }
});

setTool(tool);
invalidate();

// For debugging in the console.
Object.assign(window, { wb: { doc, screenToWorld: (p: Point) => screenToWorld(camera, p) } });
