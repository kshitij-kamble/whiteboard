// Accepting an invite (ADR 0006, rooms slice 2). A link is `/#invite=<token>`.
//
// The token lives in the fragment, which the browser never sends to a server. boot.ts
// moves it into sessionStorage straight away and strips it from the address bar, so it
// survives the sign-in round trip in this tab without ever going into a URL the server
// sees (passing it through `returnTo` would put it in request logs). Accepting is a
// POST, never a GET: chat apps fetch every link they unfurl.

import { gate, showSignIn } from "./signin.ts";
import type { AcceptInviteRequest, AcceptInviteResponse } from "../../shared/protocol.ts";

const KEY = "wb:invite";
/** A token older than this is dropped: signing in hours later shouldn't join a room by surprise (align P10). */
const MAX_AGE_MS = 3600_000;
const TOKEN = /^#invite=([A-Za-z0-9_-]{1,100})$/;

type Stored = { token: string; at: number };

/** If the URL carries `#invite=`, keep the token for this tab and take it out of the URL. */
export function stashInviteFromUrl(): void {
    const m = TOKEN.exec(location.hash);
    if (!m) return;
    store(m[1]!);
    history.replaceState(null, "", location.pathname + location.search);
}

/**
 * An invite link opened in a tab already on this site only changes the fragment: a
 * same-document navigation, so boot never runs again. Catch it and start over.
 */
export function watchForInviteLinks(): void {
    window.addEventListener("hashchange", () => {
        if (!TOKEN.test(location.hash)) return;
        stashInviteFromUrl();
        location.reload();
    });
}

function store(token: string) {
    try {
        sessionStorage.setItem(KEY, JSON.stringify({ token, at: Date.now() } satisfies Stored));
    } catch {
        // Storage off (private mode, some browsers): the invite won't survive sign-in.
    }
}

function clear() {
    try {
        sessionStorage.removeItem(KEY);
    } catch {
        // nothing to clear
    }
}

/** The waiting token, if any and fresh. A stale one is deleted. */
export function pendingInvite(): string | null {
    let raw: string | null = null;
    try {
        raw = sessionStorage.getItem(KEY);
    } catch {
        return null;
    }
    if (!raw) return null;
    try {
        const s = JSON.parse(raw) as Stored;
        if (typeof s.token === "string" && typeof s.at === "number" && Date.now() - s.at < MAX_AGE_MS) return s.token;
    } catch {
        // fall through: not ours, or corrupted
    }
    clear();
    return null;
}

const homeLink = () => {
    const box = document.createElement("div");
    box.className = "gate-actions";
    const a = document.createElement("a");
    a.className = "gate-button";
    a.href = "/";
    a.textContent = "Go to my rooms";
    box.append(a);
    return box;
};

/** Signed in with a token waiting: accept it and open the room. */
export async function acceptPendingInvite(token: string): Promise<void> {
    // Gone from storage before the request, so a failure can't loop on every load.
    clear();
    gate("Joining the board…", "One moment.", null);
    let res: Response;
    try {
        const body: AcceptInviteRequest = { token };
        res = await fetch("/api/invites/accept", {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });
    } catch {
        const box = document.createElement("div");
        box.className = "gate-actions";
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "gate-button";
        retry.textContent = "Retry";
        retry.addEventListener("click", () => void acceptPendingInvite(token)); // still in memory
        box.append(retry);
        gate("Couldn't accept the invite", "Check your connection and try again.", box);
        return;
    }
    if (res.ok) {
        const { room } = (await res.json()) as AcceptInviteResponse;
        location.replace(`/?${new URLSearchParams({ b: room.id })}`);
        return;
    }
    if (res.status === 401) {
        store(token); // signed out meanwhile: keep it for after sign-in
        showSignIn("Sign in to join the board you were invited to.");
        return;
    }
    gate(
        "This invite link doesn't work",
        "It has expired or was reset. Ask the person who sent it for a new one.",
        homeLink(),
    );
}
