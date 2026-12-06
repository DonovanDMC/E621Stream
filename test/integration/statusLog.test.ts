import { beforeEach, expect, test } from "bun:test";

import Config from "../../src/config/Config.ts";
import StatusEntry from "../../src/db/models/StatusEntry.ts";
import Redis from "../../src/db/Redis.ts";
import { saveRecovery, type Recovery } from "../../src/gateway/recovery.ts";
import { feedFailed, feedSucceeded, importFeedLog } from "../../src/ingester/feedLog.ts";
import { completeRecovered, logStatus, Outage } from "../../src/util/statusLog.ts";
import { reset } from "../helpers.ts";

beforeEach(reset);

const all = async (): Promise<Array<StatusEntry>> => StatusEntry.list({ limit: 1000 });
const recovery = (from: string, to: string, sources: Record<string, "done" | "failed">): Recovery => ({
    id: "r1", from, to, sources: Object.keys(sources), status: "done", events: 0, error: null,
    progress: Object.fromEntries(Object.entries(sources).map(([name, status]) => [name, { status, events: 0, error: null }])),
    requested_at: from, requested_by: "someone", started_at: from, finished_at: to,
});

test("an outage is one entry for as long as it goes on, and is picked back up after a restart", async () => {
    const outage = new Outage("feed_outage", "tags");
    await outage.failed(new Error("one"));
    await outage.failed(new Error("two"));
    let [entry] = await all();
    expect(entry).toMatchObject({ kind: "feed_outage", source: "tags", level: "error", ended_at: null, completed_at: null, message: "failed 2 times" });
    expect(entry!.details).toMatchObject({ failures: 2, errors: ["Error: one", "Error: two"] });

    // a new process
    const restarted = new Outage("feed_outage", "tags");
    await restarted.failed(new Error("one"));
    await restarted.ended({ skipped: { from: "2026-11-01T00:00:00.000Z", to: "2026-11-01T00:05:00.000Z" } }, "some updates were skipped");
    expect(await all()).toHaveLength(1);
    [entry] = await all();
    expect(entry!.ended_at).not.toBeNull();
    expect(entry!.message).toBe("failed 3 times, some updates were skipped");
    expect(entry!.details).toMatchObject({ failures: 3, errors: ["Error: two", "Error: one"], skipped: { from: "2026-11-01T00:00:00.000Z" } });

    // ending when nothing's open does nothing
    expect(await restarted.ended()).toBeNull();
    expect(await all()).toHaveLength(1);
});

test("feeds log a skip on its own when they weren't failing", async () => {
    await feedSucceeded("posts", { published: 1 });
    expect(await all()).toHaveLength(0);
    await feedSucceeded("posts", { published: 1, skipped: { from: Date.UTC(2026, 10, 1), to: Date.UTC(2026, 10, 1, 0, 5) } });
    await feedFailed("comments", "nope");
    await feedSucceeded("comments", { published: 0 });
    const entries = await all();
    expect(entries.map(entry => [entry.kind, entry.source, entry.level])).toEqual([["feed_outage", "comments", "error"], ["feed_skipped", "posts", "warning"]]);
    expect(entries[1]!.details).toEqual({ skipped: { from: "2026-11-01T00:00:00.000Z", to: "2026-11-01T00:05:00.000Z" } });
});

test("info is completed when it's logged, and the rest can be completed and reopened", async () => {
    const info = await logStatus({ kind: "ingester", level: "info", message: "started" });
    const warning = await logStatus({ kind: "feed_skipped", source: "posts", level: "warning", message: "skipped" });
    const ongoing = await logStatus({ kind: "feed_outage", source: "tags", level: "error", message: "failing", ended_at: null });
    expect(info.completed_at).not.toBeNull();
    expect(await StatusEntry.incompleteCount()).toBe(2);
    // ongoing ones first
    expect((await all()).map(entry => entry.id)).toEqual([ongoing.id, warning.id, info.id]);

    expect(await StatusEntry.complete([warning.id], "admin")).toBe(1);
    expect(await StatusEntry.complete([warning.id], "someone else")).toBe(0);
    expect((await StatusEntry.find(warning.id))!.completed_by).toBe("admin");
    expect((await StatusEntry.list({ incomplete: true })).map(entry => entry.id)).toEqual([ongoing.id]);
    expect(await StatusEntry.reopen(warning.id)).toBe(true);
    expect((await StatusEntry.find(warning.id))!.completed_at).toBeNull();

    // the ongoing one is left
    expect(await StatusEntry.completeAll("admin")).toBe(1);
    expect((await StatusEntry.list({ incomplete: true })).map(entry => entry.id)).toEqual([ongoing.id]);

    expect(info.view()).not.toHaveProperty("completed_by");
    expect(info.view(true)).toHaveProperty("completed_by");
});

