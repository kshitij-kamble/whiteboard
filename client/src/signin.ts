// Who am I, and the screens shown instead of the board when the answer is "nobody"
// (identity arc, ideate criterion 4): not signed in, signed out mid-session, or not
// allowed on this board. Each says what happened and what to do next.

import { CLOSE_NO_ACCESS, type Me, type MeResponse, type ProviderId } from "../../shared/protocol.ts";

let me: Me | null = null;
let providers: ProviderId[] = [];

export async function loadMe(): Promise<MeResponse> {
    const res = await fetch("/api/me", { credentials: "same-origin" });
    const body = (await res.json()) as MeResponse;
    me = body.user;
    providers = body.providers;
    return body;
}

/** The signed-in user. Only call after `loadMe` found one (boot.ts checks). */
export function currentMe(): Me {
    if (!me) throw new Error("not signed in");
    return me;
}

export async function signOut(): Promise<void> {
    await fetch("/api/auth/signout", { method: "POST", credentials: "same-origin" });
    location.reload();
}

const LABELS: Record<ProviderId, string> = { github: "Continue with GitHub", google: "Continue with Google" };

const AUTH_ERRORS: Record<string, string> = {
    denied: "Sign-in was cancelled.",
    state: "That sign-in link expired or was already used. Try again.",
    provider: "That sign-in option isn't available here.",
    provider_error: "Couldn't reach the sign-in service. Try again in a moment.",
};

function signInButtons(): HTMLElement {
    const box = document.createElement("div");
    box.className = "gate-actions";
    // Come back to this board, without the error from the last attempt.
    const back = new URL(location.href);
    back.searchParams.delete("auth_error");
    for (const p of providers) {
        const a = document.createElement("a");
        a.className = "gate-button";
        a.href = `/api/auth/start?${new URLSearchParams({ provider: p, returnTo: back.pathname + back.search })}`;
        a.textContent = LABELS[p];
        box.append(a);
    }
    if (providers.length === 0) {
        const p = document.createElement("p");
        p.className = "gate-muted";
        p.textContent = "Sign-in isn't set up on this deploy.";
        box.append(p);
    }
    return box;
}

/** Cover the page with a message. Replaces any earlier one. */
export function gate(title: string, text: string, actions: HTMLElement | null): void {
    document.querySelector(".gate")?.remove();
    const el = document.createElement("div");
    el.className = "gate";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    const card = document.createElement("div");
    card.className = "gate-card";
    const h = document.createElement("h1");
    h.textContent = title;
    const p = document.createElement("p");
    p.textContent = text;
    card.append(h, p);
    if (actions) card.append(actions);
    el.append(card);
    document.body.append(el);
}

/** `why`: what signing in is for, when it's not just "open this board". A sign-in error wins. */
export function showSignIn(why = "Sign in to open this board."): void {
    const error = new URL(location.href).searchParams.get("auth_error");
    const text = error ? (AUTH_ERRORS[error] ?? "Sign-in didn't work. Try again.") : why;
    gate("Whiteboard", text, signInButtons());
}

/** The server closed our socket on purpose. Edits not yet sent are dropped. */
export function showTurnedAway(code: number): void {
    if (code === CLOSE_NO_ACCESS) {
        const box = document.createElement("div");
        box.className = "gate-actions";
        const home = document.createElement("a");
        home.className = "gate-button";
        home.href = "/";
        home.textContent = "Go to my rooms";
        box.append(home);
        gate("You don't have access to this board", "Ask the person who shared it to invite you.", box);
        return;
    }
    gate(
        "You've been signed out",
        "This happens when you sign out in another tab or your session expires. Edits you hadn't sent yet were not saved.",
        signInButtons(),
    );
}
