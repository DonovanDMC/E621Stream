import Debug from "@yiffy/debug";

import Config from "../config/Config.ts";
import DB from "../db/DB.ts";
import Redis, { fieldsToObject, type StreamEntry } from "../db/Redis.ts";
import { streamKey } from "../gateway/events.ts";
import { splitID } from "../gateway/history.ts";
import { reportError } from "../util/Sentry.ts";
import { Outage, tryLogStatus } from "../util/statusLog.ts";

const ARCHIVE_MS = 1000;
// a failed expiry is tried again this soon, instead of the next day
const EXPIRE_RETRY_MS = 5 * 60_000;
const PAGE = 1000;
const HOUR_MS = 60 * 60 * 1000;

// hours we know have a partition
const partitions: Array<number> = [];

const partitionName = (hour: number): string => `events_${new Date(hour).toISOString().slice(0, 13).replaceAll(/\D/g, "")}`;

async function ensurePartition(hour: number): Promise<void> {
    if (partitions.includes(hour)) return;
    await DB.unsafe(`CREATE TABLE IF NOT EXISTS "${partitionName(hour)}" PARTITION OF events FOR VALUES FROM (${hour}) TO (${hour + HOUR_MS})`);
    partitions.push(hour);
}

async function newestArchived(): Promise<string | null> {
    const [row] = await DB<Array<{ ms: string; seq: string }>>`SELECT ms, seq FROM events ORDER BY ms DESC, seq DESC LIMIT 1`;
    return row ? `${row.ms}-${row.seq}` : null;
}

/** Copies what's new on the stream to postgres, then trims the stream down to the live period */
export async function archive(): Promise<number> {
    let archived = await newestArchived();
    let copied = 0;
    for (;;) {
        const entries = await Redis.send("XRANGE", [streamKey, archived ? `(${archived}` : "-", "+", "COUNT", String(PAGE)]) as Array<StreamEntry>;
        if (entries.length === 0) break;
        const rows = entries.map(([id, fields]) => {
            const [ms, seq] = splitID(id);
            const item = fieldsToObject(fields);
            return { ms, seq, type: String(item.type), item };
        });
        for (const hour of [...new Set(rows.map(row => row.ms - (row.ms % HOUR_MS)))]) await ensurePartition(hour);
        await DB`
            INSERT INTO events (ms, seq, type, item)
            SELECT (row->>'ms')::BIGINT, (row->>'seq')::BIGINT, row->>'type', row->'item' FROM json_array_elements(${JSON.stringify(rows)}::TEXT::JSON) AS row
            ON CONFLICT DO NOTHING
        `;
        archived = entries.at(-1)![0];
        copied += entries.length;
        if (entries.length < PAGE) break;
    }
    if (archived) {
        // never past what's been copied, so a replay always finds everything in one or the other
        const live = Date.now() - (Config.streamLivePeriod * 60_000);
        const minID = splitID(archived)[0] < live ? archived : `${live}-0`;
        await Redis.send("XTRIM", [streamKey, "MINID", minID]);
    }
    return copied;
}

/**
 * Dropping a partition locks all of events, so if something's holding it this gives up rather than waiting.
 * Waiting would hold up everything else that uses events, and the pool with it
 */
async function dropPartition(name: string): Promise<void> {
    try {
        await DB.begin(async (tx) => {
            await tx`SET LOCAL lock_timeout = '5s'`;
            await tx.unsafe(`DROP TABLE IF EXISTS "${name}"`);
        });
    } catch (err) {
        const holders = await DB<Array<{ age: string | null; pid: number; query: string; state: string | null; type: string }>>`
            SELECT DISTINCT a.pid, a.backend_type AS type, a.state, (now() - a.xact_start)::text AS age, left(a.query, 200) AS query
            FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE l.granted AND l.relation IN ('events'::regclass, to_regclass(${name})) AND a.pid <> pg_backend_pid()
        `.catch(() => []);
        const held = holders.map(h => `${h.pid} (${h.type}, ${h.state ?? "?"} for ${h.age ?? "?"}): ${h.query}`).join("; ");
        throw new Error(`couldn't drop ${name}: ${String(err)}${held ? `, held by ${held}` : ""}`, { cause: err });
    }
}

