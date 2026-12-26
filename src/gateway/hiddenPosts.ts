import Config from "../config/Config.ts";
import Redis from "../db/Redis.ts";

import { publishNotice, type Notice } from "./events.ts";

const hidingKey = `${Config.redisPrefix}hiding_posts`;
const hoursKey = `${Config.redisPrefix}hiding_posts:hours`;

export interface HiddenPostsNotice extends Notice<"hidden_posts"> {
    enabled: boolean;
    since: string; // ISO timestamp
}

export interface HidingPosts {
    since: string; // ISO timestamp
}

/** Set while e621 is hiding pending posts */
export async function getHidingPosts(): Promise<HidingPosts | null> {
    const raw = await Redis.get(hidingKey);
    return raw ? JSON.parse(raw) as HidingPosts : null;
}

export async function setHidingPosts(): Promise<void> {
    const since = new Date().toISOString();
    // more than one feed can run into it at once
    if (await Redis.send("SET", [hidingKey, JSON.stringify({ since } satisfies HidingPosts), "NX"]) === null) return;
    await publishNotice("hidden_posts", { enabled: true, since });
}

/** About how many hours they're hidden for, if we've been able to tell */
export async function getHidingHours(): Promise<number | null> {
    const hours = await Redis.get(hoursKey);
    return hours ? Number(hours) : null;
}

export async function setHidingHours(hours: number): Promise<void> {
    await Redis.set(hoursKey, String(hours));
}

export async function clearHidingPosts(): Promise<void> {
    await Redis.del(hoursKey);
    if (await Redis.del(hidingKey) === 0) return;
    await publishNotice("hidden_posts", { enabled: false, since: new Date().toISOString() });
}
