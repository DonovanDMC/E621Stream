import Debug from "@yiffy/debug";

import Config from "../config/Config.ts";
import Redis from "../db/Redis.ts";
import { tryLogStatus } from "../util/statusLog.ts";

// the main thread has frozen for 15-20 minutes at a time, timers and all, so it can't notice itself. a worker
// watches for that and kills the process to get it restarted
const STALL_MS = 60_000;
const BEAT_MS = 1000;
const CHECK_MS = 5000;
export const stalledKey = `${Config.redisPrefix}ingester:stalled`;

export interface WatchdogOptions {
    beat: SharedArrayBuffer;
    checkMS: number;
    stallMS: number;
}

export function startWatchdog(stallMS = STALL_MS, checkMS = CHECK_MS): void {
    const beat = new BigInt64Array(new SharedArrayBuffer(8));
    const touch = (): void => { Atomics.store(beat, 0, BigInt(Date.now())); };
    touch();
    setInterval(touch, BEAT_MS);
    const worker = new Worker(new URL("watchdogWorker.ts", import.meta.url));
    worker.postMessage({ beat: beat.buffer, checkMS, stallMS } satisfies WatchdogOptions);
    worker.unref();
}

/** Logs the stall that got the last run killed, if there was one */
export async function reportStall(): Promise<void> {
    const stored = await Redis.get(stalledKey);
    if (stored === null) return;
    await Redis.del(stalledKey);
    const { at, since } = JSON.parse(stored) as { at: number; since: number };
    Debug("ingester", `the last run froze at ${new Date(since).toISOString()} and was restarted`);
    await tryLogStatus({
        kind: "ingester",
        level: "error",
        message: `froze for ${Math.round((at - since) / 1000)}s and was restarted`,
        started_at: new Date(since),
        ended_at: new Date(at),
    });
}
