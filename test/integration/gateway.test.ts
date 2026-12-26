import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import Config from "../../src/config/Config.ts";
import DB from "../../src/db/DB.ts";
import Redis from "../../src/db/Redis.ts";
import { publish, streamKey } from "../../src/gateway/events.ts";
import { getHidingPosts, setHidingPosts } from "../../src/gateway/hiddenPosts.ts";
import { CloseCodes } from "../../src/gateway/protocol.ts";
import { saveRecovery, type Recovery } from "../../src/gateway/recovery.ts";
import { saveSnapshots } from "../../src/gateway/snapshots.ts";
import { archive } from "../../src/ingester/archive.ts";
import { closeSockets, reset, startService, stopService, TestSocket, tokenUser } from "../helpers.ts";

const PORT = 4201, BASE = `ws://127.0.0.1:${PORT}/ws`, URL = `${BASE}?v=2`;

let gateway: Bun.Subprocess | undefined;
beforeAll(async () => {
    await reset();
    // recheck quickly, so a revoked token can be seen being disconnected
    gateway = await startService("src/gateway/index.ts", `http://127.0.0.1:${PORT}`, { GATEWAY_PORT: String(PORT), GATEWAY_SESSION_RECHECK_INTERVAL: "300" });
});

afterAll(async () => stopService(gateway));
afterEach(closeSockets);

let token: string;
beforeEach(async () => {
    await reset();
    ({ token } = await tokenUser());
});

const post = (id: number): never => ({ id, change_seq: id, rating: "s", tags: { general: ["fox"] } }) as never;

