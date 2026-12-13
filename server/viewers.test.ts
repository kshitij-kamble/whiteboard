// Rooms slice 3 (ADR 0006, arc rooms-and-invites prep "Slice 3" §5): view-only members.
// The owner makes a viewer link; a viewer sees every change live, and the store refuses
// their batches: acked with `refused`, never applied, never recorded, so a resend is
// refused again. Run on one in-memory server and on two instances sharing Redis.

import { Redis } from "ioredis";
import { afterAll, describe, expect, test } from "vitest";
import type { SyncServer } from "../api/ws.ts";
import type {
    AcceptInviteResponse, CreateInviteResponse, CreateRoomResponse, InvitesResponse, RoomsResponse, Shape,
} from "../shared/protocol.ts";
import { REDIS_URL, connect, redisUp, request, serve, signIn, tick, tryJoin } from "./helpers.ts";

const rect = (id = "r"): Shape => ({ id, type: "rect", x: 0, y: 0, w: 10, h: 10, stroke: "#000", fill: false, strokeWidth: 2, z: 0 });

describe.each([
    { mode: "in memory", redis: false },
    { mode: "two instances sharing Redis", redis: true },
])("viewers: $mode", ({ redis }) => {
    const t = redis && !redisUp ? test.skip : test;
    const redisOnly = redis && redisUp ? test : test.skip;
    const wait = redis ? 150 : 40;
    const servers: SyncServer[] = [];

    /** A room "Plans" owned by A, with B an editor and C a viewer. `one` and `two` share Redis, or are the same. */
    async function setup() {
        const opts = redis ? { redisUrl: REDIS_URL } : {};
        const one = await serve(opts);
        const two = redis ? await serve(opts) : one;
        servers.push(one.server, two.server);
        const a = await signIn(one.server);
        const res = await request(one.url, "/api/rooms", { method: "POST", cookie: a.cookie, body: '{"name":"Plans"}' });
        const room = (res.json as CreateRoomResponse).room;
        const editLink = await link(one.url, room.id, a.cookie, "editor");
        const viewLink = await link(one.url, room.id, a.cookie, "viewer");
        const b = await signIn(one.server);
        const c = await signIn(one.server);
        await accepted(one.url, b.cookie, editLink.token);
        await accepted(two.url, c.cookie, viewLink.token);
        return { one, two, a, b, c, room, editLink, viewLink };
    }
    afterAll(() => {
        for (const s of new Set(servers)) s.close();
    });

    const invitesPath = (id: string) => `/api/rooms/${id}/invites`;
    const link = async (url: string, id: string, cookie: string, role: string) => {
        const res = await request(url, invitesPath(id), { method: "POST", cookie, body: JSON.stringify({ role }) });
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
    const roleIn = async (url: string, cookie: string, id: string) =>
        ((await request(url, "/api/rooms", { cookie })).json as RoomsResponse).rooms.find((r) => r.id === id)?.role;
    const draw = (cl: { doc: { commit(s: Shape[], d: string[]): void; flush(): void } }, id: string) => {
        cl.doc.commit([rect(id)], []);
        cl.doc.flush();
    };
    const shapesOnFreshJoin = async (url: string, id: string, cookie: string) => {
        const j = await tryJoin(url, id, cookie);
        j.ws.close();
        return j.snapshot!.shapes.map((s) => s.id);
    };

    t("1. the owner makes a viewer link; both roles are listed; resetting one leaves the other", async () => {
        const { one, a, room, editLink, viewLink } = await setup();
        expect(viewLink.role).toBe("viewer");
        const listed = (await request(one.url, invitesPath(room.id), { cookie: a.cookie })).json as InvitesResponse;
        expect(listed.invites.map((i) => i.role).sort()).toEqual(["editor", "viewer"]);
        const fresh = await link(one.url, room.id, a.cookie, "viewer");
        const d = await signIn(one.server);
        expect((await accept(one.url, d.cookie, viewLink.token)).status).toBe(404); // replaced
        expect((await accepted(one.url, d.cookie, editLink.token)).role).toBe("editor"); // untouched
        const e = await signIn(one.server);
        expect((await accepted(one.url, e.cookie, fresh.token)).role).toBe("viewer");
    });

    t("2. accepting a viewer link: 'viewer' in My rooms and in the snapshot", async () => {
        const { one, two, c, room } = await setup();
        expect(await roleIn(one.url, c.cookie, room.id)).toBe("viewer");
        const j = await tryJoin(two.url, room.id, c.cookie);
        expect(j.snapshot).toMatchObject({ role: "viewer", room: { name: "Plans" } });
        j.ws.close();
    });

    t("3. two clients: the owner draws, the viewer sees it", async () => {
        const { one, two, a, c, room } = await setup();
        const owner = await connect(one.url, room.id, a.cookie);
        const viewer = await connect(two.url, room.id, c.cookie);
        draw(owner, "fromOwner");
        await tick(wait);
        expect(viewer.doc.get("fromOwner")).toEqual(rect("fromOwner"));
        owner.close();
        viewer.close();
    });

    t("4. the viewer's batch is refused: acked with `refused`, gone from their screen, never seen by others or stored", async () => {
        const { one, two, a, c, room } = await setup();
        const owner = await connect(one.url, room.id, a.cookie);
        const viewer = await connect(two.url, room.id, c.cookie);
        draw(viewer, "fromViewer");
        expect(viewer.doc.get("fromViewer")).toBeDefined(); // shown at once, like any local edit
        await tick(wait);
        expect(viewer.acks).toEqual([{ batch: 1, refused: true }]);
        expect(viewer.doc.get("fromViewer")).toBeUndefined();
        expect(viewer.doc.canUndo()).toBe(false);
        expect(owner.doc.get("fromViewer")).toBeUndefined();
        expect(owner.acks).toEqual([]);
        expect(await shapesOnFreshJoin(one.url, room.id, a.cookie)).toEqual([]);
        owner.close();
        viewer.close();
    });

    t("5. a refused batch stays refused when it's resent after a reconnect", async () => {
        const { two, c, room } = await setup();
        const viewer = await connect(two.url, room.id, c.cookie);
        viewer.hold = true; // the refusal is on its way, but this client never hears it…
        draw(viewer, "fromViewer");
        await tick(wait);
        viewer.drop(); // …because the socket drops
        await viewer.reconnect(); // the snapshot says batch 1 didn't land, so it's resent
        await tick(wait);
        expect(viewer.acks).toEqual([{ batch: 1, refused: true }]);
        expect(viewer.doc.get("fromViewer")).toBeUndefined();
        expect(await shapesOnFreshJoin(two.url, room.id, c.cookie)).toEqual([]);
        viewer.close();
    });

    t("6. a refusal doesn't move the board's order; the owner's next batch applies as usual", async () => {
        const { one, two, a, c, room } = await setup();
        const owner = await connect(one.url, room.id, a.cookie);
        const viewer = await connect(two.url, room.id, c.cookie);
        draw(owner, "first");
        await tick(wait);
        const r = redis ? new Redis(REDIS_URL) : null;
        const seqBefore = await r?.get(`wb:seq:${room.id}`);
        draw(viewer, "refused");
        await tick(wait);
        expect(await r?.get(`wb:seq:${room.id}`)).toBe(seqBefore);
        r?.disconnect();
        draw(owner, "second");
        await tick(wait);
        expect(owner.acks).toEqual([{ batch: 1, refused: false }, { batch: 2, refused: false }]);
        expect(viewer.doc.get("second")).toEqual(rect("second"));
        expect((await shapesOnFreshJoin(one.url, room.id, a.cookie)).sort()).toEqual(["first", "second"]);
        owner.close();
        viewer.close();
    });

    t("7. accepting never lowers a role; a viewer given an editor link can draw, on the same socket", async () => {
        const { one, two, b, c, room, editLink, viewLink } = await setup();
        expect((await accepted(one.url, b.cookie, viewLink.token)).role).toBe("editor");
        expect(await roleIn(one.url, b.cookie, room.id)).toBe("editor");
        const viewer = await connect(two.url, room.id, c.cookie);
        expect((await accepted(one.url, c.cookie, editLink.token)).role).toBe("editor");
        draw(viewer, "nowEditor"); // the socket joined as a viewer: the store checks the role now
        await tick(wait);
        expect(viewer.acks).toEqual([{ batch: 1, refused: false }]);
        expect(await shapesOnFreshJoin(one.url, room.id, c.cookie)).toEqual(["nowEditor"]);
        viewer.close();
    });

    redisOnly("8. a member whose membership is gone has their batch refused (stand-in for removal)", async () => {
        const { one, b, room } = await setup();
        const editor = await connect(one.url, room.id, b.cookie);
        const r = new Redis(REDIS_URL);
        await r.hdel(`wb:members:${room.id}`, b.uid);
        r.disconnect();
        draw(editor, "afterRemoval");
        await tick(wait);
        expect(editor.acks).toEqual([{ batch: 1, refused: true }]);
        expect(editor.doc.get("afterRemoval")).toBeUndefined();
        editor.close();
    });

    redisOnly("9. across instances: the viewer's batch is refused on one while the owner's applies on the other", async () => {
        const { one, two, a, c, room } = await setup();
        const owner = await connect(one.url, room.id, a.cookie);
        const viewer = await connect(two.url, room.id, c.cookie);
        draw(viewer, "fromViewer");
        draw(owner, "fromOwner");
        await tick(wait);
        expect(viewer.acks).toEqual([{ batch: 1, refused: true }]);
        expect(owner.acks).toEqual([{ batch: 1, refused: false }]);
        expect(viewer.doc.get("fromOwner")).toEqual(rect("fromOwner"));
        expect(owner.doc.get("fromViewer")).toBeUndefined();
        owner.close();
        viewer.close();
    });
});
