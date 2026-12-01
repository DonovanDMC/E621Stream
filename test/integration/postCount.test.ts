import { beforeEach, expect, test } from "bun:test";

import DB from "../../src/db/DB.ts";
import { cancelPostCountCheck, getPostCountCheck, requestPostCountCheck, runPostCountCheck, type PostSource } from "../../src/ingester/postCount.ts";
import { reset } from "../helpers.ts";

beforeEach(reset);

const range = (tags: string): [number, number] => {
    const match = /id:(\d+)\.\.(\d+)/.exec(tags);
    return match ? [Number(match[1]), Number(match[2])] : [1, Number.MAX_SAFE_INTEGER];
};

// e621 with these posts, counts over capAt are capped
function fakeE621(posts: Array<number>, capAt = Infinity, onRequest = async (): Promise<void> => undefined): PostSource & { counted: Array<string> } {
    const within = (tags: string): Array<number> => {
        const [from, to] = range(tags);
        return posts.filter(id => id >= from && id <= to);
    };
    const counted: Array<string> = [];
    return {
        counted,
        async count(tags): Promise<{ capped: boolean; count: number }> {
            await onRequest();
            counted.push(tags);
            const n = within(tags).length;
            return n > capAt ? { capped: true, count: capAt } : { capped: false, count: n };
        },
        async ids(tags, limit): Promise<Array<number>> {
            await onRequest();
            return within(tags).toSorted((a, b) => b - a).slice(0, limit);
        },
    };
}

// posts from..to, without the ones in except
async function store(from: number, to: number, except: Array<number> = []): Promise<void> {
    await DB`INSERT INTO snapshots (resource, id, version, data) SELECT 'post', n, 1, '{}' FROM generate_series(${from}::bigint, ${to}::bigint) AS n WHERE NOT n = ANY(${except}::bigint[])`;
}

const ids = (from: number, to: number): Array<number> => Array.from({ length: to - from + 1 }, (_, i) => from + i);

test("matching counts are reported as matching", async () => {
    await store(1, 1000);
    await runPostCountCheck((await requestPostCountCheck("someone"))!, fakeE621(ids(1, 1000)), []);
    expect(await getPostCountCheck()).toMatchObject({ status: "done", max_id: 1000, e621: 1000, stored: 1000, checked_to: 1000, missing: [], extra: [], ranges: [] });
});

test("differences are narrowed down to the exact posts", async () => {
    // two never stored, and one destroyed on e621 that's still stored. a missing and an extra one in the same range would cancel out
    await store(1, 500_000, [12_345, 400_001]);
    await runPostCountCheck((await requestPostCountCheck("someone"))!, fakeE621(ids(1, 500_000).filter(id => id !== 490_000), 240_000), []);
    const done = (await getPostCountCheck())!;
    expect(done).toMatchObject({ status: "done", e621: 499_999, stored: 499_998, extra: [490_000] });
    expect(done.missing.toSorted((a, b) => a - b)).toEqual([12_345, 400_001]);
    expect(done.ranges.length).toBeGreaterThan(0);
    expect(done.ranges.every(r => r.e621 !== r.stored && r.to - r.from < 240_000)).toBe(true);
});

test("stored posts past e621's newest are listed but not compared", async () => {
    await store(1, 12);
    await runPostCountCheck((await requestPostCountCheck("someone"))!, fakeE621(ids(1, 10)), []);
    const done = (await getPostCountCheck())!;
    expect(done).toMatchObject({ status: "done", e621: 10, stored: 10 });
    expect(done.ranges).toEqual([{ from: 11, to: Number.MAX_SAFE_INTEGER, e621: 0, stored: 2 }]);
});

test("extra posts are marked destroyed, so the next check matches", async () => {
    await store(1, 10);
    await runPostCountCheck((await requestPostCountCheck("someone"))!, fakeE621(ids(1, 10).filter(id => id !== 4)), []);
    expect(await getPostCountCheck()).toMatchObject({ e621: 9, stored: 10, extra: [4] });
    await runPostCountCheck((await requestPostCountCheck("someone"))!, fakeE621(ids(1, 10).filter(id => id !== 4)), []);
    expect(await getPostCountCheck()).toMatchObject({ e621: 9, stored: 9, extra: [], ranges: [] });
});

