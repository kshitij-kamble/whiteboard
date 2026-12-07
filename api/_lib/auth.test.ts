// The sign-in flow end to end over real HTTP, against a fake GitHub, plus the small
// pieces it rests on (identity arc, prep §6).

import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import { createSyncServer, type SyncServer } from "../ws.ts";
import {
    ABSOLUTE_MS, IDLE_MS, cookieName, hashToken, memoryAuthStore, pkceChallenge, readCookie, routeOf, safeReturnTo,
    type AuthConfig,
} from "./auth.ts";
import type http from "node:http";

describe("safeReturnTo", () => {
    test.each(["/", "/x?b=abc123", "/a/b?c=1#d"])("keeps %s", (p) => expect(safeReturnTo(p)).toBe(p));
    test.each([
        null, "", "//evil.com", "/\\evil.com", "https://evil.com", "javascript:alert(1)", "x", "/\t/evil.com",
    ])("refuses %s", (p) => expect(safeReturnTo(p)).toBe("/"));
});

test("PKCE challenge is base64url(SHA-256(verifier)) without padding", () => {
    // RFC 7636 appendix B.
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

test("readCookie finds one cookie among several", () => {
    expect(readCookie("a=1; sid=tok; b=2", "sid")).toBe("tok");
    expect(readCookie("xsid=tok", "sid")).toBeNull();
    expect(readCookie(undefined, "sid")).toBeNull();
});

test("routeOf: Vercel's rewritten path and the plain one agree", () => {
    const req = (url: string) => ({ url }) as http.IncomingMessage;
    expect(routeOf(req("/api/ws?__route=auth/callback/github&code=1")).pathname).toBe("/api/auth/callback/github");
    expect(routeOf(req("/api/ws?__route=auth/callback/github&code=1")).searchParams.get("code")).toBe("1");
    expect(routeOf(req("/api/auth/callback/github?code=1")).pathname).toBe("/api/auth/callback/github");
});

test("the cookie is __Host-sid on https and sid on plain-http dev", () => {
    const cfg = (publicOrigin: string | null): AuthConfig => ({ publicOrigin, keys: {}, fetch });
    expect(cookieName(cfg("https://example.com"))).toBe("__Host-sid");
    expect(cookieName(cfg(null))).toBe("__Host-sid");
    expect(cookieName(cfg("http://localhost:5173"))).toBe("sid");
});

describe("memory sessions", () => {
    test("only the token's hash is stored; idle and absolute limits end a session", async () => {
        let now = 0;
        const revoked: string[] = [];
        const store = memoryAuthStore((h) => revoked.push(h), () => now);
        const user = await store.upsertUser({ provider: "github", subject: "1", name: "A", email: null, avatar: null });
        const token = await store.createSession(user.id);
        expect(await store.getSession(token)).toEqual({ hash: hashToken(token), uid: user.id });

        now = IDLE_MS + 1; // nobody used it for 30 days
        expect(await store.getSession(token)).toBeNull();

        // Used every 20 days: never idle, but ends at the absolute cap.
        now = 0;
        const t2 = await store.createSession(user.id);
        for (now = 20 * 24 * 3600_000; now < ABSOLUTE_MS; now += 20 * 24 * 3600_000) {
            expect(await store.getSession(t2)).not.toBeNull();
        }
        now = ABSOLUTE_MS + 1;
        expect(await store.getSession(t2)).toBeNull();

        now = 0;
        const t3 = await store.createSession(user.id);
        await store.deleteSession(t3);
        expect(await store.getSession(t3)).toBeNull();
        expect(revoked).toEqual([hashToken(t3)]);
    });

    test("the same provider account is the same user every time; the profile refreshes", async () => {
        const store = memoryAuthStore(() => {});
        const a = await store.upsertUser({ provider: "github", subject: "7", name: "Old", email: null, avatar: null });
        const b = await store.upsertUser({ provider: "github", subject: "7", name: "New", email: "n@x", avatar: null });
        const c = await store.upsertUser({ provider: "google", subject: "7", name: "Other", email: null, avatar: null });
        expect(b.id).toBe(a.id);
        expect(b.name).toBe("New");
        expect(c.id).not.toBe(a.id);
    });
});

// ---------------------------------------------------------------- the flow over HTTP

/** A GitHub that accepts one code, and only with the right PKCE verifier. */
function fakeGitHub(opts: { fail?: boolean } = {}) {
    let challenge = "";
    const calls: string[] = [];
    const f = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        calls.push(url);
        const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
        if (url === "https://github.com/login/oauth/access_token") {
            const p = new URLSearchParams(String(init?.body));
            const verified = createHash("sha256").update(p.get("code_verifier") ?? "").digest("base64url") === challenge;
            if (opts.fail || p.get("code") !== "good-code" || !verified) return ok({ error: "bad_verification_code" });
            return ok({ access_token: "gho_x", token_type: "bearer", scope: "user:email" });
        }
        if (url === "https://api.github.com/user") return ok({ id: 42, login: "octo", name: null, avatar_url: "https://a/x.png" });
        if (url === "https://api.github.com/user/emails") {
            return ok([
                { email: "old@x", primary: false, verified: true },
                { email: "octo@x", primary: true, verified: true },
            ]);
        }
        return new Response("not found", { status: 404 });
    }) as typeof fetch;
    return { fetch: f, calls, setChallenge: (c: string) => (challenge = c) };
}