describe("connecting", () => {
    test("anything but /ws and /health is a 404", async () => {
        const res = await fetch(`http://127.0.0.1:${PORT}/info`);
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: "not found, this is the gateway, it only has /ws" });
    });

    test("hello says what it needs", async () => {
        const socket = new TestSocket(URL);
        expect((await socket.next("hello")).d).toMatchObject({ version: 2, auth_required: true, private_events: ["dmail.create", "private_post_set.add_posts", "private_post_set.remove_posts"] });
    });

    test("hello has the version asked for", async () => {
        const socket = new TestSocket(URL);
        expect(await socket.next("hello")).toMatchObject({ d: { version: 2 } });
    });

    test("leaving the version out is closed before hello", async () => {
        for (const url of [BASE, `${BASE}?v=`, `${BASE}?version=2`]) {
            const socket = new TestSocket(url);
            expect(await socket.next("error")).toMatchObject({ d: { code: CloseCodes.UnsupportedVersion, message: "a protocol version is required, connect with ?v=2" } });
            expect((await socket.closedWith()).code).toBe(CloseCodes.UnsupportedVersion);
        }
    });

    test("an unsupported version is closed before hello", async () => {
        for (const v of ["1", "3", "nope"]) {
            const socket = new TestSocket(`${BASE}?v=${v}`);
            expect(await socket.next("error")).toMatchObject({ d: { code: CloseCodes.UnsupportedVersion } });
            expect((await socket.closedWith()).code).toBe(CloseCodes.UnsupportedVersion);
            expect(socket.messages.map(message => message.op)).toEqual(["error"]);
        }
    });

    test("identifying without auth fails", async () => {
        const socket = new TestSocket(URL);
        await socket.next("hello");
        socket.send("identify", { subscriptions: ["*"] });
        expect((await socket.closedWith()).code).toBe(CloseCodes.AuthenticationFailed);
    });

    test("a bad token fails", async () => {
        const socket = new TestSocket(URL);
        await socket.next("hello");
        socket.send("identify", { auth: { token: `${token}x` }, subscriptions: ["*"] });
        expect((await socket.closedWith()).code).toBe(CloseCodes.AuthenticationFailed);
    });

    test("a token gets ready", async () => {
        const socket = new TestSocket(URL);
        const ready = await socket.identify({ auth: { token }, subscriptions: ["post.*", "tag.update"] });
        expect(ready.d).toMatchObject({ user: { id: 1, name: "user_1" }, subscriptions: 2, replaying: false, recovery: null, slow_mode: null, hidden_posts: null });
    });

    test("ready only has a recovery while it's running, as clients are sent it", async () => {
        const base: Omit<Recovery, "status"> = { id: "r1", from: "2026-11-01T00:00:00.000Z", to: "2026-11-01T01:00:00.000Z", sources: ["posts"], events: 5, error: null, progress: { posts: { status: "done", events: 5, error: null } }, requested_at: "2026-11-01T02:00:00.000Z", requested_by: "an admin", started_at: "2026-11-01T02:00:00.000Z", finished_at: null };
        const readyRecovery = async (): Promise<unknown> => ((await new TestSocket(URL).identify({ auth: { token }, subscriptions: ["*"] })).d as { recovery: unknown }).recovery;
        await saveRecovery({ ...base, status: "running" });
        expect(await readyRecovery()).toEqual({ done: false, from: base.from, to: base.to, sources: ["posts"] });
        await saveRecovery({ ...base, status: "done", finished_at: "2026-11-01T03:00:00.000Z" });
        expect(await readyRecovery()).toBeNull();
        await Redis.send("DEL", [`${Config.redisPrefix}recovery`]);
    });

    test("bad subscriptions close the connection", async () => {
        const socket = new TestSocket(URL);
        await socket.next("hello");
        socket.send("identify", { auth: { token }, subscriptions: ["post.nope"] });
        expect((await socket.closedWith()).code).toBe(CloseCodes.InvalidSubscription);
    });

    test("private events need them turned on for the token", async () => {
        const socket = new TestSocket(URL);
        await socket.next("hello");
        socket.send("identify", { auth: { token }, subscriptions: ["dmail.create"] });
        expect((await socket.closedWith()).code).toBe(CloseCodes.InvalidSubscription);
    });

    test("unknown ops close the connection", async () => {
        const socket = new TestSocket(URL);
        await socket.identify({ auth: { token }, subscriptions: ["*"] });
        socket.send("nope");
        expect((await socket.closedWith()).code).toBe(CloseCodes.UnknownOP);
    });

    test("a revoked token is disconnected", async () => {
        const socket = new TestSocket(URL);
        await socket.identify({ auth: { token }, subscriptions: ["*"] });
        await DB`DELETE FROM gateway_tokens`;
        expect((await socket.closedWith()).code).toBe(CloseCodes.AuthenticationExpired);
    });
});

