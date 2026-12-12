// Who is this? Sign-in with GitHub or Google, and server sessions (ADR 0005).
//
// Lives in api/_lib so api/ws.ts can import it at runtime: Vercel bundles it into
// that function and doesn't deploy it as its own (checked, identity arc prep §0).
//
// Sign-in is the OAuth 2.0 authorization-code flow with a one-time `state` and PKCE
// S256 (RFC 9700 §2.1). A session is a random token in a cookie; the store keeps
// only its SHA-256, so reading the store doesn't let anyone sign in (OWASP Session
// Management Cheat Sheet, "Server-Side Session Token Storage").

import type http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import type { Redis } from "ioredis";
import type { Me, MeResponse, ProviderId } from "../../shared/protocol.ts";

// ---------------------------------------------------------------- lifetimes

/** A session nobody uses for this long ends. Sliding. */
export const IDLE_MS = 30 * 24 * 3600_000;
/** A session ends this long after sign-in, used or not. */
export const ABSOLUTE_MS = 90 * 24 * 3600_000;
/** Refresh a session's idle clock at most this often, to keep writes down. */
const TOUCH_EVERY_MS = 3600_000;
/** Time to finish signing in at the provider. */
const STATE_TTL_MS = 10 * 60_000;

// ---------------------------------------------------------------- small pieces

export const newToken = () => randomBytes(32).toString("base64url");
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
/** PKCE S256: base64url(SHA-256(verifier)), no padding (RFC 7636 §4.2). */
export const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

/**
 * Where to go after signing in: a path on this site, or `/`. Anything that could
 * leave the site (`//evil.com`, `/\evil.com`, `https://…`, `javascript:`) is refused,
 * so the callback is never an open redirector (RFC 9700 §2.1).
 */
