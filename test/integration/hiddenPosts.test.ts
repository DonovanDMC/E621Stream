import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { UnexpectedResponseError } from "e621";

import Redis, { parseEntry, type StreamEntry } from "../../src/db/Redis.ts";
import { streamKey } from "../../src/gateway/events.ts";
import { getHidingHours, getHidingPosts, setHidingPosts } from "../../src/gateway/hiddenPosts.ts";
import { saveSnapshots } from "../../src/gateway/snapshots.ts";
import { Feed, FEEDS } from "../../src/ingester/feeds.ts";
import { hiddenAmong, isHiddenPost } from "../../src/ingester/hiddenPosts.ts";
import { PostsFeed } from "../../src/ingester/posts.ts";
import { UpdateFeed, UPDATES, type UpdateSource } from "../../src/ingester/updates.ts";
import { e621 } from "../../src/util/e621.ts";
import { AuthError } from "../../src/util/errors.ts";
import { reset } from "../helpers.ts";

interface Sent { data: Record<string, unknown>; enabled?: boolean; hidden?: boolean; type: string }
const events = async (): Promise<Array<Sent>> => (await Redis.send("XRANGE", [streamKey, "-", "+"]) as Array<StreamEntry>).map(parseEntry) as never;
const at = (minutes: number): string => new Date(Date.now() - (minutes * 60_000)).toISOString();
const post = (id: number, { created = 600, pending = false, updated = created }: { created?: number; pending?: boolean; updated?: number } = {}): never => ({
    id, change_seq: id, created_at: at(created), updated_at: at(updated), uploader_name: "someone", rating: "s", tags: { general: ["fox"] }, flags: { pending },
    stats: { score: { up: 0, down: 0, total: 0 }, fav_count: 0, comment_count: 0 },
}) as never;
const response = (status: number, body: object): never => new UnexpectedResponseError(undefined, new Response(null, { status }), body) as never;
const denied = (): never => response(403, { success: false, reason: "Access Denied: Post unavailable" });

// what e621's search has, and what it says for one post
let visible: Array<never> = [];
const get = spyOn(e621.posts, "get"), search = spyOn(e621.posts, "search");
beforeEach(async () => {
    await reset();
    visible = [];
    get.mockReset().mockRejectedValue(denied());
    search.mockReset().mockImplementation((async ({ tags }: { tags: string }) => {
        const ids = /id:([\d,]+)/.exec(tags)?.[1]?.split(",").map(Number);
        return ids ? visible.filter((p: { id: number }) => ids.includes(p.id)) : visible;
    }) as never);
    await Redis.hset("e621stream-test:cursors", { "posts:updated_at": String(Date.now() - 300 * 60_000), "posts:max_id": "1000", "post_versions": "0", "post_events": "0" });
});
afterAll(() => {
    get.mockRestore();
    search.mockRestore();
});

const feed = (name: string, items: Array<object>): Feed => new Feed({ ...FEEDS.find(source => source.name === name)!, search: async () => items as never });
const version = (id: number, postID: number): object => ({ id, post_id: postID, version: 1, updater_id: 5, created_at: at(1), updated_at: at(1) });

test("events about a denied post are marked, after one notice", async () => {
    await feed("post_versions", [version(1, 5), version(2, 6)]).poll();
    expect(await events()).toMatchObject([
        { type: "hidden_posts", enabled: true },
        { type: "post_version.create", hidden: true, data: { post_id: 5 } },
        { type: "post_version.create", hidden: true, data: { post_id: 6 } },
    ]);
});

test("ones we can see aren't", async () => {
    get.mockResolvedValue(post(5));
    await saveSnapshots("post", [post(6)]);
    await feed("post_versions", [version(1, 5), version(2, 6)]).poll();
    const sent = await events();
    expect(sent.map(event => [event.type, event.hidden])).toEqual([["post_version.create", undefined], ["post_version.create", undefined]]);
    expect(get).toHaveBeenCalledTimes(1);
    expect(await getHidingPosts()).toBeNull();
});

test("any other 403 isn't a hidden post", async () => {
    get.mockRejectedValue(response(403, { success: false, reason: "Access Denied" }));
    expect(await isHiddenPost(5).catch((err: unknown) => err)).toBeInstanceOf(AuthError);
    expect(await getHidingPosts()).toBeNull();
});

