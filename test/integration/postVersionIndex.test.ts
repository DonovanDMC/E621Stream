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
