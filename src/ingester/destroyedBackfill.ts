import Debug from "@yiffy/debug";

import Config from "../config/Config.ts";
import DB from "../db/DB.ts";
import Redis from "../db/Redis.ts";
import { destroySnapshot, getReplacementSnapshots } from "../gateway/snapshots.ts";
import { backfillQueue, e621, request } from "../util/e621.ts";
import { reportError } from "../util/Sentry.ts";
import { Outage, tryLogStatus } from "../util/statusLog.ts";

import { DESTROYING_ACTIONS } from "./extra.ts";

import type * as E621 from "e621-openapi/types";

// destroyed records used to be deleted, so this marks the ones that were missed then. it runs until it's finished once
const stateKey = `${Config.redisPrefix}destroyed_backfill`;
const LIMIT = 320;

interface State {
    /** The oldest expunge event looked at so far */
    before: number | null;
    done: boolean;
}

export type ExpungedSource = (before: number | null) => Promise<Array<Pick<E621.PostEvent, "created_at" | "id" | "post_id">>>;

const e621Source: ExpungedSource = async before => request("expunged post events", async () => e621.postEvents.search({ action: "expunged", limit: LIMIT, ...before === null ? {} : { page: `b${before}` } }), backfillQueue);

// a record changed after the action that would've destroyed it isn't the one it destroyed
const versionBefore = DB`s.version <= (extract(epoch FROM (m.data->>'created_at')::timestamptz) * 1000)::bigint`;

/** From the mod actions we have, nothing is requested */
export async function destroyFromModActions(): Promise<number> {
    let marked = 0;
    // by id under key in the values, or by name
    const mark = async (action: string, resource: string, key: string | null): Promise<void> => {
        const match = key === null ? DB`s.data->>'name' = m.data->'values'->>'name'` : DB`s.id = (m.data->'values'->>${key})::bigint`;
        const { count } = await DB<Array<never> & { count: number }>`
            UPDATE snapshots s SET destroyed_at = (m.data->>'created_at')::timestamptz
            FROM snapshots m
            WHERE m.resource = 'mod_action' AND m.data->>'action' = ${action}
                AND s.resource = ${resource} AND ${match} AND s.destroyed_at IS NULL AND ${versionBefore}
        `;
        marked += count;
    };
    for (const { action, key, resource } of DESTROYING_ACTIONS) await mark(action, resource, key);
    // these only log the name
    await mark("tag_destroy", "tag", null);
    await mark("help_delete", "help_page", null);
    return marked;
}

/** Every expunge e621 has, newest first, picking up where it left off */
export async function destroyExpunged(source: ExpungedSource = e621Source): Promise<number> {
    const state = JSON.parse(await Redis.get(stateKey) ?? "{\"before\":null,\"done\":false}") as State;
    let marked = 0;
    for (;;) {
        const events = await source(state.before);
        for (const event of events) {
            const at = new Date(event.created_at);
            if (await destroySnapshot("post", event.post_id, at)) marked++;
            for (const replacement of await getReplacementSnapshots(event.post_id)) await destroySnapshot("post_replacement", replacement.id, at);
        }
        if (events.length !== 0) state.before = Math.min(...events.map(event => event.id));
        if (events.length < LIMIT) break;
        await Redis.set(stateKey, JSON.stringify(state));
    }
    return marked;
}

export async function backfillDestroyed(source?: ExpungedSource): Promise<{ expunged: number; modActions: number } | null> {
    const stored = await Redis.get(stateKey);
    if (stored !== null && (JSON.parse(stored) as State).done) return null;
    const modActions = await destroyFromModActions();
    Debug("ingester:backfill", `destroyed: ${modActions} marked from mod actions, looking up expunged posts`);
    const expunged = await destroyExpunged(source);
    await Redis.set(stateKey, JSON.stringify({ before: null, done: true } satisfies State));
    return { modActions, expunged };
}

export function startDestroyedBackfill(): void {
    const outage = new Outage("backfill", "destroyed");
    void backfillDestroyed()
        .then(async (result) => {
            if (result === null) return;
            Debug("ingester:backfill", `destroyed: done, ${result.modActions} from mod actions and ${result.expunged} expunged posts`);
            await outage.ended();
            await tryLogStatus({ kind: "backfill", source: "destroyed", level: "info", message: `marked ${result.modActions + result.expunged} destroyed record(s), ${result.modActions} from mod actions and ${result.expunged} expunged post(s)` });
        })
        // tried again on the next start, from where it got to
        .catch(async (err: unknown) => {
            Debug("ingester:backfill", `destroyed: failed: ${String(err)}`);
            reportError(err, "backfill", { source: "destroyed" });
            await outage.failed(err).catch(() => null);
        });
}
