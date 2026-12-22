import { beforeEach, expect, test } from "bun:test";

import Snapshot from "../../src/db/models/Snapshot.ts";
import Redis, { parseEntry, type StreamEntry } from "../../src/db/Redis.ts";
import { streamKey } from "../../src/gateway/events.ts";
import { saveSnapshots } from "../../src/gateway/snapshots.ts";
import { checkSets, type SetLookup } from "../../src/ingester/setDestroys.ts";
import { reset } from "../helpers.ts";

beforeEach(reset);

interface Sent { context?: Record<string, unknown>; data: Record<string, unknown>; type: string }
const events = async (): Promise<Array<Sent>> => (await Redis.send("XRANGE", [streamKey, "-", "+"]) as Array<StreamEntry>).map(parseEntry) as never;
const set = (id: number): never => ({ id, name: `set ${id}`, creator_id: 100 + id, is_public: true, post_ids: [], created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z" }) as never;

// e621 with only some of the sets left, the rest gone or private
function lookup(gone: Array<number>, hidden: Array<number> = []): SetLookup & { searched: Array<Array<number>> } {
    const searched: Array<Array<number>> = [];
    return {
        searched,
        found: async (ids): Promise<Array<number>> => {
            searched.push(ids);
            return ids.filter(id => !gone.includes(id) && !hidden.includes(id));
        },
        visible: async id => gone.includes(id) ? null : !hidden.includes(id),
    };
}

test("sets that are gone are destroyed by their owner, private ones are dropped", async () => {
    await saveSnapshots("post_set", [set(1), set(2), set(3)]);
    expect(await checkSets(lookup([2], [3]))).toBe(1);
    const sent = await events();
    expect(sent.map(event => [event.type, event.data])).toEqual([["post_set.destroy", { id: 2 }]]);
    expect(sent[0]!.context).toMatchObject({ updater_id: 102, previous: { id: 2, name: "set 2" } });
    const stored = await Snapshot.forRequest("post_set", [1, 2, 3]);
    expect(stored[1]?.destroyed_at).toBeNull();
    expect(stored[2]?.destroyed_at).toBeInstanceOf(Date);
    expect(stored[3]).toBeNull();
});

test("goes through them in pages, then starts over", async () => {
    await saveSnapshots("post_set", Array.from({ length: 400 }, (_, i) => set(i + 1)));
    const source = lookup([350]);
    expect(await checkSets(source)).toBe(0);
    expect(await checkSets(source)).toBe(1);
    expect(await checkSets(source)).toBe(0);
    expect(source.searched.map(ids => [ids[0], ids.length])).toEqual([[1, 320], [321, 80], [1, 320]]);
});

test("a failed check is tried again", async () => {
    await saveSnapshots("post_set", [set(1), set(2)]);
    const failing: SetLookup = { ...lookup([2]), found: async () => { throw new Error("e621 is down"); } };
    expect(await checkSets(failing).then(() => null, (err: unknown) => String(err))).toContain("e621 is down");
    expect(await checkSets(lookup([2]))).toBe(1);
});
