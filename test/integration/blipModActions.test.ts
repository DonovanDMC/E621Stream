import { beforeEach, expect, spyOn, test } from "bun:test";

import Snapshot from "../../src/db/models/Snapshot.ts";
import { getSnapshot, saveSnapshot } from "../../src/gateway/snapshots.ts";
import { modActionExtra } from "../../src/ingester/extra.ts";
import { e621 } from "../../src/util/e621.ts";
import { reset } from "../helpers.ts";

beforeEach(reset);

const blip = (id: number): never => ({ id, body: "hello there", creator_id: 5, is_deleted: false, created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z" }) as never;
const modAction = (action: string, blipID: number): never => ({ id: 1, action, values: { blip_id: blipID, user_id: 5 }, creator_id: 77, created_at: "2026-11-10T00:00:00Z", updated_at: "2026-11-10T00:00:00Z" }) as never;

test("blip deletes and undeletes are sent, and change the stored one", async () => {
    await saveSnapshot("blip", blip(1));
    const [deleted] = await modActionExtra(modAction("blip_delete", 1));
    expect(deleted).toMatchObject({ type: "blip.delete", data: { id: 1 }, context: { updater_id: 77, previous: { id: 1 } } });
    expect((await getSnapshot("blip", 1))?.is_deleted).toBe(true);
    const [undeleted] = await modActionExtra(modAction("blip_undelete", 1));
    expect(undeleted).toMatchObject({ type: "blip.undelete", data: { id: 1, is_deleted: false } });
});

test("a destroyed blip is marked", async () => {
    await saveSnapshot("blip", blip(2));
    const [destroyed] = await modActionExtra(modAction("blip_destroy", 2));
    expect(destroyed).toMatchObject({ type: "blip.destroy", data: { id: 2 }, context: { updater_id: 77, previous: { body: "hello there" } } });
    expect((await Snapshot.forRequest("blip", [2]))[2]?.destroyed_at).toEqual(new Date("2026-11-10T00:00:00Z"));
});

test("an edit already sent by the update feed isn't sent again", async () => {
    await saveSnapshot("blip", blip(3));
    const get = spyOn(e621.blips, "get").mockResolvedValue(blip(3));
    try {
        expect(await modActionExtra(modAction("blip_update", 3))).toEqual([]);
    } finally {
        get.mockRestore();
    }
});
