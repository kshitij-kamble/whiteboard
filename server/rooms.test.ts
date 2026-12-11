// Rooms slice 1 (ADR 0006, arc rooms-and-invites prep §5): create a room, My rooms,
// only members get in, and old boards are claimed by whoever opens them first.
// Run on one in-memory server and on two instances sharing Redis.

import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { afterAll, describe, expect, test } from "vitest";
import { cleanRoomName } from "../api/_lib/rooms.ts";
import type { SyncServer } from "../api/ws.ts";
import type { CreateRoomResponse, RoomsResponse, Shape } from "../shared/protocol.ts";
import { REDIS_URL, connect, redisUp, request, serve, signIn, tick, tryJoin } from "./helpers.ts";

const rect = (id = "r"): Shape => ({ id, type: "rect", x: 0, y: 0, w: 10, h: 10, stroke: "#000", fill: false, strokeWidth: 2, z: 0 });

test("room names: trimmed, empty becomes the default, over 80 refused", () => {
    expect(cleanRoomName("  Plans  ")).toBe("Plans");
    expect(cleanRoomName("   ")).toBe("Untitled board");
    expect(cleanRoomName("x".repeat(80))).toBe("x".repeat(80));
    expect(cleanRoomName("x".repeat(81))).toBeNull();
});