export function safeReturnTo(raw: string | null | undefined): string {
    if (!raw || raw.length > 2000 || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return "/";
    if (/[\u0000-\u001f\\]/.test(raw)) return "/";
    const base = "http://x.invalid";
    try {
        const u = new URL(raw, base);
        return u.origin === base ? u.pathname + u.search + u.hash : "/";
    } catch {
        return "/";
    }
}

const COLORS = ["#e5484d", "#f76b15", "#ffb224", "#30a46c", "#12a594", "#0090ff", "#6e56cf", "#d6409f"];
/** A user's colour: the same on every device, because it comes from their id. */
export function colorFor(uid: string): string {
    return COLORS[createHash("sha256").update(uid).digest()[0]! % COLORS.length]!;
}

// ---------------------------------------------------------------- store

export type Profile = { provider: ProviderId; subject: string; name: string; email: string | null; avatar: string | null };
export type UserRecord = { id: string; name: string; email: string | null; avatar: string | null; created: number };
export type OAuthState = { provider: ProviderId; verifier: string; returnTo: string };
export type Session = { hash: string; uid: string };

export interface AuthStore {
    saveState(state: string, data: OAuthState): Promise<void>;
    /** Single use: a second take of the same state finds nothing. */
    takeState(state: string): Promise<OAuthState | null>;
    /** The user for this provider account, created on first sign-in, profile refreshed after. */
    upsertUser(p: Profile): Promise<UserRecord>;
    getUser(uid: string): Promise<UserRecord | null>;
    /** Returns the raw token, for the cookie. Only its hash is stored. */
    createSession(uid: string): Promise<string>;
    /** Null when unknown, idle too long or past the absolute cap. */
    getSession(token: string): Promise<Session | null>;
    /** Ends the session everywhere: every instance closes its sockets. */
    deleteSession(token: string): Promise<void>;
}

const newUid = () => randomBytes(16).toString("base64url");

export function memoryAuthStore(revoked: (hash: string) => void, now = () => Date.now()): AuthStore {
    const states = new Map<string, { data: OAuthState; expires: number }>();
    const logins = new Map<string, string>();
    const users = new Map<string, UserRecord>();
    const sessions = new Map<string, { uid: string; created: number; touched: number }>();
    return {
        async saveState(state, data) {
            states.set(state, { data, expires: now() + STATE_TTL_MS });
        },
        async takeState(state) {
            const s = states.get(state);
            states.delete(state);
            return s && s.expires > now() ? s.data : null;
        },
        async upsertUser(p) {
            const key = `${p.provider}:${p.subject}`;
            let uid = logins.get(key);
            if (!uid) logins.set(key, (uid = newUid()));
            const user: UserRecord = {
                id: uid, name: p.name, email: p.email, avatar: p.avatar, created: users.get(uid)?.created ?? now(),
            };
            users.set(uid, user);
            return user;
        },
        async getUser(uid) {
            return users.get(uid) ?? null;
        },
        async createSession(uid) {
            const token = newToken();
            sessions.set(hashToken(token), { uid, created: now(), touched: now() });
            return token;
        },
        async getSession(token) {
            const hash = hashToken(token);
            const s = sessions.get(hash);
            if (!s) return null;
            const t = now();
            if (t - s.touched > IDLE_MS || t - s.created > ABSOLUTE_MS) {
                sessions.delete(hash);
                return null;
            }
            if (t - s.touched > TOUCH_EVERY_MS) s.touched = t;
            return { hash, uid: s.uid };
        },
        async deleteSession(token) {
            const hash = hashToken(token);
            if (sessions.delete(hash)) revoked(hash);
        },
    };
}

/** Sessions ending: published here, heard by every instance's subscriber (api/ws.ts). */
export const REVOKE_CHANNEL = "wb:revoke";

// Keys:
//   wb:oauth:<state>             JSON OAuthState, 10 min, read with GETDEL
//   wb:login:<provider>:<subj>   uid
//   wb:user:<uid>                hash: id, name, email, avatar, created
//   wb:sess:<sha256 hex>         hash: uid, created, touched; expires after IDLE_MS
export function redisAuthStore(redis: Redis, now = () => Date.now()): AuthStore {
    return {
        async saveState(state, data) {
            await redis.set(`wb:oauth:${state}`, JSON.stringify(data), "PX", STATE_TTL_MS);
        },
        async takeState(state) {
            const raw = await redis.getdel(`wb:oauth:${state}`);
            return raw ? (JSON.parse(raw) as OAuthState) : null;
        },
        async upsertUser(p) {
            const loginKey = `wb:login:${p.provider}:${p.subject}`;
            // NX: two first sign-ins racing end up with the same uid.
            await redis.set(loginKey, newUid(), "NX");
            const uid = (await redis.get(loginKey))!;
            const key = `wb:user:${uid}`;
            await redis.hsetnx(key, "created", String(now()));
            await redis.hset(key, { id: uid, name: p.name, email: p.email ?? "", avatar: p.avatar ?? "" });
            return (await this.getUser(uid))!;
        },
        async getUser(uid) {
            const h = await redis.hgetall(`wb:user:${uid}`);
            if (!h.id) return null;
            return { id: h.id, name: h.name ?? "", email: h.email || null, avatar: h.avatar || null, created: Number(h.created) };
        },
        async createSession(uid) {
            const token = newToken();
            const key = `wb:sess:${hashToken(token)}`;
            const t = String(now());
            await redis.multi().hset(key, { uid, created: t, touched: t }).pexpire(key, IDLE_MS).exec();
            return token;
        },
        async getSession(token) {
            const hash = hashToken(token);
            const key = `wb:sess:${hash}`;
            const s = await redis.hgetall(key);
            if (!s.uid) return null; // unknown, or expired by TTL (the idle limit)
            const t = now();
            if (t - Number(s.created) > ABSOLUTE_MS) {
                await redis.del(key);
                return null;
            }
            if (t - Number(s.touched) > TOUCH_EVERY_MS) {
                await redis.multi().hset(key, "touched", String(t)).pexpire(key, IDLE_MS).exec();
            }
            return { hash, uid: s.uid };
        },
        async deleteSession(token) {
            const hash = hashToken(token);
            if (await redis.del(`wb:sess:${hash}`)) await redis.publish(REVOKE_CHANNEL, hash);
        },
    };
}

// ---------------------------------------------------------------- providers

export type ProviderKeys = { clientId: string; clientSecret: string };
type Fetch = typeof globalThis.fetch;

type Provider = {
    authorizeUrl(keys: ProviderKeys, redirectUri: string, state: string, challenge: string): string;
    exchange(keys: ProviderKeys, code: string, verifier: string, redirectUri: string, fetch: Fetch): Promise<Profile>;
};

async function json(res: Response, what: string): Promise<Record<string, unknown>> {
    if (!res.ok) throw new Error(`${what}: HTTP ${res.status}`);
    const body = (await res.json()) as Record<string, unknown>;
    if (typeof body.error === "string") throw new Error(`${what}: ${body.error}`);
    return body;
}

const str = (v: unknown, max = 200) => (typeof v === "string" && v.length > 0 ? v.slice(0, max) : null);

// docs.github.com: Apps → OAuth apps → Authorizing OAuth apps; REST → Users, Emails.
const github: Provider = {
    authorizeUrl({ clientId }, redirectUri, state, challenge) {
        const q = new URLSearchParams({
            client_id: clientId, redirect_uri: redirectUri, scope: "user:email", state,
            code_challenge: challenge, code_challenge_method: "S256",
        });
        return `https://github.com/login/oauth/authorize?${q}`;
    },
    async exchange({ clientId, clientSecret }, code, verifier, redirectUri, fetch) {
        const token = await json(
            await fetch("https://github.com/login/oauth/access_token", {
                method: "POST",
                headers: { accept: "application/json" },
                body: new URLSearchParams({
                    client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri, code_verifier: verifier,
                }),
            }),
            "github token",
        );
        const access = str(token.access_token, 1000);
        if (!access) throw new Error("github token: no access_token");
        const headers = {
            authorization: `Bearer ${access}`,
            accept: "application/vnd.github+json",
            "x-github-api-version": "2026-03-10",
            "user-agent": "whiteboard",
        };
        const user = await json(await fetch("https://api.github.com/user", { headers }), "github user");
        if (typeof user.id !== "number") throw new Error("github user: no id");
        let email: string | null = null;
        const emails = await fetch("https://api.github.com/user/emails", { headers });
        if (emails.ok) {
            const list = (await emails.json()) as { email?: unknown; primary?: unknown; verified?: unknown }[];
            email = str(list.find((e) => e.primary === true && e.verified === true)?.email);
        }
        return {
            provider: "github",
            subject: String(user.id),
            name: str(user.name, 40) ?? str(user.login, 40) ?? "GitHub user",
            email,
            avatar: str(user.avatar_url, 500),
        };
    },
};

// accounts.google.com/.well-known/openid-configuration: these endpoints, S256 supported.
const google: Provider = {
    authorizeUrl({ clientId }, redirectUri, state, challenge) {
        const q = new URLSearchParams({
            client_id: clientId, redirect_uri: redirectUri, response_type: "code", scope: "openid email profile",
            state, code_challenge: challenge, code_challenge_method: "S256", prompt: "select_account",
        });
        return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
    },
    async exchange({ clientId, clientSecret }, code, verifier, redirectUri, fetch) {
        const token = await json(
            await fetch("https://oauth2.googleapis.com/token", {
                method: "POST",
                body: new URLSearchParams({
                    client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri,
                    grant_type: "authorization_code", code_verifier: verifier,
                }),
            }),
            "google token",
        );
        const access = str(token.access_token, 4000);
        if (!access) throw new Error("google token: no access_token");
        const info = await json(
            await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: `Bearer ${access}` } }),
            "google userinfo",
        );
        const sub = str(info.sub);
        if (!sub) throw new Error("google userinfo: no sub");
        return {
            provider: "google",
            subject: sub,
            name: str(info.name, 40) ?? "Google user",
            email: info.email_verified === true ? str(info.email) : null,
            avatar: str(info.picture, 500),
        };
    },
};

