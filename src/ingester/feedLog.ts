import Debug from "@yiffy/debug";

import Config from "../config/Config.ts";
import DB from "../db/DB.ts";
import StatusEntry from "../db/models/StatusEntry.ts";
import Redis from "../db/Redis.ts";
import { getRecovery, getRecoveryHistory } from "../gateway/recovery.ts";
import { completeRecovered, logStatus, Outage } from "../util/statusLog.ts";

export interface PollResult {
    published: number;
    /** When a feed fell too far behind and jumped ahead */
    skipped?: { from: number; to: number };
}

const SKIPPED_MESSAGE = "too many changes to catch up on in one poll, some were skipped";
const outages = new Map<string, Outage>();
function outageOf(feed: string): Outage {
    let outage = outages.get(feed);
    if (!outage) outages.set(feed, outage = new Outage("feed_outage", feed));
    return outage;
}

const skippedRange = (skipped: { from: number; to: number }): { from: string; to: string } => ({ from: new Date(skipped.from).toISOString(), to: new Date(skipped.to).toISOString() });

export async function feedFailed(feed: string, err: unknown): Promise<void> {
    await outageOf(feed).failed(err);
}

/** Closes the feed's outage, a skip is logged even without one */
export async function feedSucceeded(feed: string, result: PollResult): Promise<void> {
    const skipped = result.skipped ? { skipped: skippedRange(result.skipped) } : undefined;
    const ended = await outageOf(feed).ended(skipped, skipped && "some updates were skipped");
    if (!ended && skipped) await logStatus({ kind: "feed_skipped", source: feed, level: "warning", message: SKIPPED_MESSAGE, details: skipped });
}

// what the feed log in redis used to be
interface FeedIncident {
    duration_ms: number | null;
    ended_at: string | null;
    errors: Array<string>;
    failures: number;
    feed: string;
    skipped: { from: string; to: string } | null;
    started_at: string;
}

/** Moves the old feed log out of redis, ones a recovery has since filled in are completed */
export async function importFeedLog(): Promise<void> {
    const key = `${Config.redisPrefix}feeds:log`;
    const entries = await Redis.lrange(key, 0, -1);
    if (entries.length === 0) return;
    // all or nothing, so a retry doesn't double them up
    await DB.begin(async () => {
        await move(entries.map(entry => JSON.parse(entry) as FeedIncident));
        // the current one isn't in the history until the next is started
        const recoveries = [await getRecovery(), ...await getRecoveryHistory(50)];
        for (const recovery of recoveries) if (recovery?.status === "done") await completeRecovered(recovery);
    });
    await Redis.del(key);
    Debug("ingester", `moved ${entries.length} feed log entries to the status log`);
}

async function move(incidents: Array<FeedIncident>): Promise<void> {
    // oldest first, so they're numbered in order
    for (const incident of incidents.toReversed()) {
        const started = new Date(incident.started_at);
        const details = { ...incident.skipped ? { skipped: incident.skipped } : {}, ...incident.failures === 0 ? {} : { failures: incident.failures, errors: incident.errors } };
        await StatusEntry.create(incident.failures === 0
            ? { kind: "feed_skipped", source: incident.feed, level: "warning", message: SKIPPED_MESSAGE, details, started_at: started, ended_at: started }
            : { kind: "feed_outage", source: incident.feed, level: "error", message: `failed ${incident.failures} time${incident.failures === 1 ? "" : "s"}${incident.skipped ? ", some updates were skipped" : ""}`, details, started_at: started, ended_at: incident.ended_at ? new Date(incident.ended_at) : started });
    }
}
