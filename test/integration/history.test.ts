import { beforeEach, expect, test } from "bun:test";

import Config from "../../src/config/Config.ts";
import DB from "../../src/db/DB.ts";
import Redis, { objectToFields, parseEntry, type StreamEntry } from "../../src/db/Redis.ts";
import { publish, publishNotice, streamKey, type StreamItem } from "../../src/gateway/events.ts";
import { itemsAfter, oldestID, storedCount } from "../../src/gateway/history.ts";
import { archive, expire, listShards, nextExpiry } from "../../src/ingester/archive.ts";
import { reset } from "../helpers.ts";

beforeEach(reset);

const HOUR_MS = 60 * 60 * 1000;
const onStream = async (): Promise<Array<string>> => (await Redis.send("XRANGE", [streamKey, "-", "+"]) as Array<StreamEntry>).map(([id]) => id);
const all = async (cursor = "0-0", batch = 500): Promise<Array<StreamItem>> => {
    const items: Array<StreamItem> = [];
    for await (const batchItems of itemsAfter(cursor, batch)) items.push(...batchItems);
    return items;
};
// published with an id from the past, the stream has to be empty or older for it
const publishAt = async (ms: number, id: number): Promise<string> => Redis.send("XADD", [streamKey, `${ms}-0`, ...objectToFields({ type: "tag.update", time: new Date(ms).toISOString(), recovered: false, data: { id } })]) as Promise<string>;

test("archiving copies events and notices as they are on the stream", async () => {
    await publish("tag.update", "2026-11-01T00:00:00Z", { id: 1, name: "fox" } as never, { updater_id: 5 });
    await publishNotice("slow_mode", { enabled: true, scale: 2, since: "2026-11-01T00:00:00Z" });
    const expected = (await Redis.send("XRANGE", [streamKey, "-", "+"]) as Array<StreamEntry>).map(parseEntry);
    expect(await archive()).toBe(2);
    expect(await archive()).toBe(0);
    expect(await storedCount()).toBe(2);
    // read straight from postgres
    await Redis.send("DEL", [streamKey]);
    expect(await all()).toEqual(expected as Array<StreamItem>);
});

test("reading goes from the history onto the stream without gaps or repeats", async () => {
    const ids: Array<string> = [];
    for (let i = 1; i <= 5; i++) ids.push(await publish("tag.update", "2026-11-01T00:00:00Z", { id: i } as never));
    await archive();
    // like the stream being trimmed past them
    await Redis.send("XDEL", [streamKey, ids[0]!, ids[1]!]);
    for (let i = 6; i <= 8; i++) ids.push(await publish("tag.update", "2026-11-01T00:00:00Z", { id: i } as never));
    expect((await all("0-0", 2)).map(item => item.id)).toEqual(ids);
    expect((await all(ids[3], 2)).map(item => item.id)).toEqual(ids.slice(4));
});

test("the stream is trimmed to the live period, but never past what's been copied", async () => {
    const old = Date.now() - HOUR_MS;
    const a = await publishAt(old, 1), b = await publishAt(old + 1, 2);
    await archive();
    // b is kept, it's the newest copied
    expect(await onStream()).toEqual([b]);
    expect((await all()).map(item => item.id)).toEqual([a, b]);
    const c = await publish("tag.update", "2026-11-01T00:00:00Z", { id: 3 } as never);
    await archive();
    // c is in the live period, so b can go
    expect(await onStream()).toEqual([c]);
    expect((await all()).map(item => item.id)).toEqual([a, b, c]);
});

test("hours older than the replay period are dropped", async () => {
    const old = await publishAt(Date.now() - (100 * HOUR_MS), 1);
    const kept = await publish("tag.update", "2026-11-01T00:00:00Z", { id: 2 } as never);
    await archive();
    expect(await oldestID()).toBe(old);
    expect((await expire()).length).toBe(1);
    expect((await all()).map(item => item.id)).toEqual([kept]);
    expect(await oldestID()).toBe(kept);
});

test("an hour that's locked isn't waited on", async () => {
    await publishAt(Date.now() - (100 * HOUR_MS), 1);
    await archive();
    const held = await DB.reserve();
    try {
        await held`BEGIN`;
        await held`SELECT count(*) FROM events`;
        const started = Date.now();
        const err = await expire().then(() => null, (error: unknown) => error);
        expect(String(err)).toMatch(/couldn't drop events_\d{10}: .*held by/);
        expect(Date.now() - started).toBeLessThan(15_000);
    } finally {
        await held`ROLLBACK`;
        await held.release();
    }
    expect((await expire()).length).toBe(1);
}, 30_000);

test("shards past the replay period are marked expired, and are what gets dropped", async () => {
    await publishAt(Date.now() - (100 * HOUR_MS), 1);
    await publish("tag.update", "2026-11-01T00:00:00Z", { id: 2 } as never);
    await archive();
    // other tests' hours can still be around
    const shards = await listShards();
    expect(shards.map(shard => shard.hour)).toEqual(shards.map(shard => shard.hour).toSorted((x, y) => x - y));
    expect(shards[0]!.expired).toBe(true);
    expect(shards.at(-1)!.expired).toBe(false);
    expect(await expire()).toEqual(shards.filter(shard => shard.expired).map(shard => shard.name));
    expect((await listShards()).map(shard => shard.name)).toEqual(shards.filter(shard => !shard.expired).map(shard => shard.name));
});

test("expiring runs once a day at the same hour", () => {
    const at = (iso: string): string => nextExpiry(Date.parse(iso)).toISOString();
    const hour = String(Config.replayExpireHour).padStart(2, "0");
    expect(at(`2026-12-01T${hour}:00:00.000Z`)).toBe(`2026-12-02T${hour}:00:00.000Z`);
    expect(at(`2026-12-01T${hour}:59:00.000Z`)).toBe(`2026-12-02T${hour}:00:00.000Z`);
    expect(nextExpiry(Date.parse(`2026-12-01T${hour}:00:00.000Z`) - 1).toISOString()).toBe(`2026-12-01T${hour}:00:00.000Z`);
});