describe("events", () => {
    test("are sent to who's subscribed, with their context", async () => {
        const posts = new TestSocket(URL), tags = new TestSocket(URL);
        await posts.identify({ auth: { token }, subscriptions: ["post.*"] });
        await tags.identify({ auth: { token }, subscriptions: ["tag.update"] });
        const id = await publish("post.update", "2026-11-01T00:00:00Z", post(1), { updater_id: 5 });
        const dispatch = await posts.next("dispatch");
        expect(dispatch).toMatchObject({ s: id, t: "2026-11-01T00:00:00Z", d: { type: "post.update", recovered: false, private: false, data: { id: 1 }, context: { updater_id: 5 } } });
        expect(await tags.nothing("dispatch")).toBe(true);
    });

    test("filters", async () => {
        const socket = new TestSocket(URL);
        await socket.identify({ auth: { token }, subscriptions: [{ type: "post.update", filter: { updater_ids: [5] } }] });
        await publish("post.update", "2026-11-01T00:00:00Z", post(1), { updater_id: 6 });
        await publish("post.update", "2026-11-01T00:00:00Z", post(2), { updater_id: 5 });
        expect(await socket.next("dispatch")).toMatchObject({ d: { data: { id: 2 } } });
        expect(await socket.nothing("dispatch")).toBe(true);
    });

    test("about hidden posts are only sent to who asked for them", async () => {
        const plain = new TestSocket(URL), optedIn = new TestSocket(URL);
        await plain.identify({ auth: { token }, subscriptions: ["post_version.create"] });
        await optedIn.identify({ auth: { token }, subscriptions: ["post_version.create"], hidden_posts: true });
        await setHidingPosts();
        await setHidingPosts();
        await publish("post_version.create", "2026-11-01T00:00:00Z", { id: 1, post_id: 1 } as never, undefined, true);
        await publish("post_version.create", "2026-11-01T00:00:00Z", { id: 2, post_id: 2 } as never);
        for (const socket of [plain, optedIn]) expect(await socket.next("hidden_posts")).toMatchObject({ d: { notice: true, type: "hidden_posts", data: { enabled: true } } });
        expect(await optedIn.next("dispatch")).toMatchObject({ d: { hidden: true, data: { id: 1 } } });
        for (const socket of [plain, optedIn]) {
            expect(await socket.next("dispatch")).toMatchObject({ d: { hidden: false, data: { id: 2 } } });
            expect(await socket.nothing("hidden_posts")).toBe(true);
        }
        const late = await new TestSocket(URL).identify({ auth: { token }, subscriptions: [] });
        expect((late.d as { hidden_posts: unknown }).hidden_posts).toEqual(await getHidingPosts());
    });

    test("hidden_posts has to be a boolean", async () => {
        const socket = new TestSocket(URL);
        await socket.next("hello");
        socket.send("identify", { auth: { token }, subscriptions: [], hidden_posts: "yes" });
        expect((await socket.closedWith()).code).toBe(CloseCodes.DecodeError);
    });

    test("subscriptions can be changed", async () => {
        const socket = new TestSocket(URL);
        await socket.identify({ auth: { token }, subscriptions: ["tag.update"] });
        socket.send("subscribe", { subscriptions: ["post.update", "post.create"] });
        expect(await socket.next("subscribed")).toMatchObject({ d: { subscriptions: 2 } });
        await publish("post.update", "2026-11-01T00:00:00Z", post(1));
        expect(await socket.next("dispatch")).toMatchObject({ d: { type: "post.update" } });
    });

    test("replaying from a cursor sends what came after it", async () => {
        const first = await publish("post.update", "2026-11-01T00:00:00Z", post(1));
        await publish("tag.update", "2026-11-01T00:00:00Z", { id: 1 } as never);
        const third = await publish("post.update", "2026-11-01T00:00:00Z", post(3));
        const socket = new TestSocket(URL);
        const ready = await socket.identify({ auth: { token }, subscriptions: ["post.*"], cursor: first });
        expect(ready.d).toMatchObject({ replaying: true, cursor_expired: false });
        expect((await socket.next("dispatch")).s).toBe(third);
        await socket.next("replay_complete");
        // then live
        const live = await publish("post.update", "2026-11-01T00:00:00Z", post(4));
        expect((await socket.next("dispatch")).s).toBe(live);
    });

    test("replays reach back past the stream into the history", async () => {
        const first = await publish("post.update", "2026-11-01T00:00:00Z", post(1));
        const second = await publish("post.update", "2026-11-01T00:00:00Z", post(2));
        await archive();
        await Redis.send("XDEL", [streamKey, first, second]);
        const third = await publish("post.update", "2026-11-01T00:00:00Z", post(3));
        const socket = new TestSocket(URL);
        expect((await socket.identify({ auth: { token }, subscriptions: ["post.*"], cursor: first })).d).toMatchObject({ replaying: true, cursor_expired: false });
        expect((await socket.next("dispatch")).s).toBe(second);
        expect((await socket.next("dispatch")).s).toBe(third);
        expect((await socket.next("replay_complete")).d).toMatchObject({ events: 2, cursor: third });
    });

    test("cursors older than the history are expired", async () => {
        await publish("post.update", "2026-11-01T00:00:00Z", post(1));
        await archive();
        const socket = new TestSocket(URL);
        expect((await socket.identify({ auth: { token }, subscriptions: ["post.*"], cursor: 1 })).d).toMatchObject({ replaying: true, cursor_expired: true });
    });

    test("bad cursors close the connection", async () => {
        const socket = new TestSocket(URL);
        await socket.next("hello");
        socket.send("identify", { auth: { token }, subscriptions: ["*"], cursor: "nope" });
        expect((await socket.closedWith()).code).toBe(CloseCodes.InvalidCursor);
    });
});

