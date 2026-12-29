import Debug from "@yiffy/debug";

import DB from "../db/DB.ts";

const FLUSH_MS = 2000;
// while the database is down, the oldest are dropped past this
const MAX_PENDING = 10_000;

export interface RequestResult {
    counted: boolean;
    maintenance: boolean;
    status: number;
}

export interface LoggedRequest extends RequestResult {
    at: Date;
    endpoint: string;
    method: string;
    ms: number;
    route: string;
    service: string;
}

// anything else after the first part of a path could be an id or a name
const KEPT = new Set(["list", "me", "token"]);
// still works while the rest of e621 is down for maintenance
export const NOT_COUNTED = new Set(["/oauth/token"]);

/** /posts/123.json?x=y -> /posts/:id */
export function endpointOf(url: string): string {
    const [first = "", ...rest] = new URL(url).pathname.replace(/\.json$/, "").split("/").slice(1);
    return `/${[first, ...rest.map(part => KEPT.has(part) ? part : ":id")].join("/")}`;
}

const isJSON = (res: Response): boolean => res.headers.get("Content-Type")?.includes("json") ?? false;

/** Reads a copy of the body when it's needed, so call it before the response is used */
export async function resultOf(res: Response): Promise<RequestResult> {
    const { status } = res;
    if (status === 503 && isJSON(res)) {
        const body = await res.clone().json().catch(() => null) as { code?: unknown } | null;
        return { status, maintenance: body?.code === "maintenance", counted: true };
    }
    // cloudflare's challenges are html, e621's own 403s are json
    if (status === 403) return { status, maintenance: false, counted: !isJSON(res) };
    // 501s are sometimes sent while everything's working
    return { status, maintenance: false, counted: status < 400 || (status >= 500 && status !== 501) };
}

export function failureOf(err: unknown, proxied: boolean): RequestResult {
    if (err instanceof Error && err.name === "TimeoutError") return { status: 408, maintenance: false, counted: true };
    // it's more likely to be the proxy
    return { status: 0, maintenance: false, counted: !proxied };
}

let pending: Array<LoggedRequest> = [];
let timer: NodeJS.Timeout | null = null;

export async function flushRequests(): Promise<void> {
    timer = null;
    const rows = pending;
    pending = [];
    if (rows.length === 0) return;
    try {
        for (let i = 0; i < rows.length; i += 1000) await DB`INSERT INTO e621_requests ${DB(rows.slice(i, i + 1000))}`;
    } catch (err) {
        Debug("requests", `couldn't log ${rows.length} request(s): ${String(err)}`);
        pending = [...rows, ...pending].slice(-MAX_PENDING);
        schedule();
    }
}

function schedule(): void {
    if (timer) return;
    timer = setTimeout(() => void flushRequests(), FLUSH_MS);
    timer.unref();
}

/** Never waits on the database, they're written together every couple seconds */
export function logRequest(request: LoggedRequest): void {
    pending.push(request);
    schedule();
}