const PROVIDERS: Record<ProviderId, Provider> = { github, google };

// ---------------------------------------------------------------- config

export type AuthConfig = {
    /** Where the site is served from: redirect URIs are built from it, never from `Host`. */
    publicOrigin: string | null;
    keys: Partial<Record<ProviderId, ProviderKeys>>;
    fetch: Fetch;
};

export function configFromEnv(env = process.env): AuthConfig {
    const keys: AuthConfig["keys"] = {};
    for (const id of ["github", "google"] as const) {
        const clientId = env[`${id.toUpperCase()}_CLIENT_ID`];
        const clientSecret = env[`${id.toUpperCase()}_CLIENT_SECRET`];
        if (clientId && clientSecret) keys[id] = { clientId, clientSecret };
    }
    return { publicOrigin: env.PUBLIC_ORIGIN?.replace(/\/+$/, "") || null, keys, fetch: globalThis.fetch };
}

/** Providers people can sign in with here: keys set, and an origin to come back to. */
export const offered = (cfg: AuthConfig): ProviderId[] =>
    cfg.publicOrigin ? (Object.keys(cfg.keys) as ProviderId[]).filter((id) => id in PROVIDERS) : [];

// ---------------------------------------------------------------- cookies

/** `__Host-` needs `Secure`, which plain-http dev can't have; there the cookie is `sid`. */
const secure = (cfg: AuthConfig) => !cfg.publicOrigin?.startsWith("http:");
export const cookieName = (cfg: AuthConfig) => (secure(cfg) ? "__Host-sid" : "sid");

function sessionCookie(cfg: AuthConfig, token: string, maxAgeS: number): string {
    return [
        `${cookieName(cfg)}=${token}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAgeS}`,
        ...(secure(cfg) ? ["Secure"] : []),
    ].join("; ");
}

export function readCookie(header: string | undefined, name: string): string | null {
    for (const part of (header ?? "").split(";")) {
        const eq = part.indexOf("=");
        if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || null;
    }
    return null;
}

/**
 * Was this request made by a page on this site? Browsers always send `Origin` on a
 * WebSocket handshake and on a cross-site POST, so a mismatch or a missing one is
 * refused (OWASP CSRF Cheat Sheet, "Checking the Origin Header"; it also stops
 * cross-site WebSocket hijacking).
 */
