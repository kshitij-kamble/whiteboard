// The owner's Invite panel (rooms slices 2 and 3). One link per role per room, shown
// once: the server keeps only its hash, so a link can't be shown again later, only
// replaced. Replacing it stops the old one; people who already joined with it stay
// members. The two roles' links are independent: resetting one leaves the other.

import {
    INVITE_TTL_MS, type CreateInviteRequest, type CreateInviteResponse, type InviteRole, type InvitesResponse,
} from "../../shared/protocol.ts";

/** What each role's link lets someone do, as the panel says it. */
const CAN: Record<InviteRole, { title: string; does: string }> = {
    editor: { title: "Can edit", does: "can draw" },
    viewer: { title: "Can view", does: "can watch, but not change anything" },
};

const dateFmt = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const DAYS = Math.round(INVITE_TTL_MS / (24 * 3600_000));

/** Strings go in as text nodes, never as markup. */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
    const e = document.createElement(tag);
    Object.assign(e, props);
    e.append(...kids);
    return e;
}

const button = (label: string, onClick: () => void, primary = false) => {
    const b = el("button", { type: "button", className: primary ? "invite-primary" : "invite-secondary" }, label);
    b.addEventListener("click", onClick);
    return b;
};

/** Wire `toggle` to open and close the panel for room `roomId`. */
export function attachInvitePanel(toggle: HTMLButtonElement, roomId: string): void {
    const panel = el("div", { className: "invite-panel", hidden: true, id: "invite-panel" });
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Invite people");
    toggle.setAttribute("aria-controls", panel.id);
    toggle.setAttribute("aria-expanded", "false");
    document.body.append(panel);
    const path = `/api/rooms/${encodeURIComponent(roomId)}/invites`;

    const show = (...kids: (Node | string)[]) =>
        panel.replaceChildren(el("h2", {}, "Invite people"), ...kids);

    async function load() {
        show(el("p", { className: "invite-muted" }, "Loading…"));
        try {
            const res = await fetch(path, { credentials: "same-origin" });
            if (!res.ok) throw new Error(String(res.status));
            const { invites } = (await res.json()) as InvitesResponse;
            show(...(["editor", "viewer"] as const).map((role) => section(role, invites.find((i) => i.role === role)?.expires)));
        } catch {
            show(el("p", {}, "Couldn't reach the server."), el("div", { className: "invite-actions" }, button("Retry", () => void load(), true)));
        }
    }

    /** One role's link: none, just made, or active until a date. Its states replace only its own body. */
    function section(role: InviteRole, liveUntil: number | undefined): HTMLElement {
        const { title, does } = CAN[role];
        const out = el("section", { className: "invite-section" });
        const set = (...kids: (Node | string)[]) => out.replaceChildren(el("h3", {}, title), ...kids);

        const showNone = () =>
            set(
                el("p", {}, `Anyone who signs in with this link ${does}. It works for ${DAYS} days.`),
                el("div", { className: "invite-actions" }, button("Create link", () => void create(), true)),
            );

        const showActive = (expires: number) =>
            set(
                el("p", {}, `A link is active until ${dateFmt.format(expires)}. For security it can't be shown again.`),
                el("div", { className: "invite-actions" }, button("Reset link", confirmReset)),
            );

        const confirmReset = () =>
            set(
                el("p", {}, "Anyone who hasn't joined yet with the old link won't be able to. People who already joined keep access."),
                el("div", { className: "invite-actions" },
                    button("Reset link", () => void create(), true),
                    button("Cancel", () => (liveUntil ? showActive(liveUntil) : showNone()))),
            );

        async function create() {
            set(el("p", { className: "invite-muted" }, "Making a link…"));
            try {
                const req: CreateInviteRequest = { role };
                const res = await fetch(path, {
                    method: "POST",
                    credentials: "same-origin",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify(req),
                });
                if (!res.ok) throw new Error(String(res.status));
                const made = (await res.json()) as CreateInviteResponse;
                liveUntil = made.expires;
                showMade(made);
            } catch {
                set(el("p", {}, "Couldn't reach the server."), el("div", { className: "invite-actions" }, button("Retry", () => void create(), true)));
            }
        }

        function showMade(made: CreateInviteResponse) {
            // The fragment never reaches a server: not ours, not a chat app's unfurler.
            const url = `${location.origin}/#invite=${made.token}`;
            const field = el("input", { type: "text", readOnly: true, value: url, className: "invite-url" });
            field.setAttribute("aria-label", `${title} link`);
            field.addEventListener("focus", () => field.select());
            const copy = button("Copy", () => {
                field.select();
                navigator.clipboard.writeText(url).then(
                    () => (copy.textContent = "Copied"),
                    () => (copy.textContent = "Press Ctrl+C"),
                );
            }, true);
            set(
                el("p", {}, `Anyone who signs in with this link ${does}, until ${dateFmt.format(made.expires)}.`),
                el("div", { className: "invite-copy" }, field, copy),
                el("p", { className: "invite-muted" }, "Copy it now. For security, it won't be shown again."),
            );
            field.focus();
        }

        if (liveUntil) showActive(liveUntil);
        else showNone();
        return out;
    }

    const open = () => {
        panel.hidden = false;
        toggle.setAttribute("aria-expanded", "true");
        void load();
    };
    const close = () => {
        if (panel.hidden) return;
        panel.hidden = true;
        toggle.setAttribute("aria-expanded", "false");
        panel.replaceChildren(); // the shown token goes with it
    };

    toggle.addEventListener("click", () => (panel.hidden ? open() : close()));
    document.addEventListener("pointerdown", (e) => {
        if (!panel.hidden && !panel.contains(e.target as Node) && !toggle.contains(e.target as Node)) close();
    });
    panel.addEventListener("keydown", (e) => {
        e.stopPropagation(); // keys here aren't board shortcuts (main.ts listens on window)
        if (e.key === "Escape") {
            close();
            toggle.focus();
        }
    });
}