test("posts e621 counts but doesn't list are left out of the difference", async () => {
    await store(1, 10, [4]);
    const listed = fakeE621(ids(1, 10).filter(id => id !== 4)), counted = fakeE621(ids(1, 10));
    // counts 4, like an expunged post e621 still counts
    await runPostCountCheck((await requestPostCountCheck("someone"))!, { ids: async (tags, limit) => listed.ids(tags, limit), count: async tags => counted.count(tags) }, []);
    expect(await getPostCountCheck()).toMatchObject({ e621: 10, stored: 9, missing: [], extra: [], unlisted: [4] });
});

test("unlisted posts are found among the ids search skips, by counting them", async () => {
    // 3 is gone for good, 5 and 900 are still counted, the rest of 1..1000 doesn't exist
    const real = [1, 2, 4, 6, 7, 8];
    await DB`INSERT INTO snapshots (resource, id, version, data) SELECT 'post', n, 1, '{}' FROM unnest(${real}::bigint[]) AS n`;
    const listed = fakeE621(real), counted = fakeE621([...real, 5, 900]);
    await runPostCountCheck((await requestPostCountCheck("someone"))!, {
        ids: async (tags, limit) => tags === "status:any" ? [1000] : listed.ids(tags, limit),
        count: async tags => counted.count(tags),
    }, []);
    const done = (await getPostCountCheck())!;
    expect(done.unlisted?.toSorted((a, b) => a - b)).toEqual([5, 900]);
    expect(done).toMatchObject({ missing: [], extra: [] });
});

test("a range off by just its known phantoms isn't narrowed down", async () => {
    await store(1, 1000, [5, 900]);
    const listed = fakeE621(ids(1, 1000).filter(id => id !== 5 && id !== 900)), counted = fakeE621(ids(1, 1000));
    const source = { ids: async (tags: string, limit: number): Promise<Array<number>> => tags === "status:any" ? [1000] : listed.ids(tags, limit), count: async (tags: string): Promise<{ capped: boolean; count: number }> => counted.count(tags) };
    await runPostCountCheck((await requestPostCountCheck("someone"))!, source, [5, 900]);
    const done = (await getPostCountCheck())!;
    expect(done).toMatchObject({ e621: 1000, stored: 998, known: [5, 900], unlisted: [], ranges: [], missing: [] });
    // just the one count
    expect(done.requests).toBe(2);
});

test("new phantoms are told apart from known ones", async () => {
    await store(1, 1000, [5, 900]);
    const listed = fakeE621(ids(1, 1000).filter(id => id !== 5 && id !== 900)), counted = fakeE621(ids(1, 1000));
    const source = { ids: async (tags: string, limit: number): Promise<Array<number>> => tags === "status:any" ? [1000] : listed.ids(tags, limit), count: async (tags: string): Promise<{ capped: boolean; count: number }> => counted.count(tags) };
    await runPostCountCheck((await requestPostCountCheck("someone"))!, source, [5]);
    const done = (await getPostCountCheck())!;
    expect(done).toMatchObject({ known: [5], unlisted: [900], missing: [], extra: [] });
});

test("capped counts are split until they aren't", async () => {
    await store(1, 1000);
    const e621 = fakeE621(ids(1, 1000), 300);
    await runPostCountCheck((await requestPostCountCheck("someone"))!, e621, []);
    expect((await getPostCountCheck())!.e621).toBe(1000);
    expect(e621.counted.length).toBeGreaterThan(1);
});

test("only one runs at a time, and it can be cancelled", async () => {
    await store(1, 10);
    const check = (await requestPostCountCheck("someone"))!;
    expect(await requestPostCountCheck("someone else")).toBeNull();
    let requests = 0;
    await runPostCountCheck(check, fakeE621(ids(1, 10), Infinity, async () => {
        if (++requests === 1) await cancelPostCountCheck();
    }), []);
    expect((await getPostCountCheck())!.status).toBe("cancelled");
    expect(await requestPostCountCheck("someone")).not.toBeNull();
});
