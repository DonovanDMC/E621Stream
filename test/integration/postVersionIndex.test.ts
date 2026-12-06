import { beforeEach, expect, test } from "bun:test";

import PostVersionIndex from "../../src/db/models/PostVersionIndex.ts";
import { reset } from "../helpers.ts";

beforeEach(reset);

test("versions without an updater are kept", async () => {
    await PostVersionIndex.remember([
        { id: 10, post_id: 1, version: 1, updater_id: 5, updated_at: "2026-11-01T00:00:00Z" },
        { id: 11, post_id: 1, version: 2, updater_id: null, updated_at: "2026-11-02T00:00:00Z" },
    ]);
    expect((await PostVersionIndex.madeAt(1, "2026-11-02T00:00:00Z", 1000))?.updater_id).toBeNull();
    expect((await PostVersionIndex.madeAt(1, "2026-11-01T00:00:00Z", 1000))).toBeNull();
    expect((await PostVersionIndex.where({ post_id: 1 }, { order: { version: "ASC" } })).map(version => version.updater_id)).toEqual([5, null]);
});

test("madeAtEach finds each post's newest version, if it's from around then", async () => {
    await PostVersionIndex.remember([
        { id: 10, post_id: 1, version: 1, updater_id: 5, updated_at: "2026-11-01T00:00:00Z" },
        { id: 11, post_id: 1, version: 2, updater_id: 6, updated_at: "2026-11-02T00:00:00Z" },
        { id: 20, post_id: 2, version: 1, updater_id: 7, updated_at: "2026-11-01T00:00:00Z" },
    ]);
    const found = await PostVersionIndex.madeAtEach([
        { id: 1, updated_at: "2026-11-02T00:00:00.500Z" },
        { id: 2, updated_at: "2026-11-03T00:00:00Z" },
        { id: 3, updated_at: "2026-11-01T00:00:00Z" },
    ], 1000);
    expect([...found.keys()]).toEqual([1]);
    expect(found.get(1)).toMatchObject({ id: 11, post_id: 1, version: 2, updater_id: 6 });
    expect(await PostVersionIndex.madeAtEach([], 1000)).toEqual(new Map());
});
