// Rooms slice 2 (ADR 0006, arc rooms-and-invites prep §5): the owner makes an invite
// link, whoever accepts it becomes an editor, sees the room in My rooms and draws live
// with the owner. Links are shown once, stored hashed, multi-use, reset by replacing,
// and expire after 7 days. Run on one in-memory server and on two instances sharing Redis.

import { Redis } from "ioredis";
import { afterAll, describe, expect, test } from "vitest";
import type { SyncServer } from "../api/ws.ts";
import type {
    AcceptInviteResponse, CreateInviteResponse, CreateRoomResponse, InvitesResponse, RoomSummary, RoomsResponse, Shape,
} from "../shared/protocol.ts";
import { INVITE_TTL_MS } from "../shared/protocol.ts";
import { REDIS_URL, connect, redisUp, request, serve, signIn, tick, tryJoin } from "./helpers.ts";

const rect = (id = "r"): Shape => ({ id, type: "rect", x: 0, y: 0, w: 10, h: 10, stroke: "#000", fill: false, strokeWidth: 2, z: 0 });

describe.each([
    { mode: "in memory", redis: false },
    { mode: "two instances sharing Redis", redis: true },
])("invites: $mode", ({ redis }) => {
    const t = redis && !redisUp ? test.skip : test;
    const redisOnly = redis && redisUp ? test : test.skip;
    const wait = redis ? 150 : 40;
    const servers: SyncServer[] = [];

    /**
     * One server, or two sharing Redis. `later(ms)` moves both servers' clock forward.
     * The clock stays real time plus a skew, never a fixed date: Redis expires invite
     * keys by its own clock (align P9).
     */
    async function setup() {
        let skew = 0;
        const opts = { ...(redis ? { redisUrl: REDIS_URL } : {}), now: () => Date.now() + skew };
        const one = await serve(opts);
        const two = redis ? await serve(opts) : one;
        servers.push(one.server, two.server);
        const owner = await signIn(one.server);
        const res = await request(one.url, "/api/rooms", { method: "POST", cookie: owner.cookie, body: '{"name":"Plans"}' });
        const room = (res.json as CreateRoomResponse).room;
        return { one, two, owner, room, later: (ms: number) => void (skew += ms) };
    }
    afterAll(() => {
        for (const s of new Set(servers)) s.close();
    });

    const invitesPath = (id: string) => `/api/rooms/${id}/invites`;
    const makeLink = (url: string, id: string, cookie: string, role = "editor") =>
        request(url, invitesPath(id), { method: "POST", cookie, body: JSON.stringify({ role }) });
    const link = async (url: string, id: string, cookie: string) => {
        const res = await makeLink(url, id, cookie);
        expect(res.status).toBe(201);
        return res.json as CreateInviteResponse;
    };
    const accept = (url: string, cookie: string, token: string) =>
        request(url, "/api/invites/accept", { method: "POST", cookie, body: JSON.stringify({ token }) });
    const accepted = async (url: string, cookie: string, token: string) => {
        const res = await accept(url, cookie, token);
        expect(res.status).toBe(200);
        return (res.json as AcceptInviteResponse).room;
    };
    const list = async (url: string, cookie: string) =>
        ((await request(url, "/api/rooms", { cookie })).json as RoomsResponse).rooms;

    t("1. the owner makes an editor link; listing shows when it expires, never the token", async () => {
        const { one, two, owner, room } = await setup();
        const before = Date.now();
        const made = await link(one.url, room.id, owner.cookie);
        expect(made.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(made.role).toBe("editor");
        expect(made.expires).toBeGreaterThanOrEqual(before + INVITE_TTL_MS);
        expect(made.expires).toBeLessThanOrEqual(Date.now() + INVITE_TTL_MS);
        const res = await request(two.url, invitesPath(room.id), { cookie: owner.cookie });
        expect(res.status).toBe(200);
        expect(res.json as InvitesResponse).toEqual({ invites: [{ role: "editor", expires: made.expires }] });
        expect(JSON.stringify(res.json)).not.toContain(made.token);
    });

    t("2. only the owner makes or lists links; a room that doesn't exist looks the same", async () => {
        const { one, owner, room } = await setup();
        const editor = await signIn(one.server);
        const outsider = await signIn(one.server);
        await accepted(one.url, editor.cookie, (await link(one.url, room.id, owner.cookie)).token);
        for (const who of [editor, outsider]) {
            expect((await makeLink(one.url, room.id, who.cookie)).status).toBe(403);
            expect((await request(one.url, invitesPath(room.id), { cookie: who.cookie })).status).toBe(403);
        }
        expect((await makeLink(one.url, "nosuchroom", owner.cookie)).status).toBe(403);
        expect((await request(one.url, invitesPath("nosuchroom"), { cookie: owner.cookie })).status).toBe(403);
    });

    t("3. accepting makes you an editor: in My rooms, and the join says so", async () => {
        const { one, two, owner, room } = await setup();
        const b = await signIn(one.server);
        const { token } = await link(one.url, room.id, owner.cookie);
        const got = await accepted(two.url, b.cookie, token);
        expect(got).toMatchObject({ id: room.id, name: "Plans", role: "editor" });
        expect(await list(one.url, b.cookie)).toEqual([got]);
        const j = await tryJoin(one.url, room.id, b.cookie);
        expect(j.snapshot).toMatchObject({ role: "editor", room: { name: "Plans" } });
        j.ws.close();
    });

    t("4. two clients: the editor's drawing reaches the owner, and the owner's reaches the editor", async () => {
        const { one, two, owner, room } = await setup();
        const b = await signIn(one.server);
        await accepted(one.url, b.cookie, (await link(one.url, room.id, owner.cookie)).token);
        const a = await connect(one.url, room.id, owner.cookie);
        const e = await connect(two.url, room.id, b.cookie);
        e.doc.commit([rect("fromEditor")], []);
        e.doc.flush();
        await tick(wait);
        expect(a.doc.get("fromEditor")).toEqual(rect("fromEditor"));
        a.doc.commit([rect("fromOwner")], []);
        a.doc.flush();
        await tick(wait);
        expect(e.doc.get("fromOwner")).toEqual(rect("fromOwner"));
        a.close();
        e.close();
    });

    t("5. resetting kills the old link at once; whoever already joined stays a member", async () => {
        const { one, two, owner, room } = await setup();
        const b = await signIn(one.server);
        const c = await signIn(one.server);
        const old = await link(one.url, room.id, owner.cookie);
        await accepted(one.url, b.cookie, old.token);
        const fresh = await link(two.url, room.id, owner.cookie);
        expect(fresh.token).not.toBe(old.token);
        expect((await accept(one.url, c.cookie, old.token)).status).toBe(404);
        expect((await accepted(two.url, c.cookie, fresh.token)).role).toBe("editor");
        expect((await list(one.url, b.cookie)).map((r) => r.id)).toEqual([room.id]);
        const live = (await request(one.url, invitesPath(room.id), { cookie: owner.cookie })).json as InvitesResponse;
        expect(live.invites).toEqual([{ role: "editor", expires: fresh.expires }]);
    });

    t("6. a link stops working after 7 days, and stops being listed", async () => {
        const { one, two, owner, room, later } = await setup();
        const b = await signIn(one.server);
        const { token } = await link(one.url, room.id, owner.cookie);
        later(INVITE_TTL_MS - 60_000);
        const c = await signIn(one.server);
        expect((await accepted(two.url, c.cookie, token)).role).toBe("editor"); // still inside the week
        later(120_000);
        expect((await accept(two.url, b.cookie, token)).status).toBe(404);
        expect(((await request(one.url, invitesPath(room.id), { cookie: owner.cookie })).json as InvitesResponse).invites).toEqual([]);
    });

    t("7. one link works for more than one person", async () => {
        const { one, two, owner, room } = await setup();
        const { token } = await link(one.url, room.id, owner.cookie);
        const b = await signIn(one.server);
        const c = await signIn(one.server);
        const [rb, rc] = await Promise.all([accepted(one.url, b.cookie, token), accepted(two.url, c.cookie, token)]);
        expect([rb.role, rc.role]).toEqual(["editor", "editor"]);
    });

    t("8. roles never go down: the owner's own link keeps them owner; accepting twice changes nothing", async () => {
        const { one, owner, room } = await setup();
        const { token } = await link(one.url, room.id, owner.cookie);
        expect((await accepted(one.url, owner.cookie, token)).role).toBe("owner");
        expect((await tryJoin(one.url, room.id, owner.cookie)).snapshot?.role).toBe("owner");
        const b = await signIn(one.server);
        const first = await accepted(one.url, b.cookie, token);
        await tick(5);
        const again = await accepted(one.url, b.cookie, token);
        expect(again).toEqual(first); // same `joined`
        const ownerRooms: RoomSummary[] = await list(one.url, owner.cookie);
        expect(ownerRooms.map((r) => [r.id, r.role])).toEqual([[room.id, "owner"]]);
    });

    t("9. refusals: signed out, another site, viewer links (until slice 3), GET to accept, a made-up token", async () => {
        const { one, owner, room } = await setup();
        const b = await signIn(one.server);
        const { token } = await link(one.url, room.id, owner.cookie);
        const body = JSON.stringify({ token });
        const acceptWith = (o: Parameters<typeof request>[2]) => request(one.url, "/api/invites/accept", { method: "POST", ...o });
        expect((await acceptWith({ body })).status).toBe(401);
        expect((await acceptWith({ cookie: b.cookie, origin: "https://evil.example", body })).status).toBe(403);
        expect((await acceptWith({ cookie: b.cookie, origin: null, body })).status).toBe(403);
        expect((await acceptWith({ cookie: b.cookie, body: "{nope" })).status).toBe(400);
        expect((await acceptWith({ cookie: b.cookie, body: '{"token":5}' })).status).toBe(400);
        expect((await acceptWith({ cookie: b.cookie, body: JSON.stringify({ token: "x".repeat(2000) }) })).status).toBe(413);
        expect((await request(one.url, `/api/invites/accept?token=${token}`, { cookie: b.cookie })).status).toBe(405);
        expect((await accept(one.url, b.cookie, "made-up-token")).status).toBe(404);
        expect((await makeLink(one.url, room.id, owner.cookie, "viewer")).status).toBe(400);
        expect((await makeLink(one.url, room.id, owner.cookie, "owner")).status).toBe(400);
        expect((await request(one.url, invitesPath(room.id), { method: "POST", cookie: owner.cookie, origin: "https://evil.example", body: '{"role":"editor"}' })).status).toBe(403);
        expect(await list(one.url, b.cookie)).toEqual([]); // none of that made b a member
        expect((await tryJoin(one.url, room.id, b.cookie)).closed).toBe(4403);
    });

    redisOnly("10. Redis never holds the plaintext token, in any key or value", async () => {
        const { one, owner, room } = await setup();
        const { token } = await link(one.url, room.id, owner.cookie);
        const r = new Redis(REDIS_URL);
        let cursor = "0";
        let seen = 0;
        do {
            const [next, keys] = await r.scan(cursor, "COUNT", 500);
            cursor = next;
            // One round trip per batch, not per key: the shared test Redis
            // accumulates keys across runs, and per-key reads outgrow the timeout.
            const typeOf = keys.reduce((p, k) => p.type(k), r.pipeline());
            const types = ((await typeOf.exec()) ?? []).map(([, t]) => t as string);
            const read = keys.reduce((p, k, i) => {
                const type = types[i];
                return type === "hash" ? p.hgetall(k)
                    : type === "string" ? p.get(k)
                    : type === "zset" ? p.zrange(k, 0, -1)
                    : type === "set" ? p.smembers(k)
                    : type === "list" ? p.lrange(k, 0, -1)
                    : p.echo("");
            }, r.pipeline());
            const values = ((await read.exec()) ?? []).map(([, v]) => v);
            keys.forEach((key, i) => {
                seen++;
                expect(key).not.toContain(token);
                expect(JSON.stringify(values[i] ?? "")).not.toContain(token);
            });
        } while (cursor !== "0");
        expect(seen).toBeGreaterThan(0);
        expect(await r.exists(`wb:roominv:${room.id}`)).toBe(1);
        r.disconnect();
    });

    redisOnly("11. a link made through one instance is accepted through another", async () => {
        const { one, two, owner, room } = await setup();
        const b = await signIn(one.server);
        const { token } = await link(one.url, room.id, owner.cookie);
        expect((await accepted(two.url, b.cookie, token)).id).toBe(room.id);
        expect((await tryJoin(two.url, room.id, b.cookie)).snapshot?.role).toBe("editor");
    });
});

// The memory twin's "never lower a role", directly: addMember and accept agree.
test("memory store: addMember never lowers a role", async () => {
    const { memoryRoomStore } = await import("../api/_lib/rooms.ts");
    const rooms = memoryRoomStore(() => false);
    const room = await rooms.create("owner", "R");
    await rooms.addMember(room.id, "owner", "viewer");
    await rooms.addMember(room.id, "u", "editor");
    await rooms.addMember(room.id, "u", "viewer");
    expect(await rooms.access(room.id, "owner")).toMatchObject({ role: "owner" });
    expect(await rooms.access(room.id, "u")).toMatchObject({ role: "editor" });
});
