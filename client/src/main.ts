// Wiring only: creates the pieces and connects them.

import { screenToWorld, zoomAt, type Camera, type Point } from "./camera.ts";
import { createDoc, type Outgoing } from "./doc.ts";
import { attachInput } from "./input.ts";
import { connect, type Status } from "./net.ts";
import { createFrameScheduler, render } from "./render.ts";
import { attachTools, type Style, type ToolName, type ToolState } from "./tools.ts";
import { createViewport } from "./viewport.ts";
import { BOARD_ID_PATTERN, type Shape, type User } from "../../shared/protocol.ts";

const canvasEl = document.querySelector<HTMLCanvasElement>("#board");
if (!canvasEl) throw new Error('index.html is missing <canvas id="board">');
const canvas: HTMLCanvasElement = canvasEl;
const ctxOrNull = canvas.getContext("2d");
if (!ctxOrNull) throw new Error("2D canvas context not available");
const ctx: CanvasRenderingContext2D = ctxOrNull;

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

// ---------------------------------------------------------------- board and user

function boardId(): string {
    const url = new URL(location.href);
    const fromUrl = url.searchParams.get("b");
    if (fromUrl && BOARD_ID_PATTERN.test(fromUrl)) return fromUrl;
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    url.searchParams.set("b", id);
    history.replaceState(null, "", url);
    return id;
}

const CURSOR_COLORS = ["#e5484d", "#f76b15", "#ffb224", "#30a46c", "#12a594", "#0090ff", "#6e56cf", "#d6409f"];

function makeUser(): User {
    let name = localStorage.getItem("wb:name");
    if (!name) {
        name = `Guest ${Math.floor(100 + Math.random() * 900)}`;
        localStorage.setItem("wb:name", name);
    }
    let color = localStorage.getItem("wb:color");
    if (!color) {
        color = CURSOR_COLORS[Math.floor(Math.random() * CURSOR_COLORS.length)]!;
        localStorage.setItem("wb:color", color);
    }
    return { id: crypto.randomUUID(), name, color };
}

const board = boardId();
let user = makeUser();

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

/** Outgoing edits, coalesced per shape and flushed every 40 ms: a drag sends ~25 messages/s, not one per pointermove. */
const outPut = new Map<string, Shape>();
const outDel = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | undefined;

function queue(out: Outgoing) {
    for (const s of out.put) {
        outDel.delete(s.id);
        outPut.set(s.id, s);
    }
    for (const id of out.del) {
        outPut.delete(id);
        outDel.add(id);
    }
    flushTimer ??= setTimeout(flush, 40);
}

function flush() {
    flushTimer = undefined;
    const put = [...outPut.values()];
    const del = [...outDel];
    outPut.clear();
    outDel.clear();
    for (let i = 0; i < put.length; i += 400) conn.send({ t: "put", shapes: put.slice(i, i + 400) });
    for (let i = 0; i < del.length; i += 400) conn.send({ t: "del", ids: del.slice(i, i + 400) });
}

const doc = createDoc(queue, invalidate);

let status: Status = "connecting";
const conn = connect(
    board,
    user,
    (msg) => {
        switch (msg.t) {
            case "snapshot":
                doc.load(msg.shapes);
                break;
            case "put":
                doc.applyRemote(msg.shapes, []);
                break;
            case "del":
                doc.applyRemote([], msg.ids);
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

attachInput(canvas, {
    get: () => camera,
    set: (next) => {
        camera = next;
        invalidate();
    },
});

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
});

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

$("#share").addEventListener("click", async () => {
    const label = $("#share");
    try {
        await navigator.clipboard.writeText(location.href);
        label.textContent = "Link copied";
    } catch {
        prompt("Copy this link", location.href);
    }
    setTimeout(() => (label.textContent = "Share"), 1500);
});

$("#name").addEventListener("click", () => {
    const next = prompt("Your name", user.name)?.trim().slice(0, 40);
    if (!next) return;
    localStorage.setItem("wb:name", next);
    user = { ...user, name: next };
    // The server keeps the name from `join`; reload so everyone sees the new one.
    location.reload();
});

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
    $("#status").title = status === "online" ? "Connected" : status === "offline" ? "Offline, reconnecting…" : "Connecting…";
    $("#people").textContent = `${cursors.size + 1} here`;
    $("#name").textContent = user.name;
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
