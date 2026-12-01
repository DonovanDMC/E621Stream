import { writeSync } from "node:fs";

import { createRedis } from "../db/Redis.ts";

import { stalledKey, type WatchdogOptions } from "./watchdog.ts";

declare const self: Worker;

// redis is only a note for the next run, it can't hold up the restart
const NOTE_TIMEOUT_MS = 2000;

self.onmessage = (message: MessageEvent<WatchdogOptions>): void => {
    const { checkMS, stallMS } = message.data;
    const beat = new BigInt64Array(message.data.beat);
    let killing = false;
    const restart = async (since: number): Promise<void> => {
        killing = true;
        // console goes through the main thread, which is the one that's stuck
        writeSync(2, `[${new Date().toISOString()}] watchdog: the main thread hasn't run since ${new Date(since).toISOString()}, restarting\n`);
        const redis = createRedis();
        await Promise.race([redis.set(stalledKey, JSON.stringify({ at: Date.now(), since })), Bun.sleep(NOTE_TIMEOUT_MS)]).catch(() => null);
        process.kill(process.pid, "SIGKILL");
    };
    setInterval(() => {
        const since = Number(Atomics.load(beat, 0));
        if (!killing && Date.now() - since >= stallMS) void restart(since);
    }, checkMS);
};
