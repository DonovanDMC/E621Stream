import Debug from "@yiffy/debug";

import DB from "../db/DB.ts";
import { latestRun, type E621StatusRun } from "../db/models/E621StatusRun.ts";

const TRACK_MS = 5000;
// every service writes its own requests, this is long enough for them all to have
const SETTLE_MS = 5000;
// after this long without a request we don't know what it was in between
const GAP_MS = 2 * 60 * 1000;
const BATCH = 5000;
const SUMMARY_MS = 5 * 60 * 1000;
const RETENTION_DAYS = 30;

type Run = Omit<E621StatusRun, "id"> & { id: string | null };
interface Row { at: Date; endpoint: string; id: string; maintenance: boolean; status: number }

/** Adds the requests logged since the last time to the runs, returns how many there were */
export async function trackStatus(now = Date.now()): Promise<number> {
    const last = await latestRun();
    const until = new Date(now - SETTLE_MS);
    const rows = last
        ? await DB<Array<Row>>`SELECT id, at, endpoint, maintenance, status FROM e621_requests WHERE counted AND at >= ${last.last_seen_at} AND (at, id) > (${last.last_seen_at}, ${last.last_request_id}::BIGINT) AND at <= ${until} ORDER BY at, id LIMIT ${BATCH}`
        : await DB<Array<Row>>`SELECT id, at, endpoint, maintenance, status FROM e621_requests WHERE counted AND at <= ${until} ORDER BY at, id LIMIT ${BATCH}`;
    if (rows.length === 0) return 0;

    const runs: Array<Run> = last ? [last] : [];
    for (const { at, endpoint, id, maintenance, ...row } of rows) {
        // redirects and such are it working too
        const status = row.status >= 200 && row.status < 400 ? 200 : row.status;
        const run = runs.at(-1);
        if (run?.status === status && run.maintenance === maintenance && at.getTime() - run.last_seen_at.getTime() <= GAP_MS) {
            run.checks++;
            run.last_seen_at = at;
            run.last_request_id = id;
        } else runs.push({ id: null, status, maintenance, endpoint, checks: 1, started_at: at, last_seen_at: at, last_request_id: id });
    }

    await DB.begin(async () => {
        for (const { id, ...run } of runs) {
            if (id === null) await DB`INSERT INTO e621_status_runs ${DB(run)}`;
            else await DB`UPDATE e621_status_runs SET checks = ${run.checks}, last_seen_at = ${run.last_seen_at}, last_request_id = ${run.last_request_id} WHERE id = ${id}`;
        }
    });
    return rows.length;
}

/** Sums up the hours that have finished, then drops requests from over a month ago */
export async function summarizeRequests(now = new Date()): Promise<void> {
    // a minute late, so the last of the hour's have been written
    await DB`
        INSERT INTO e621_request_hours (hour, endpoint, requests, failed, p50, p90, p99, max)
        SELECT hour, endpoint, count(*), count(*) FILTER (WHERE status IN (0, 408) OR status >= 500),
            percentile_cont(0.5) WITHIN GROUP (ORDER BY ms), percentile_cont(0.9) WITHIN GROUP (ORDER BY ms), percentile_cont(0.99) WITHIN GROUP (ORDER BY ms), max(ms)
        FROM (SELECT date_trunc('hour', at, 'UTC') AS hour, endpoint, status, ms FROM e621_requests
            WHERE at >= COALESCE((SELECT max(hour) + INTERVAL '1 hour' FROM e621_request_hours), '-infinity') AND at < date_trunc('hour', ${now}::TIMESTAMPTZ - INTERVAL '1 minute', 'UTC')) requests
        GROUP BY GROUPING SETS ((hour), (hour, endpoint))
    `;
    await DB`DELETE FROM e621_requests WHERE at < ${new Date(now.getTime() - RETENTION_DAYS * 24 * 60 * 60 * 1000)}`;
}

function repeat(name: string, ms: number, fn: () => Promise<unknown>): void {
    const run = async (): Promise<void> => {
        await fn().catch((err: unknown) => { Debug("ingester:e621", `${name} failed: ${String(err)}`); });
        setTimeout(() => void run(), ms);
    };
    void run();
}

/** Works out when e621 went down and came back from the requests every service has made */
export function startE621Status(): void {
    repeat("tracking the status", TRACK_MS, async () => {
        while (await trackStatus() === BATCH);
    });
    repeat("summarizing requests", SUMMARY_MS, summarizeRequests);
}
