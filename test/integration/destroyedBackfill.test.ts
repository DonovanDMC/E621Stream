import { beforeEach, expect, test } from "bun:test";

import Snapshot from "../../src/db/models/Snapshot.ts";
import { saveSnapshot, saveSnapshots } from "../../src/gateway/snapshots.ts";
import { backfillDestroyed, type ExpungedSource } from "../../src/ingester/destroyedBackfill.ts";
import { reset } from "../helpers.ts";

beforeEach(reset);

const destroyedAt = async (resource: string, id: number): Promise<Date | null | undefined> => (await Snapshot.forRequest(resource, [id]))[id]?.destroyed_at;
const modAction = (id: number, action: string, values: Record<string, unknown>, at: string): never => ({ id, action, values, creator_id: 1, created_at: at, updated_at: at }) as never;
const record = (id: number, at: string, fields: Record<string, unknown> = {}): never => ({ id, created_at: at, updated_at: at, ...fields }) as never;

// expunge events newest first, in pages of 320 like e621
function expunges(postIDs: Array<number>): ExpungedSource & { calls: Array<number | null> } {
    const events = postIDs.map((postID, i) => ({ id: 1000 + i, post_id: postID, created_at: "2026-11-15T00:00:00.000Z" })).toReversed();
    const calls: Array<number | null> = [];
    return Object.assign(async (before: number | null) => {
        calls.push(before);
        return events.filter(event => before === null || event.id < before).slice(0, 320);
    }, { calls });
}

test("mod actions mark what they destroyed, unless it changed after", async () => {
    await saveSnapshots("comment", [record(1, "2026-11-01T00:00:00Z"), record(2, "2026-11-20T00:00:00Z"), record(3, "2026-11-01T00:00:00Z")]);
    await saveSnapshots("tag", [record(5, "2026-11-01T00:00:00Z", { name: "fox" }), record(6, "2026-11-20T00:00:00Z", { name: "wolf" })]);
    await saveSnapshots("mod_action", [
        modAction(1, "comment_delete", { comment_id: 1 }, "2026-11-10T00:00:00Z"),
        // made again after, or never really gone
        modAction(2, "comment_delete", { comment_id: 2 }, "2026-11-10T00:00:00Z"),
        modAction(3, "tag_destroy", { name: "fox" }, "2026-11-10T00:00:00Z"),
        modAction(4, "tag_destroy", { name: "wolf" }, "2026-11-10T00:00:00Z"),
    ]);
    expect(await backfillDestroyed(expunges([]))).toEqual({ modActions: 2, expunged: 0 });
    expect(await destroyedAt("comment", 1)).toEqual(new Date("2026-11-10T00:00:00Z"));
    expect(await destroyedAt("comment", 2)).toBeNull();
    expect(await destroyedAt("comment", 3)).toBeNull();
    expect(await destroyedAt("tag", 5)).toEqual(new Date("2026-11-10T00:00:00Z"));
    expect(await destroyedAt("tag", 6)).toBeNull();
});

test("expunged posts are marked with their replacements, over every page, and only once", async () => {
    const ids = Array.from({ length: 700 }, (_, i) => i + 1);
    await saveSnapshots("post", ids.filter(id => id % 2 === 0).map(id => ({ id, change_seq: 1 }) as never));
    await saveSnapshot("post_replacement", record(9, "2026-11-01T00:00:00Z", { post_id: 2 }));
    const source = expunges(ids);
    expect(await backfillDestroyed(source)).toEqual({ modActions: 0, expunged: 350 });
    expect(source.calls).toHaveLength(3);
    expect(await destroyedAt("post", 2)).toEqual(new Date("2026-11-15T00:00:00Z"));
    expect(await destroyedAt("post_replacement", 9)).toEqual(new Date("2026-11-15T00:00:00Z"));
    expect(await backfillDestroyed(source)).toBeNull();
    expect(source.calls).toHaveLength(3);
});

test("a failed run picks up from the page it got to", async () => {
    const ids = Array.from({ length: 700 }, (_, i) => i + 1);
    const source = expunges(ids);
    let calls = 0;
    const failing: ExpungedSource = async (before) => {
        if (++calls === 2) throw new Error("e621 is down");
        return source(before);
    };
    expect(await backfillDestroyed(failing).then(() => null, (err: unknown) => String(err))).toContain("e621 is down");
    await backfillDestroyed(source);
    // the first page isn't asked for again
    expect(source.calls[1]).not.toBeNull();
});