export function sameOrigin(req: http.IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (!origin || origin === "null") return false;
    try {
        return new URL(origin).host === req.headers.host;
    } catch {
        return false;
    }
}

// ---------------------------------------------------------------- who is this?

export type Identity = { session: Session; user: UserRecord };

export async function identify(store: AuthStore, cfg: AuthConfig, req: http.IncomingMessage): Promise<Identity | null> {
    const token = readCookie(req.headers.cookie, cookieName(cfg));
    if (!token) return null;
    const session = await store.getSession(token);
    if (!session) return null;
    const user = await store.getUser(session.uid);
    return user ? { session, user } : null;
}

export const toMe = (u: UserRecord): Me => ({ id: u.id, name: u.name, color: colorFor(u.id), avatar: u.avatar });

// ---------------------------------------------------------------- routes

export function send(res: http.ServerResponse, status: number, body?: unknown, headers: http.OutgoingHttpHeaders = {}) {
    res.writeHead(status, {
        "cache-control": "no-store",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
    });
    res.end(body === undefined ? undefined : JSON.stringify(body));
}

const redirect = (res: http.ServerResponse, location: string, headers: http.OutgoingHttpHeaders = {}) =>
    send(res, 302, undefined, { location, ...headers });

/**
 * The path asked for. Vercel rewrites /api/auth/* and /api/me to the api/ws function
 * and passes the original as `__route` (vercel.json); plain Node sees the real path.
 */
export function routeOf(req: http.IncomingMessage): URL {
    const url = new URL(req.url ?? "/", "http://x.invalid");
    const route = url.searchParams.get("__route");
    if (route) {
        url.pathname = `/api/${route.replace(/^\/+/, "")}`;
        url.searchParams.delete("__route");
    }
    return url;
}

/** Every plain HTTP request. Returns false if it isn't an auth route. */
export async function handleHttp(
    store: AuthStore,
    cfg: AuthConfig,
    req: http.IncomingMessage,
    res: http.ServerResponse,
): Promise<boolean> {
    const url = routeOf(req);
    const path = url.pathname;

    if (path === "/api/me" && req.method === "GET") {
        const who = await identify(store, cfg, req);
        const body: MeResponse = { user: who ? toMe(who.user) : null, providers: offered(cfg) };
        send(res, who ? 200 : 401, body);
        return true;
    }

    if (path === "/api/auth/start" && req.method === "GET") {
        const provider = url.searchParams.get("provider") as ProviderId | null;
        const keys = provider && offered(cfg).includes(provider) ? cfg.keys[provider] : undefined;
        if (!provider || !keys) {
            redirect(res, "/?auth_error=provider");
            return true;
        }
        const state = newToken();
        const verifier = newToken();
        await store.saveState(state, { provider, verifier, returnTo: safeReturnTo(url.searchParams.get("returnTo")) });
        const redirectUri = `${cfg.publicOrigin}/api/auth/callback/${provider}`;
        redirect(res, PROVIDERS[provider].authorizeUrl(keys, redirectUri, state, pkceChallenge(verifier)));
        return true;
    }

    const callback = /^\/api\/auth\/callback\/([a-z]+)$/.exec(path);
    if (callback && req.method === "GET") {
        const provider = callback[1] as ProviderId;
        const fail = (code: string) => redirect(res, `/?auth_error=${code}`);
        if (url.searchParams.get("error")) return (fail("denied"), true); // the user said no at the provider
        const keys = offered(cfg).includes(provider) ? cfg.keys[provider] : undefined;
        if (!keys) return (fail("provider"), true);
        const state = url.searchParams.get("state");
        const code = url.searchParams.get("code");
        const saved = state ? await store.takeState(state) : null;
        if (!saved || saved.provider !== provider || !code) return (fail("state"), true);
        let profile: Profile;
        try {
            const redirectUri = `${cfg.publicOrigin}/api/auth/callback/${provider}`;
            profile = await PROVIDERS[provider].exchange(keys, code, saved.verifier, redirectUri, cfg.fetch);
        } catch (e) {
            console.error("[auth]", (e as Error).message);
            return (fail("provider_error"), true);
        }
        const user = await store.upsertUser(profile);
        const token = await store.createSession(user.id);
        redirect(res, saved.returnTo, { "set-cookie": sessionCookie(cfg, token, Math.floor(ABSOLUTE_MS / 1000)) });
        return true;
    }

    if (path === "/api/auth/signout" && req.method === "POST") {
        if (!sameOrigin(req)) return (send(res, 403, { error: "origin" }), true);
        const token = readCookie(req.headers.cookie, cookieName(cfg));
        if (token) await store.deleteSession(token);
        send(res, 204, undefined, { "set-cookie": sessionCookie(cfg, "", 0) });
        return true;
    }

    return false;
}