let server: SyncServer | null = null;
afterEach(() => {
    server?.close();
    server = null;
});

async function start(gh: ReturnType<typeof fakeGitHub>) {
    const cfg: AuthConfig = {
        publicOrigin: "http://localhost:5173",
        keys: { github: { clientId: "cid", clientSecret: "secret" } },
        fetch: gh.fetch,
    };
    server = createSyncServer({ auth: cfg });
    await new Promise<void>((r) => server!.listen(0, r));
    const base = `http://localhost:${(server.address() as AddressInfo).port}`;
    const get = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { redirect: "manual", headers });
    return { base, get };
}

/** Start signing in and come back from "GitHub" with `code`. */
async function signInVia(get: (p: string, h?: Record<string, string>) => Promise<Response>, gh: ReturnType<typeof fakeGitHub>, code = "good-code") {
    const startRes = await get("/api/auth/start?provider=github&returnTo=%2F%3Fb%3Dboard1");
    expect(startRes.status).toBe(302);
    const to = new URL(startRes.headers.get("location")!);
    expect(to.origin + to.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(to.searchParams.get("redirect_uri")).toBe("http://localhost:5173/api/auth/callback/github");
    expect(to.searchParams.get("code_challenge_method")).toBe("S256");
    expect(to.searchParams.get("scope")).toBe("user:email");
    gh.setChallenge(to.searchParams.get("code_challenge")!);
    const state = to.searchParams.get("state")!;
    return { state, res: await get(`/api/auth/callback/github?code=${code}&state=${state}`) };
}

describe("sign-in flow", () => {
    test("GitHub sign-in sets a session cookie, returns to the board, and /api/me knows you", async () => {
        const gh = fakeGitHub();
        const { get } = await start(gh);

        const before = await get("/api/me");
        expect(before.status).toBe(401);
        expect(await before.json()).toEqual({ user: null, providers: ["github"] });

        const { res } = await signInVia(get, gh);
        expect(res.status).toBe(302);
        expect(res.headers.get("location")).toBe("/?b=board1");
        const setCookie = res.headers.get("set-cookie")!;
        expect(setCookie).toMatch(/^sid=[A-Za-z0-9_-]{43}; /);
        expect(setCookie).toContain("HttpOnly");
        expect(setCookie).toContain("SameSite=Lax");
        expect(setCookie).toContain("Path=/");

        const cookie = setCookie.split(";")[0]!;
        const me = await get("/api/me", { cookie });
        expect(me.status).toBe(200);
        const body = await me.json();
        expect(body.user).toMatchObject({ name: "octo", avatar: "https://a/x.png" });
        expect(body.user.color).toMatch(/^#[0-9a-f]{6}$/);
        expect(gh.calls).toContain("https://api.github.com/user/emails");
    });

    test("a state works once: replaying the callback fails", async () => {
        const gh = fakeGitHub();
        const { get } = await start(gh);
        const { state } = await signInVia(get, gh);
        const again = await get(`/api/auth/callback/github?code=good-code&state=${state}`);
        expect(again.headers.get("location")).toBe("/?auth_error=state");
        expect(again.headers.get("set-cookie")).toBeNull();
    });

    test("an unknown state, a provider error and a cancelled sign-in each say why", async () => {
        const gh = fakeGitHub();
        const { get } = await start(gh);
        expect((await get("/api/auth/callback/github?code=x&state=nope")).headers.get("location")).toBe("/?auth_error=state");
        expect((await get("/api/auth/callback/github?error=access_denied")).headers.get("location")).toBe("/?auth_error=denied");
        expect((await get("/api/auth/start?provider=google")).headers.get("location")).toBe("/?auth_error=provider");
        const { res } = await signInVia(get, gh, "bad-code");
        expect(res.headers.get("location")).toBe("/?auth_error=provider_error");
    });

    test("an open-redirect returnTo is replaced with /", async () => {
        const gh = fakeGitHub();
        const { get } = await start(gh);
        const s = await get("/api/auth/start?provider=github&returnTo=%2F%2Fevil.com");
        const state = new URL(s.headers.get("location")!).searchParams.get("state")!;
        gh.setChallenge(new URL(s.headers.get("location")!).searchParams.get("code_challenge")!);
        const res = await get(`/api/auth/callback/github?code=good-code&state=${state}`);
        expect(res.headers.get("location")).toBe("/");
    });

    test("sign-out needs a same-origin POST, ends the session and clears the cookie", async () => {
        const gh = fakeGitHub();
        const { base, get } = await start(gh);
        const { res } = await signInVia(get, gh);
        const cookie = res.headers.get("set-cookie")!.split(";")[0]!;

        const forged = await fetch(`${base}/api/auth/signout`, { method: "POST", headers: { cookie, origin: "https://evil.example" } });
        expect(forged.status).toBe(403);
        expect((await get("/api/me", { cookie })).status).toBe(200);

        const out = await fetch(`${base}/api/auth/signout`, { method: "POST", headers: { cookie, origin: base } });
        expect(out.status).toBe(204);
        expect(out.headers.get("set-cookie")).toMatch(/^sid=; .*Max-Age=0/);
        expect((await get("/api/me", { cookie })).status).toBe(401);
    });
});
