import Debug from "@yiffy/debug";

import Config from "../config/Config.ts";
import DB from "../db/DB.ts";
import Redis from "../db/Redis.ts";
import { publish } from "../gateway/events.ts";
import { destroySnapshot, removeSnapshots } from "../gateway/snapshots.ts";
import { backfillQueue, e621, request } from "../util/e621.ts";
import { AuthError } from "../util/errors.ts";
import { reportError } from "../util/Sentry.ts";

// owners deleting their own sets don't log a mod action, so the ones we have are looked up again to find what's gone
// https://github.com/e621ng/e621ng/blob/dbec573b8/app/controllers/post_sets_controller.rb#L119-L121
const cursorKey = `${Config.redisPrefix}set_destroys`;
const LIMIT = 320;
const INTERVAL_MS = 60_000;

export interface SetLookup {
    /** The ids of these that can still be seen */
    found(ids: Array<number>): Promise<Array<number>>;
    /** null if it's gone, false if it's private */
    visible(id: number): Promise<boolean | null>;
}

const e621Lookup: SetLookup = {
    found: async ids => (await request("post set destroys", async () => e621.postSets.search({ id: ids.join(","), limit: LIMIT }), backfillQueue)).map(set => set.id),
    async visible(id) {
        try {
            return await request("post set destroys", async () => e621.postSets.get(id), backfillQueue) === null ? null : true;
        } catch (err) {
            if (err instanceof AuthError && err.status === 403) return false;
            throw err;
        }
    },
};

/** Checks the next few hundred stored sets, going back to the start after the last */
export async function checkSets(lookup = e621Lookup): Promise<number> {
    const after = Number(await Redis.get(cursorKey) ?? 0);
    const rows = await DB<Array<{ id: string }>>`SELECT id FROM snapshots WHERE resource = 'post_set' AND destroyed_at IS NULL AND id > ${after} ORDER BY id LIMIT ${LIMIT}`;
    const ids = rows.map(row => Number(row.id));
    let destroyed = 0;
    if (ids.length !== 0) {
        const found = new Set(await lookup.found(ids));
        for (const id of ids.filter(id => !found.has(id))) {
            const visible = await lookup.visible(id);
            // a set made private is dropped, like the update feed does
            if (visible === false) await removeSnapshots("post_set", [id]);
            if (visible !== null) continue;
            const gone = await destroySnapshot("post_set", id);
            if (!gone) continue;
            // a staff delete would've been found from its mod action, so this is the owner
            await publish("post_set.destroy", new Date().toISOString(), { id }, { updater_id: gone.data.creator_id, previous: gone.data as unknown as Record<string, unknown> });
            destroyed++;
        }
    }
    await Redis.set(cursorKey, String(ids.length < LIMIT ? 0 : ids.at(-1)));
    return destroyed;
}

export function startSetDestroyWatch(): void {
    let busy = false;
    setInterval(() => {
        if (busy) return;
        busy = true;
        void checkSets()
            .then((destroyed) => { if (destroyed !== 0) Debug("ingester:post_set_updates", `${destroyed} set(s) deleted by their owner`); })
            .catch((err: unknown) => {
                Debug("ingester:post_set_updates", `checking for deleted sets failed: ${String(err)}`);
                reportError(err, "set destroys");
            })
            .finally(() => { busy = false; });
    }, INTERVAL_MS);
}