test("a recovery completes the feed problems it covers", async () => {
    const at = (time: string): Date => new Date(`2026-11-01T${time}Z`);
    const skip = (source: string, from: string, to: string): Promise<StatusEntry> => logStatus({ kind: "feed_skipped", source, level: "warning", message: "skipped", details: { skipped: { from: at(from).toISOString(), to: at(to).toISOString() } }, started_at: at(to) });
    const covered = await skip("posts", "01:00:00", "01:05:00");
    const outside = await skip("posts", "00:30:00", "01:05:00");
    const otherSource = await skip("tags", "01:00:00", "01:05:00");
    const failedSource = await skip("comments", "01:00:00", "01:05:00");
    const outage = await logStatus({ kind: "feed_outage", source: "posts", level: "error", message: "failed", started_at: at("01:10:00"), ended_at: at("01:20:00") });
    const ongoing = await logStatus({ kind: "feed_outage", source: "posts", level: "error", message: "failed", started_at: at("01:30:00"), ended_at: null });

    expect(await completeRecovered(recovery(at("00:55:00").toISOString(), at("02:00:00").toISOString(), { posts: "done", comments: "failed" }))).toBe(2);
    const completed = (await StatusEntry.whereIn("id", [covered.id, outside.id, otherSource.id, failedSource.id, outage.id, ongoing.id])).filter(entry => entry.completed_at !== null).map(entry => entry.id);
    expect(completed.toSorted()).toEqual([covered.id, outage.id].toSorted());
    expect((await StatusEntry.find(covered.id))!.completed_by).toBe("recovery r1");
});

test("the old feed log is moved out of redis", async () => {
    const key = `${Config.redisPrefix}feeds:log`;
    // newest first, like it was pushed
    await Redis.lpush(key, JSON.stringify({ feed: "posts", started_at: "2026-11-01T00:00:00.000Z", ended_at: "2026-11-01T00:00:00.000Z", duration_ms: 0, failures: 0, errors: [], skipped: { from: "2026-10-31T23:50:00.000Z", to: "2026-10-31T23:55:00.000Z" } }));
    await Redis.lpush(key, JSON.stringify({ feed: "tags", started_at: "2026-11-02T00:00:00.000Z", ended_at: "2026-11-02T00:10:00.000Z", duration_ms: 600_000, failures: 3, errors: ["boom"], skipped: null }));
    await saveRecovery(recovery("2026-10-31T23:00:00.000Z", "2026-11-01T01:00:00.000Z", { posts: "done" }));
    await importFeedLog();
    expect(await Redis.exists(key)).toBe(false);
    const entries = await all();
    expect(entries.map(entry => [entry.kind, entry.source, entry.completed_by])).toEqual([["feed_outage", "tags", null], ["feed_skipped", "posts", "recovery r1"]]);
    expect(entries[0]).toMatchObject({ message: "failed 3 times", details: { failures: 3, errors: ["boom"] } });
    // only once
    await importFeedLog();
    expect(await all()).toHaveLength(2);
});

test("the log is paged in the same order, past the end is the last page", async () => {
    const ids: Array<number> = [];
    for (let i = 0; i < 5; i++) ids.push((await logStatus({ kind: "feed_skipped", source: "posts", level: "warning", message: String(i), started_at: new Date(Date.UTC(2026, 10, 1, i)) })).id);
    await logStatus({ kind: "ingester", level: "info", message: "started", started_at: new Date(Date.UTC(2026, 10, 1, 9)) });
    const newestFirst = ids.toReversed();
    const first = await StatusEntry.paged({ incomplete: true, limit: 2 });
    expect(first).toMatchObject({ page: 1, pages: 3, total: 5 });
    expect(first.entries.map(entry => entry.id)).toEqual(newestFirst.slice(0, 2));
    expect((await StatusEntry.paged({ incomplete: true, limit: 2, page: 2 })).entries.map(entry => entry.id)).toEqual(newestFirst.slice(2, 4));
    const past = await StatusEntry.paged({ incomplete: true, limit: 2, page: 99 });
    expect(past.page).toBe(3);
    expect(past.entries.map(entry => entry.id)).toEqual(newestFirst.slice(4));
    expect(await StatusEntry.paged({ limit: 2, page: -1 })).toMatchObject({ page: 1, pages: 3, total: 6 });
    expect(await StatusEntry.paged({ incomplete: true })).toMatchObject({ page: 1, pages: 1 });
});