export interface Shard {
    bytes: number;
    expired: boolean;
    hour: number;
    name: string;
    /** An estimate, from postgres' stats */
    rows: number;
}

/** Every hour of events, oldest first. Expired ones are what dropping them now would drop */
export async function listShards(now = Date.now()): Promise<Array<Shard>> {
    const before = now - (Config.replayPeriod * HOUR_MS);
    const rows = await DB<Array<{ bytes: string; name: string; rows: string | null }>>`
        SELECT child.relname AS name, stats.n_live_tup AS rows, pg_total_relation_size(child.oid) AS bytes FROM pg_inherits
        JOIN pg_class child ON child.oid = pg_inherits.inhrelid
        LEFT JOIN pg_stat_user_tables stats ON stats.relid = child.oid
        WHERE pg_inherits.inhparent = 'events'::regclass
    `;
    const shards: Array<Shard> = [];
    for (const row of rows) {
        const match = /^events_(\d{4})(\d{2})(\d{2})(\d{2})$/.exec(row.name);
        if (!match) continue;
        const hour = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]));
        shards.push({ bytes: Number(row.bytes), expired: Config.replayPeriod !== 0 && hour + HOUR_MS <= before, hour, name: row.name, rows: Number(row.rows ?? 0) });
    }
    return shards.toSorted((a, b) => a.hour - b.hour);
}

/** Drops the hours that are all older than the replay period */
export async function expire(): Promise<Array<string>> {
    const dropped: Array<string> = [];
    for (const { expired, hour, name } of await listShards()) {
        if (!expired) continue;
        await dropPartition(name);
        const known = partitions.indexOf(hour);
        if (known !== -1) partitions.splice(known, 1);
        dropped.push(name);
    }
    return dropped;
}

/** Notes what an expiry dropped in the status log, by is who ran it by hand */
export async function logExpired(dropped: Array<string>, by: string | null = null): Promise<void> {
    if (dropped.length === 0) return;
    Debug("ingester:archive", `dropped ${dropped.join(", ")}${by === null ? "" : ` for ${by}`}`);
    await tryLogStatus({ kind: "archive", source: "expire", level: "info", message: `dropped ${dropped.length} hour(s)${by === null ? "" : `, run by ${by}`}`, details: { dropped } });
}

/** When the daily expiry next runs */
export function nextExpiry(now = Date.now()): Date {
    const next = new Date(now);
    next.setUTCHours(Config.replayExpireHour, 0, 0, 0);
    if (next.getTime() <= now) next.setUTCDate(next.getUTCDate() + 1);
    return next;
}

/** Copies the stream every second and drops expired hours once a day. The first copy is waited for */
export async function startArchive(): Promise<void> {
    const copying = new Outage("archive", "copy"), expiring = new Outage("archive", "expire");
    const logged = async (outage: Outage, err?: unknown): Promise<void> => {
        await (err === undefined ? outage.ended() : outage.failed(err)).catch((logErr: unknown) => { Debug("ingester:archive", `couldn't log: ${String(logErr)}`); });
    };
    const copy = async (): Promise<void> => {
        const copied = await archive().catch(async (err: unknown) => {
            Debug("ingester:archive", `copying failed: ${String(err)}`);
            reportError(err, "archive copy");
            await logged(copying, err);
            // in case it was a partition being dropped by hand
            partitions.length = 0;
            return null;
        });
        if (copied !== null) await logged(copying);
        if (copied !== null && copied >= PAGE) Debug("ingester:archive", `copied ${copied} event(s)`);
        setTimeout(() => void copy(), ARCHIVE_MS);
    };
    const drop = async (): Promise<void> => {
        const dropped = await expire().catch(async (err: unknown) => {
            Debug("ingester:archive", `expiring failed: ${String(err)}`);
            reportError(err, "archive expire");
            await logged(expiring, err);
            return null;
        });
        if (dropped !== null) {
            await logged(expiring);
            await logExpired(dropped);
        }
        setTimeout(() => void drop(), dropped === null ? EXPIRE_RETRY_MS : nextExpiry().getTime() - Date.now());
    };
    await copy();
    setTimeout(() => void drop(), nextExpiry().getTime() - Date.now());
}
