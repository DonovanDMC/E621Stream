import type { EventType, PrivateEventType } from "./events.ts";

/** What a client says it's built on, our libraries send their own */
export interface Library {
    name: string;
    version: string;
}

/** What advisories are matched against */
export interface AdvisoryTarget {
    library: Library | null;
    types: Array<EventType | PrivateEventType>;
}

export type AdvisoryLevel = "info" | "deprecated";

export interface Advisory {
    /** Who it's for, in words, for /info and the site */
    audience: string;
    id: string;
    level: AdvisoryLevel;
    message: string;
    /** When what it's about stops working, only for deprecated ones */
    sunset?: string;
    /** A page on the site, like /events#event-types */
    url?: string;
    applies(target: AdvisoryTarget): boolean;
}

// subscribed to any of these
const subscribed = (...types: Array<EventType | PrivateEventType>) => (target: AdvisoryTarget): boolean => types.some(type => target.types.includes(type));

/** Whether a dotted version is before another, missing parts count as 0 */
export function olderThan(version: string, than: string): boolean {
    const a = version.split(/[.+-]/).map(Number), b = than.split(/[.+-]/).map(Number);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const x = a[i] ?? 0, y = b[i] ?? 0;
        if (Number.isNaN(x) || Number.isNaN(y)) return false;
        if (x !== y) return x < y;
    }
    return false;
}

/** One of our libraries, before a version */
export const libraryBefore = (name: string, version: string) => (target: AdvisoryTarget): boolean => target.library?.name === name && olderThan(target.library.version, version);

// newest first. they're sent to every client they apply to when it's identified, and when its subscriptions change
export const ADVISORIES: Array<Advisory> = [
    {
        id: "post-deletions",
        level: "info",
        audience: "subscribed to post_flag events",
        message: "e621 moved deletions out of post flags, flags don't say if they're a deletion anymore. Deletions are post_deletion.create, and post_deletion.update when they're undone.",
        url: "/events#event-types",
        applies: subscribed("post_flag.create", "post_flag.update"),
    },
];

export function advisoriesFor(target: AdvisoryTarget, advisories = ADVISORIES): Array<Advisory> {
    return advisories.filter(advisory => advisory.applies(target));
}

/** What's sent and listed, without the matching */
export function describeAdvisory({ audience, id, level, message, sunset, url }: Advisory, base: string): { audience: string; id: string; level: AdvisoryLevel; message: string; sunset: string | null; url: string | null } {
    return { id, level, audience, message, sunset: sunset ?? null, url: url === undefined ? null : new URL(url, base).href };
}
