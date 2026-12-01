import Debug from "@yiffy/debug";

import Config from "../config/Config.ts";
import DB from "../db/DB.ts";
import Redis from "../db/Redis.ts";
import { destroySnapshots } from "../gateway/snapshots.ts";
import { backfillQueue, e621, request } from "../util/e621.ts";

import { PHANTOM_POSTS } from "./phantomPosts.ts";

// the most e621 will count in one go
const RANGE = 240_000;
// a range with this few posts is listed outright, to find the exact ids
const LIST_LIMIT = 320;
// past this many, the rest are only counted and not narrowed down, it's a lot of requests each
const MAX_NARROWED = 500;
// a listed range with this few ids missing from it has each counted on its own, more and it's split
const PROBE_LIMIT = 16;
const CHECK_MS = 5000;

export type PostCountStatus = "pending" | "running" | "done" | "failed" | "cancelled";

export interface PostCountRange {
    e621: number;
    from: number;
    stored: number;
    to: number;
}

export interface PostCountCheck {
    /** Ids up to here have been counted */
    checked_to: number;
    e621: number;
    error: string | null;
    /** Stored, but not on e621. They're marked destroyed when they're found */
    extra: Array<number>;
    finished_at: string | null;
    id: string;
    /** Phantom posts from the known list that it came across, they aren't looked for again. Missing from checks made before this was tracked */
    known?: Array<number>;
    /** The highest post id when it started, newer ones aren't counted */
    max_id: number | null;
    /** On e621, but not stored */
    missing: Array<number>;
    /** Ranges where the counts differ, narrowed down as far as they went */
    ranges: Array<PostCountRange>;
    requested_at: string;
    requested_by: string;
    requests: number;
    started_at: string | null;
    status: PostCountStatus;
    stored: number;
    /** Counted by e621 but not in its search, and not already known. Its counts still have some expunged posts in them. Missing from checks made before this was tracked */
    unlisted?: Array<number>;
}

const checkKey = `${Config.redisPrefix}post_count_check`;

export async function getPostCountCheck(): Promise<PostCountCheck | null> {
    const raw = await Redis.get(checkKey);
    return raw ? JSON.parse(raw) as PostCountCheck : null;
}

async function save(check: PostCountCheck): Promise<void> {
    await Redis.set(checkKey, JSON.stringify(check));
}

export const isChecking = (check: PostCountCheck | null): boolean => check?.status === "pending" || check?.status === "running";

/** Null if one is already going */
export async function requestPostCountCheck(by: string): Promise<PostCountCheck | null> {
    if (isChecking(await getPostCountCheck())) return null;
    const check: PostCountCheck = {
        id: `p${Date.now().toString(36)}`,
        status: "pending",
        requested_by: by,
        requested_at: new Date().toISOString(),
        started_at: null,
        finished_at: null,
        error: null,
        max_id: null,
        checked_to: 0,
        e621: 0,
        stored: 0,
        requests: 0,
        ranges: [],
        missing: [],
        extra: [],
        unlisted: [],
        known: [],
    };
    await save(check);
    return check;
}

export async function cancelPostCountCheck(): Promise<boolean> {
    const check = await getPostCountCheck();
    if (!check || !isChecking(check)) return false;
    await save({ ...check, status: "cancelled", finished_at: new Date().toISOString() });
    return true;
}

class Cancelled extends Error {}

async function storedIn(from: number, to: number): Promise<number> {
    const [row] = await DB<Array<{ count: string }>>`SELECT count(*) AS count FROM snapshots WHERE resource = 'post' AND id BETWEEN ${from} AND ${to} AND destroyed_at IS NULL`;
    return Number(row!.count);
}

async function storedIDs(from: number, to: number): Promise<Array<number>> {
    const rows = await DB<Array<{ id: string }>>`SELECT id FROM snapshots WHERE resource = 'post' AND id BETWEEN ${from} AND ${to} AND destroyed_at IS NULL`;
    return rows.map(row => Number(row.id));
}

/** Where the posts are counted, e621 except in tests */
export interface PostSource {
    count(tags: string): Promise<{ capped: boolean; count: number }>;
    ids(tags: string, limit: number): Promise<Array<number>>;
}

const e621Source: PostSource = {
    count: async tags => request(`post count ${tags}`, async () => e621.posts.count(tags), backfillQueue),
    ids: async (tags, limit) => (await request(`posts ${tags}`, async () => e621.posts.search({ tags, limit }), backfillQueue)).map(post => post.id),
};

