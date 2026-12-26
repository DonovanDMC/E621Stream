import { UnexpectedResponseError } from "e621";

import Config from "../config/Config.ts";
import Redis from "../db/Redis.ts";
import { getHidingPosts, setHidingPosts } from "../gateway/hiddenPosts.ts";
import { getSnapshot } from "../gateway/snapshots.ts";
import { e621, request } from "../util/e621.ts";

import type { EventContext, EventType } from "../gateway/events.ts";
import type * as E621 from "e621-openapi/types";

// staff can hide pending posts for some amount of hours, we aren't told how many or if it's on
// https://github.com/e621ng/e621ng/pull/760
const hiddenKey = `${Config.redisPrefix}hidden_posts`;
// it's set in whole hours
const MIN_HIDDEN_MS = 60 * 60 * 1000;

type Lookup = "denied" | "gone" | "visible";

async function lookup(id: number): Promise<Lookup> {
    return request("hidden post check", async () => {
        try {
            return await e621.posts.get(id) === null ? "gone" : "visible";
        } catch (err) {
            // any other 403 is a problem with our account
            if (err instanceof UnexpectedResponseError && err.response?.status === 403 && JSON.stringify(err.error ?? "").includes("Post unavailable")) return "denied";
            throw err;
        }
    });
}

/** Whether e621 won't let us see a post. Ones we've seen in search aren't looked up unless they could've been hidden since */
export async function isHiddenPost(id: number, recheck = false): Promise<boolean> {
    const known = (await hiddenAmong([id])).has(id);
    if (!known && !recheck) {
        const post = await getSnapshot("post", id);
        if (post && !(post.flags.pending && await getHidingPosts())) return false;
    }
    const result = await lookup(id);
    // expunged while it was hidden
    if (result === "gone") return known;
    if (result === "visible") return false;
    await setHidingPosts();
    await Redis.send("ZADD", [hiddenKey, String(id), String(id)]);
    return true;
}

/** The post an event is about, for ones that say */
export function postOf(type: EventType, data: object, context?: EventContext): number | null {
    if (type.startsWith("post.")) return (data as { id: number }).id;
    const id = "post_id" in data ? data.post_id : context?.previous?.post_id;
    return typeof id === "number" ? id : null;
}

/** The ones we've been denied, and haven't sent a create for since */
export async function hiddenAmong(ids: Array<number>): Promise<Set<number>> {
    if (ids.length === 0) return new Set();
    const scores = await Redis.send("ZMSCORE", [hiddenKey, ...ids.map(String)]) as Array<number | string | null>;
    return new Set(ids.filter((_, i) => scores[i] !== null));
}

export async function oldestHidden(limit: number): Promise<Array<number>> {
    return (await Redis.send("ZRANGE", [hiddenKey, "0", String(limit - 1)]) as Array<string>).map(Number);
}

export async function forgetHidden(ids: Array<number>): Promise<void> {
    if (ids.length !== 0) await Redis.send("ZREM", [hiddenKey, ...ids.map(String)]);
}

// we can always see our own
const pendingAge = (post: E621.ExtendedPost): number | null => post.flags.pending && post.uploader_name.toLowerCase() !== Config.e621AuthUser.toLowerCase()
    ? Date.now() - Date.parse(post.created_at)
    : null;

/** A pending post this new can only be seen when they aren't being hidden, other than our own */
export const provesVisible = (post: E621.ExtendedPost): boolean => (pendingAge(post) ?? Infinity) < MIN_HIDDEN_MS;

/** The newest pending post we can see just stopped being hidden, so its age is about how long they're hidden for */
export function estimateHours(posts: Array<E621.ExtendedPost>): number | null {
    const ages = posts.map(pendingAge).filter(age => age !== null);
    return ages.length === 0 ? null : Math.floor(Math.min(...ages) / MIN_HIDDEN_MS);
}
