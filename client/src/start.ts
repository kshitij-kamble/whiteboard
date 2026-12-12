// The start page: create a board, and "My rooms" (ADR 0006, rooms slice 1).
// Shown when you're signed in and the URL has no `?b=`. Room names come from other
// people (once invites exist), so they only ever go in as text, never as markup.

import { currentMe, showSignIn, signOut } from "./signin.ts";
import {
    DEFAULT_ROOM_NAME, ROOM_NAME_MAX,
    type CreateRoomRequest, type CreateRoomResponse, type Role, type RoomSummary, type RoomsResponse,
} from "../../shared/protocol.ts";

const ROLE_LABEL: Record<Role, string> = { owner: "Owner", editor: "Can edit", viewer: "Can view" };

/** Strings go in as text nodes (`append`), never as markup. */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
    const e = document.createElement(tag);
    Object.assign(e, props);
    e.append(...kids);
    return e;
}

const boardUrl = (id: string) => `/?${new URLSearchParams({ b: id })}`;

const joinedFmt = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });

document.body.classList.add("start");
document.title = "My rooms · Whiteboard";

const me = currentMe();
const list = el("ul", { className: "rooms" });
const listStatus = el("p", { className: "gate-muted" });
const nameInput = el("input", {
    id: "room-name-input", type: "text", maxLength: ROOM_NAME_MAX, placeholder: DEFAULT_ROOM_NAME, autocomplete: "off",
});
nameInput.setAttribute("aria-label", "Board name");
const createBtn = el("button", { type: "submit", className: "gate-button" }, "Create board");
const createError = el("p", { className: "start-error", hidden: true });
const form = el("form", { className: "start-create" }, nameInput, createBtn);
const signOutBtn = el("button", { type: "button", className: "start-link" }, "Sign out");
signOutBtn.addEventListener("click", () => void signOut());

const page = el(
    "main",
    { className: "start-page" },
    el("header", { className: "start-head" },
        el("h1", {}, "Whiteboard"),
        el("span", { className: "start-who" }, me.name, " · ", signOutBtn)),
    el("section", {}, el("h2", {}, "New board"), form, createError),
    el("section", {}, el("h2", {}, "My rooms"), listStatus, list),
);
document.body.append(page);
nameInput.focus();

function render(rooms: RoomSummary[]) {
    list.replaceChildren(
        ...rooms.map((r) =>
            el("li", {},
                el("a", { href: boardUrl(r.id) },
                    el("span", { className: "room-name" }, r.name),
                    el("span", { className: "room-meta" }, `${ROLE_LABEL[r.role]} · joined ${joinedFmt.format(r.joined)}`))),
        ),
    );
    listStatus.textContent = rooms.length ? "" : "No boards yet. Create one above.";
    listStatus.hidden = rooms.length > 0;
}

async function loadRooms() {
    listStatus.hidden = false;
    listStatus.textContent = "Loading…";
    try {
        const res = await fetch("/api/rooms", { credentials: "same-origin" });
        if (res.status === 401) return showSignIn();
        if (!res.ok) throw new Error(String(res.status));
        render(((await res.json()) as RoomsResponse).rooms);
    } catch {
        const retry = el("button", { type: "button", className: "start-link" }, "Retry");
        retry.addEventListener("click", () => void loadRooms());
        listStatus.replaceChildren("Couldn't load your boards. ", retry);
    }
}

form.addEventListener("submit", async (e) => {
    e.preventDefault();
    createBtn.disabled = true;
    createError.hidden = true;
    try {
        const body: CreateRoomRequest = { name: nameInput.value };
        const res = await fetch("/api/rooms", {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });
        if (res.status === 401) return showSignIn();
        if (!res.ok) throw new Error(String(res.status));
        const { room } = (await res.json()) as CreateRoomResponse;
        location.assign(boardUrl(room.id));
    } catch {
        createError.textContent = "Couldn't create the board. Try again.";
        createError.hidden = false;
        createBtn.disabled = false;
    }
});

void loadRooms();