export async function runPostCountCheck(check: PostCountCheck, source = e621Source, phantoms: ReadonlyArray<number> = PHANTOM_POSTS): Promise<void> {
    // checked between requests, so a cancel doesn't wait for the whole thing, and before saving so it isn't undone
    const cancelled = async (): Promise<void> => {
        if ((await getPostCountCheck())?.status === "cancelled") throw new Cancelled();
    };
    const persist = async (): Promise<void> => {
        await cancelled();
        await save(check);
    };
    const ask = async <T>(fn: () => Promise<T>): Promise<T> => {
        await cancelled();
        check.requests++;
        return fn();
    };
    // capped means e621 gave up counting, so it's split until it doesn't
    const count = async (from: number, to: number): Promise<number> => {
        const result = await ask(async () => source.count(`status:any id:${from}..${to}`));
        if (!result.capped || from === to) return result.count;
        const middle = Math.floor((from + to) / 2);
        return await count(from, middle) + await count(middle + 1, to);
    };
    const known = (from: number, to: number): Array<number> => phantoms.filter(id => id >= from && id <= to);
    // matching, or off by just the known phantoms in it, so there's nothing to look for
    const settled = (from: number, to: number, onE621: number, stored: number): boolean => {
        const phantom = known(from, to);
        if (onE621 - stored !== phantom.length) return false;
        (check.known ??= []).push(...phantom);
        return true;
    };
    // ids search skips are either gone for good or still counted, the ones still counted are found by counting them
    const findUnlisted = async (from: number, to: number, listed: Array<number>, expected: number): Promise<void> => {
        const found = (id: number): void => {
            (phantoms.includes(id) ? check.known ??= [] : check.unlisted ??= []).push(id);
        };
        const skipped: Array<number> = [];
        for (let id = from; id <= to; id++) if (!listed.includes(id)) skipped.push(id);
        if (skipped.length <= expected) {
            for (const id of skipped) found(id);
            return;
        }
        if (skipped.length <= PROBE_LIMIT) {
            let left = expected;
            for (const id of skipped) {
                if (left === 0) break;
                if (await count(id, id) !== 0) {
                    found(id);
                    left--;
                }
            }
            return;
        }
        const middle = Math.floor((from + to) / 2);
        for (const [a, b] of [[from, middle], [middle + 1, to]] as const) {
            const counted = await count(a, b), inSearch = listed.filter(id => id >= a && id <= b).length;
            if (counted > inSearch) await findUnlisted(a, b, listed, counted - inSearch);
        }
    };
    const narrow = async (from: number, to: number, onE621: number, stored: number): Promise<void> => {
        if (onE621 <= LIST_LIMIT) {
            const theirs = await ask(async () => source.ids(`status:any id:${from}..${to}`, LIST_LIMIT)), ours = await storedIDs(from, to);
            const extra = ours.filter(id => !theirs.includes(id));
            check.missing.push(...theirs.filter(id => !ours.includes(id)));
            check.extra.push(...extra);
            // status:any has deleted posts too, so ones it doesn't have were destroyed. unless the listing and the count disagree
            if (theirs.length === onE621) await destroySnapshots("post", extra);
            if (onE621 > theirs.length) await findUnlisted(from, to, theirs, onE621 - theirs.length);
            check.ranges.push({ from, to, e621: onE621, stored });
            return;
        }
        const middle = Math.floor((from + to) / 2);
        for (const [a, b] of [[from, middle], [middle + 1, to]] as const) {
            const [theirs, ours] = [await count(a, b), await storedIn(a, b)];
            if (!settled(a, b, theirs, ours)) await narrow(a, b, theirs, ours);
        }
    };

    try {
        if (check.status === "pending") {
            const [newest] = await ask(async () => source.ids("status:any", 1));
            Object.assign(check, { status: "running", started_at: new Date().toISOString(), max_id: newest ?? 0 });
            await persist();
            Debug("ingester:posts", `${check.id}: verifying the post count, up to post ${check.max_id}`);
        }
        const maxID = check.max_id!;
        while (check.checked_to < maxID) {
            const from = check.checked_to + 1, to = Math.min(check.checked_to + RANGE, maxID);
            const [theirs, ours] = [await count(from, to), await storedIn(from, to)];
            if (!settled(from, to, theirs, ours)) {
                if (check.ranges.length < MAX_NARROWED) await narrow(from, to, theirs, ours);
                else check.ranges.push({ from, to, e621: theirs, stored: ours });
            }
            check.e621 += theirs;
            check.stored += ours;
            check.checked_to = to;
            await persist();
        }
        // uploaded while it ran, listed but not compared, e621 wasn't counted that far
        const past = await storedIn(maxID + 1, Number.MAX_SAFE_INTEGER);
        if (past !== 0) {
            check.ranges.push({ from: maxID + 1, to: Number.MAX_SAFE_INTEGER, e621: 0, stored: past });
        }
        check.status = "done";
    } catch (err) {
        if (err instanceof Cancelled) {
            check.status = "cancelled";
        } else {
            check.status = "failed";
            check.error = String(err);
        }
    }
    check.finished_at = new Date().toISOString();
    await save(check);
    Debug("ingester:posts", `${check.id}: ${check.status}, e621 has ${check.e621} posts and we have ${check.stored} (${check.requests} requests)`);
}

/** Runs checks asked for from the health page, and picks one back up after a restart */
export function startPostCountWatch(): void {
    let busy = false;
    setInterval(() => {
        if (busy) return;
        busy = true;
        void getPostCountCheck()
            .then(async (check) => { if (check && isChecking(check)) await runPostCountCheck(check); })
            .catch((err: unknown) => { Debug("ingester:posts", `verifying the post count failed: ${String(err)}`); })
            .finally(() => { busy = false; });
    }, CHECK_MS);
}