test("merging makes a new entry covering all of their time, and hides them", async () => {
    const at = (hour: number): Date => new Date(Date.UTC(2026, 11, 1, hour));
    const a = await logStatus({ kind: "ingester", level: "warning", message: "froze for 70s and was restarted", started_at: at(1), ended_at: at(2), details: { errors: ["one"] } });
    const b = await logStatus({ kind: "ingester", level: "error", message: "froze for 90s and was restarted", started_at: at(5), ended_at: at(6), details: { errors: ["one", "two"] } });
    const c = await logStatus({ kind: "ingester", level: "error", message: "froze for 80s and was restarted", started_at: at(3), ended_at: at(4), completed: true });
    const other = await logStatus({ kind: "feed_outage", source: "tags", level: "error", message: "failing" });
    const ongoing = await logStatus({ kind: "ingester", level: "error", message: "frozen", ended_at: null });

    expect(await StatusEntry.merge([a.id], null, "someone")).toBe("notEnough");
    expect(await StatusEntry.merge([a.id, other.id], null, "someone")).toBe("different");
    expect(await StatusEntry.merge([a.id, ongoing.id], null, "someone")).toBe("ongoing");

    const merged = await StatusEntry.merge([b.id, c.id, a.id], null, "someone");
    if (typeof merged === "string") throw new Error(merged);
    expect(merged).toMatchObject({ kind: "ingester", level: "error", message: "froze for 70s and was restarted, and 2 more", started_at: at(1), ended_at: at(6), completed_at: null, merged_by: "someone", added_by: null });
    expect(merged.details.errors).toEqual(["one", "two"]);
    expect((merged.details.merged as Array<{ id: number }>).map(entry => entry.id)).toEqual([a.id, c.id, b.id]);
    expect(merged.view().merged_from).toBe(3);

    // the originals are untouched, just hidden
    expect((await all()).map(entry => entry.id).toSorted()).toEqual([merged.id, other.id, ongoing.id].toSorted());
    const hidden = await StatusEntry.list({ hidden: true });
    expect(hidden.map(entry => entry.id).toSorted()).toEqual([a.id, b.id, c.id].toSorted());
    expect(hidden.every(entry => entry.merged_into === merged.id && entry.hidden_by === "someone")).toBe(true);
    expect(hidden.find(entry => entry.id === a.id)).toMatchObject({ message: a.message, level: "warning" });

    // merging a merged one again keeps the originals, and all completed ones make a completed one
    const d = await logStatus({ kind: "ingester", level: "info", message: "froze", started_at: at(7) });
    await StatusEntry.complete([merged.id], "someone");
    const again = await StatusEntry.merge([merged.id, d.id], "froze 4 times", "someone");
    if (typeof again === "string") throw new Error(again);
    expect(again).toMatchObject({ message: "froze 4 times", ended_at: at(7), completed_by: "someone" });
    expect(again.details.merged as Array<unknown>).toHaveLength(4);
});

test("entries are hidden rather than deleted, ongoing ones can't be, and they can be unhidden", async () => {
    const done = await logStatus({ kind: "feed_skipped", source: "posts", level: "warning", message: "skipped" });
    const ongoing = await logStatus({ kind: "feed_outage", source: "tags", level: "error", message: "failing", ended_at: null });
    expect(await StatusEntry.incompleteCount()).toBe(2);
    expect(await StatusEntry.hide([done.id, ongoing.id], "someone")).toBe(1);
    expect((await all()).map(entry => entry.id)).toEqual([ongoing.id]);
    expect(await StatusEntry.incompleteCount()).toBe(1);
    expect((await StatusEntry.paged({ hidden: true })).total).toBe(1);
    // nothing to hide twice
    expect(await StatusEntry.hide([done.id], "someone")).toBe(0);

    expect(await StatusEntry.unhide([done.id])).toBe(1);
    const [back] = await StatusEntry.whereIn("id", [done.id]);
    expect(back).toMatchObject({ hidden_at: null, hidden_by: null, message: "skipped" });
    expect(await all()).toHaveLength(2);
});

test("entries added by hand say who added them, everyone sees that one was", async () => {
    const entry = await logStatus({ kind: "ingester", level: "error", message: "the box lost power", added_by: "someone" });
    expect(entry.view()).toMatchObject({ added: true, merged_from: null });
    expect(entry.view()).not.toHaveProperty("added_by");
    expect(entry.view(true)).toMatchObject({ added_by: "someone" });
    expect((await logStatus({ kind: "ingester", level: "info", message: "started" })).view().added).toBe(false);
});
