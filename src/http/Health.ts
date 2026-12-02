import Config from "../config/Config.ts";
import StatusEntry from "../db/models/StatusEntry.ts";
import Redis from "../db/Redis.ts";
import { latestEvent } from "../gateway/events.ts";
import { oldestID, splitID, storedCount } from "../gateway/history.ts";
import { getRecovery, isActive, type Recovery } from "../gateway/recovery.ts";
import { getDataCounts } from "../ingester/data.ts";
import { getFeedHealth } from "../ingester/health.ts";
import { getPostCountCheck, type PostCountCheck } from "../ingester/postCount.ts";
import { getLatency, type Latency } from "../util/latency.ts";
import { getRouteStates, type RouteState } from "../util/Route.ts";
import { checkServices, type CheckResult } from "../util/util.ts";

import { connectionCount } from "./Status.ts";

// a feed that hasn't polled in this many of its intervals (and at least the minimum) is stuck
const STALE_INTERVALS = 5;
const STALE_MIN_MS = 2 * 60_000;

export interface FeedProblem {
    error: string | null;
    name: string;
    since: string | null;
}

export type EgressHealth = { name: string } & ({ connections: number; ok: true; tunnels: number; uptime: number } | { error: string; ok: false });

export interface HealthData {
    egress: Array<EgressHealth>;
    events: { last_event_at: string | null; oldest_at: string | null; stored: number };
    feeds: { failing: Array<FeedProblem>; paused: Array<string>; stale: Array<FeedProblem>; total: number };
    gateway: { connections: number };
    ingester: { started_at: string | null; version: string | null };
    latency: Latency | null;
    open_status: number;
    post_count: PostCountCheck | null;
    posts: { counted_at: string | null; destroyed: number | null; newest_id: number | null; stored: number | null };
    recovery: Recovery | null;
    routes: Record<string, RouteState>;
    services: { postgres: CheckResult; redis: CheckResult };
}

const EGRESS_TIMEOUT_MS = 2000;

// asked directly, the proxy urls have the secret in them so it's taken out
async function egressHealth(): Promise<Array<EgressHealth>> {
    return Promise.all(Config.e621EgressProxies.map(async (proxy): Promise<EgressHealth> => {
        const url = new URL(proxy);
        const name = url.hostname.split(".")[0]!;
        Object.assign(url, { username: "", password: "", pathname: "/health" });
        try {
            const res = await fetch(url, { signal: AbortSignal.timeout(EGRESS_TIMEOUT_MS) });
            if (!res.ok) return { name, ok: false, error: `${res.status} ${res.statusText}` };
            const { connections, tunnels, uptime } = await res.json() as { connections: number; tunnels: number; uptime: number };
            return { name, ok: true, connections, tunnels, uptime };
        } catch (err) {
            return { name, ok: false, error: err instanceof Error ? err.message : String(err) };
        }
    }));
}

export async function getHealth(now = Date.now()): Promise<HealthData> {
    const [services, startedAt, version, health, connections, latency, routes, recovery, open, stored, oldest, last, counts, newest, postCount, egress] = await Promise.all([
        checkServices(5000, false),
        Redis.get(`${Config.redisPrefix}ingester:started_at`),
        Redis.get(`${Config.redisPrefix}ingester:version`),
        getFeedHealth(),
        connectionCount(),
        getLatency(),
        getRouteStates(),
        getRecovery(),
        StatusEntry.incompleteCount(),
        storedCount(),
        oldestID(),
        latestEvent().then(event => event?.time ?? null),
        getDataCounts(),
        Redis.hget(`${Config.redisPrefix}cursors`, "posts:max_id"),
        getPostCountCheck(),
        egressHealth(),
    ]);
    const feeds = Object.entries(health).map(([name, feed]) => ({ name, ...feed }));
    const stale = (feed: typeof feeds[number]): boolean => !feed.paused && feed.last_ok_at !== undefined && feed.last_ok_at !== null
        && now - Date.parse(feed.last_ok_at) > Math.max(STALE_MIN_MS, (feed.interval_ms ?? 0) * STALE_INTERVALS);
    return {
        services,
        egress,
        ingester: { started_at: startedAt, version },
        feeds: {
            total: feeds.length,
            failing: feeds.filter(feed => feed.error).map(feed => ({ name: feed.name, error: feed.error ?? null, since: feed.last_ok_at ?? null })),
            stale: feeds.filter(stale).map(feed => ({ name: feed.name, error: null, since: feed.last_ok_at ?? null })),
            paused: feeds.filter(feed => feed.paused).map(feed => feed.name),
        },
        gateway: { connections },
        latency,
        routes,
        recovery: isActive(recovery) ? recovery : null,
        open_status: open,
        events: { stored, oldest_at: oldest === null ? null : new Date(splitID(oldest)[0]).toISOString(), last_event_at: last },
        posts: { stored: counts?.resources.post?.stored ?? null, destroyed: counts?.resources.post?.destroyed ?? null, counted_at: counts?.computed_at ?? null, newest_id: newest === null ? null : Number(newest) },
        post_count: postCount,
    };
}