test("stored pending posts are only looked up while they're being hidden", async () => {
    await saveSnapshots("post", [post(5, { pending: true })]);
    expect(await isHiddenPost(5)).toBe(false);
    expect(get).not.toHaveBeenCalled();
    await setHidingPosts();
    expect(await isHiddenPost(5)).toBe(true);
});

test("an unapproved post can be hidden again", async () => {
    await saveSnapshots("post", [post(5)]);
    await feed("post_events", [{ id: 1, post_id: 5, creator_id: 2, action: "unapproved", created_at: at(1) }]).poll();
    expect((await events()).at(-1)).toMatchObject({ type: "post_event.create", hidden: true });
});

test("expunging a hidden post stays hidden", async () => {
    await isHiddenPost(5);
    get.mockResolvedValue(null);
    await feed("post_events", [{ id: 1, post_id: 5, creator_id: 2, action: "expunged", created_at: at(1) }]).poll();
    expect((await events()).slice(1)).toMatchObject([{ type: "post_event.create", hidden: true }, { type: "post.destroy", hidden: true, data: { id: 5 } }]);
    expect((await hiddenAmong([5])).size).toBe(0);
});

test("updates to things on a hidden post are marked", async () => {
    const comment = { id: 1, post_id: 5, body: "hi", is_hidden: false, is_sticky: false, warning_type: null, warning_user_id: null, created_at: at(60), updated_at: at(50) };
    await saveSnapshots("comment", [comment as never]);
    await Redis.hset("e621stream-test:cursors", "comment_updates:updated_at", String(Date.now() - 600_000));
    await new UpdateFeed({ ...UPDATES.find(source => source.name === "comment_updates")!, search: async () => [{ ...comment, body: "edited", updated_at: at(1) }] } as unknown as UpdateSource).poll();
    expect((await events()).at(-1)).toMatchObject({ type: "comment.update", hidden: true });
});

test("an approved post gets its create, once", async () => {
    await isHiddenPost(5);
    visible = [post(5, { updated: 1 })];
    const posts = new PostsFeed();
    await posts.poll();
    await posts.poll();
    expect((await events()).slice(1)).toMatchObject([{ type: "post.create", data: { id: 5 } }]);
    expect((await hiddenAmong([5])).size).toBe(0);
});

test("one hidden for long enough gets its create without being updated", async () => {
    await isHiddenPost(5);
    await isHiddenPost(6);
    visible = [post(5, { pending: true })];
    await new PostsFeed().poll();
    expect((await events()).slice(1)).toMatchObject([{ type: "post.create", data: { id: 5 } }]);
    expect(await hiddenAmong([5, 6])).toEqual(new Set([6]));
    expect(await getHidingPosts()).not.toBeNull();
});

test("a new pending post we can see means they aren't hidden anymore", async () => {
    await isHiddenPost(5);
    visible = [post(1001, { created: 2, pending: true })];
    await new PostsFeed().poll();
    expect((await events()).slice(1)).toMatchObject([{ type: "hidden_posts", enabled: false }, { type: "post.create", data: { id: 1001 } }]);
    expect(await getHidingPosts()).toBeNull();
    // it isn't in search with nothing being hidden, so it's gone
    expect((await hiddenAmong([5])).size).toBe(0);
});

test("the hours are estimated from the newest pending post we can see", async () => {
    visible = [post(5, { created: (48 * 60) + 20, pending: true }), post(6, { created: 50 * 60, pending: true })];
    const posts = new PostsFeed();
    await posts.poll();
    expect(await getHidingHours()).toBeNull();
    await setHidingPosts();
    await posts.poll();
    expect(await getHidingHours()).toBe(48);
    // only every so often
    const searches = search.mock.calls.filter(([options]) => options?.tags?.includes("status:pending")).length;
    await posts.poll();
    expect(search.mock.calls.filter(([options]) => options?.tags?.includes("status:pending"))).toHaveLength(searches);
    visible = [post(1001, { created: 2, pending: true })];
    await posts.poll();
    expect(await getHidingHours()).toBeNull();
});