describe("other messages", () => {
    test("heartbeats are acked", async () => {
        const socket = new TestSocket(URL);
        await socket.identify({ auth: { token }, subscriptions: ["*"] });
        socket.send("heartbeat");
        expect((await socket.next("heartbeat_ack")).d).toHaveProperty("cursor");
    });

    test("snapshots", async () => {
        await saveSnapshots("post", [post(1)]);
        const socket = new TestSocket(URL);
        await socket.identify({ auth: { token }, subscriptions: ["*"] });
        socket.send("snapshot", { resource: "post", ids: [1, 2], nonce: "n" });
        const reply = await socket.next("snapshot");
        expect(reply.d).toMatchObject({ resource: "post", nonce: "n", snapshots: { 1: { resource: "post", id: 1, version: 1, data: { id: 1, rating: "s" } }, 2: null } });
    });

    test("a connection without subscriptions can still get snapshots", async () => {
        await saveSnapshots("post", [post(1)]);
        for (const d of [{ auth: { token } }, { auth: { token }, subscriptions: [] }]) {
            const socket = new TestSocket(URL);
            expect((await socket.identify(d)).d).toMatchObject({ subscriptions: 0 });
            await publish("post.create", "2026-11-01T00:00:00Z", post(2));
            socket.send("snapshot", { resource: "post", ids: [1], nonce: "n" });
            expect((await socket.next("snapshot")).d).toMatchObject({ snapshots: { 1: { id: 1 } } });
            expect(await socket.nothing("dispatch")).toBe(true);
        }
    });

    test("advisories that apply are sent after ready, and once more when subscriptions make another apply", async () => {
        const socket = new TestSocket(URL);
        await socket.identify({ auth: { token }, subscriptions: ["post.create"], library: { name: "npm:e621stream", version: "0.1.0" } });
        expect(await socket.nothing("advisory")).toBe(true);
        socket.send("subscribe", { subscriptions: ["post_flag.*"] });
        await socket.next("subscribed");
        const advisory = (await socket.next("advisory")).d as { url: string };
        expect(advisory).toMatchObject({ id: "post-deletions", level: "info", sunset: null });
        expect(advisory.url).toEndWith("/events#event-types");
        socket.send("subscribe", { subscriptions: ["post_flag.create"] });
        await socket.next("subscribed");
        expect(await socket.nothing("advisory")).toBe(true);
    });

    test("a malformed library closes the connection", async () => {
        const socket = new TestSocket(URL);
        await socket.next("hello");
        socket.send("identify", { auth: { token }, library: { name: "x" } });
        expect(await socket.next("error")).toMatchObject({ d: { code: CloseCodes.DecodeError } });
    });

    test("subscriptions that aren't a list close the connection", async () => {
        const socket = new TestSocket(URL);
        await socket.next("hello");
        socket.send("identify", { auth: { token }, subscriptions: "post.create" });
        expect(await socket.next("error")).toMatchObject({ d: { code: CloseCodes.InvalidSubscription, message: "subscriptions must be an array" } });
    });

    test("a bad snapshot request closes the connection", async () => {
        const socket = new TestSocket(URL);
        await socket.identify({ auth: { token }, subscriptions: ["*"] });
        socket.send("snapshot", { resource: "nope", ids: [1] });
        expect(await socket.next("error")).toMatchObject({ d: { code: CloseCodes.DecodeError } });
        expect((await socket.closedWith()).code).toBe(CloseCodes.DecodeError);
    });
});