describe.each([
    { mode: "in memory", redis: false },
    { mode: "two instances sharing Redis", redis: true },
])("rooms: $mode", ({ redis }) => {
    const t = redis && !redisUp ? test.skip : test;
    const opts = redis ? { redisUrl: REDIS_URL } : {};
    const wait = redis ? 120 : 40;
    const servers: SyncServer[] = [];

    /** One server, or two sharing Redis: `one` creates, `two` is "another instance". */
    async function setup() {
        const one = await serve(opts);
        const two = redis ? await serve(opts) : one;
        servers.push(one.server, two.server);
        return { one, two };
    }
    afterAll(() => {
        for (const s of new Set(servers)) s.close();
    });

    const create = async (url: string, cookie: string, name: string) => {
        const res = await request(url, "/api/rooms", { method: "POST", cookie, body: JSON.stringify({ name }) });
        expect(res.status).toBe(201);
        return (res.json as CreateRoomResponse).room;
    };
    const list = async (url: string, cookie: string) => {
        const res = await request(url, "/api/rooms", { cookie });
        expect(res.status).toBe(200);
        return (res.json as RoomsResponse).rooms;
    };

    /** A board with data and no room, saved in the pre-ADR-0004 format (Redis only). */
    async function oldBoard(): Promise<string> {
        const board = `old-${randomUUID().slice(0, 8)}`;
        const r = new Redis(REDIS_URL);
        await r.hset(`wb:board:${board}`, "r", JSON.stringify(rect()));
        r.disconnect();
        return board;
    }

    t("1. creating a room lists it for its owner, and not for anyone else", async () => {
        const { one, two } = await setup();
        const a = await signIn(one.server);
        const b = await signIn(one.server);
        const room = await create(one.url, a.cookie, "  Sprint plan ");
        expect(room).toMatchObject({ name: "Sprint plan", role: "owner" });
        expect(room.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
        expect(await list(two.url, a.cookie)).toEqual([room]);
        expect(await list(two.url, b.cookie)).toEqual([]);
    });

    t("2. My rooms is the same from another session (another device), newest first", async () => {
        const { one, two } = await setup();
        const subject = randomUUID();
        const phone = await signIn(one.server, subject);
        const laptop = await signIn(one.server, subject);
        const first = await create(one.url, laptop.cookie, "First");
        await tick(5);
        const second = await create(one.url, laptop.cookie, "Second");
        expect((await list(two.url, phone.cookie)).map((r) => r.id)).toEqual([second.id, first.id]);
    });

    t("3. the owner joins and is told the role and the room's name", async () => {
        const { one, two } = await setup();
        const a = await signIn(one.server);
        const room = await create(one.url, a.cookie, "Plans");
        const j = await tryJoin(two.url, room.id, a.cookie);
        expect(j.closed).toBeNull();
        expect(j.snapshot).toMatchObject({ role: "owner", room: { name: "Plans" }, shapes: [] });
        j.ws.close();
    });

    t("4. someone else is turned away with 4403 and hears nothing, even while the owner draws", async () => {
        const { one, two } = await setup();
        const a = await signIn(one.server);
        const b = await signIn(one.server);
        const room = await create(one.url, a.cookie, "Private");
        const owner = await connect(one.url, room.id, a.cookie);
        owner.doc.commit([rect()], []);
        owner.doc.flush();
        const stranger = tryJoin(two.url, room.id, b.cookie, wait);
        owner.doc.commit([rect("s")], []);
        owner.doc.flush();
        const j = await stranger;
        expect(j.closed).toBe(4403);
        expect(j.heard).toEqual([]);
        owner.close();
    });

    t("5. a board id with no data and no room is turned away, and stays unclaimed", async () => {
        const { one, two } = await setup();
        const a = await signIn(one.server);
        const board = `none-${randomUUID().slice(0, 8)}`;
        expect((await tryJoin(two.url, board, a.cookie)).closed).toBe(4403);
        expect((await tryJoin(one.url, board, a.cookie)).closed).toBe(4403); // looking didn't create it (align A1)
        expect(await list(one.url, a.cookie)).toEqual([]);
    });

    // Claiming needs a board with data and no room. Redis can make one directly (the
    // old format); in memory a board only gets data through a room, so these run on Redis.
    const claimTest = redis && redisUp ? test : test.skip;

    claimTest("6. an old board goes to the first person who opens it; the next is turned away", async () => {
        const { one, two } = await setup();
        const board = await oldBoard();
        const a = await signIn(one.server);
        const b = await signIn(one.server);
        const j = await tryJoin(one.url, board, a.cookie);
        expect(j.snapshot).toMatchObject({ role: "owner", room: { name: "Untitled board" } });
        expect(j.snapshot?.shapes).toEqual([rect()]);
        expect((await list(two.url, a.cookie)).map((r) => r.id)).toEqual([board]);
        expect((await tryJoin(two.url, board, b.cookie)).closed).toBe(4403);
        j.ws.close();
    });

    claimTest("7. two people opening an old board at once: exactly one owner", async () => {
        const { one, two } = await setup();
        for (let run = 0; run < 10; run++) {
            const board = await oldBoard();
            const a = await signIn(one.server);
            const b = await signIn(one.server);
            const [ja, jb] = await Promise.all([tryJoin(one.url, board, a.cookie), tryJoin(two.url, board, b.cookie)]);
            const owners = [ja, jb].filter((j) => j.snapshot?.role === "owner");
            const refused = [ja, jb].filter((j) => j.closed === 4403);
            expect([owners.length, refused.length]).toEqual([1, 1]);
            ja.ws.close();
            jb.ws.close();
        }
    });

    claimTest("8. an old board never opened since ADR 0004 is claimed, then migrated and loaded", async () => {
        const { one } = await setup();
        const board = await oldBoard();
        const a = await signIn(one.server);
        const c = await connect(one.url, board, a.cookie);
        expect(c.doc.get("r")).toEqual(rect());
        const r = new Redis(REDIS_URL);
        expect(await r.exists(`wb:board:${board}`)).toBe(0);
        expect(await r.hget(`wb:members:${board}`, a.uid)).toBe("owner");
        r.disconnect();
        c.close();
    });

    t("9. creating a room: signed out 401, another site 403, a name over 80 is 400, empty gets the default", async () => {
        const { one } = await setup();
        const a = await signIn(one.server);
        const post = (o: Parameters<typeof request>[2]) => request(one.url, "/api/rooms", { method: "POST", ...o });
        expect((await post({ body: '{"name":"x"}' })).status).toBe(401);
        expect((await post({ cookie: a.cookie, origin: "https://evil.example", body: '{"name":"x"}' })).status).toBe(403);
        expect((await post({ cookie: a.cookie, origin: null, body: '{"name":"x"}' })).status).toBe(403);
        expect((await post({ cookie: a.cookie, body: JSON.stringify({ name: "x".repeat(81) }) })).status).toBe(400);
        expect((await post({ cookie: a.cookie, body: "{nope" })).status).toBe(400);
        expect((await post({ cookie: a.cookie, body: JSON.stringify({ name: 5 }) })).status).toBe(400);
        expect((await post({ cookie: a.cookie, body: JSON.stringify({ name: "x".repeat(2000) }) })).status).toBe(413);
        expect(((await post({ cookie: a.cookie, body: '{"name":""}' })).json as CreateRoomResponse).room.name).toBe("Untitled board");
        expect((await request(one.url, "/api/rooms")).status).toBe(401);
        expect(await list(one.url, a.cookie)).toHaveLength(1); // only the one that succeeded
    });
});

// The memory twin's claim, unit-tested directly: no server needed to have data without a room.
test("memory store: claims a board that has data and no room, once", async () => {
    const { memoryRoomStore } = await import("../api/_lib/rooms.ts");
    const withData = new Set(["old1"]);
    const rooms = memoryRoomStore((id) => withData.has(id));
    expect(await rooms.access("old1", "u1")).toEqual({ role: "owner", name: "Untitled board" });
    expect(await rooms.access("old1", "u2")).toBeNull();
    expect(await rooms.access("nothing", "u1")).toBeNull();
    const [a, b] = await Promise.all([rooms.access("old1", "u1"), rooms.access("old1", "u2")]);
    expect([a?.role, b]).toEqual(["owner", null]);
    expect((await rooms.list("u1")).map((r) => r.id)).toEqual(["old1"]);
});
