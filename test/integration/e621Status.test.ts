import { beforeEach, expect, test } from "bun:test";

import Config from "../../src/config/Config.ts";
import DB from "../../src/db/DB.ts";
import { listRuns } from "../../src/db/models/E621StatusRun.ts";
import { summarizeRequests, trackStatus } from "../../src/ingester/e621Status.ts";
import { watchRequests } from "../../src/util/FileLog.ts";
import { endpointOf, failureOf, flushRequests, logRequest, resultOf } from "../../src/util/requestLog.ts";
import { reset } from "../helpers.ts";

beforeEach(reset);

const START = Date.UTC(2026, 11, 1);
const at = (seconds: number): Date => new Date(START + seconds * 1000);
const log = (seconds: number, status = 200, { counted = true, endpoint = "/posts", maintenance = false, ms = 100 } = {}): void => {
    logRequest({ at: at(seconds), service: "ingester", route: "direct", method: "GET", endpoint, status, maintenance, counted, ms });
};
const runs = async (): Promise<Array<Array<unknown>>> => (await listRuns(null, 1000)).map(run => [run.status, run.maintenance, run.checks, (run.started_at.getTime() - START) / 1000, (run.last_seen_at.getTime() - START) / 1000]);

test("endpoints don't have ids or searches", () => {
    const base = "https://e621.net";
    expect(endpointOf(`${base}/posts.json?tags=secret`)).toBe("/posts");
    expect(endpointOf(`${base}/posts/123.json`)).toBe("/posts/:id");
    expect(endpointOf(`${base}/users/somebody.json`)).toBe("/users/:id");
    expect(endpointOf(`${base}/users/me.json`)).toBe("/users/me");
    expect(endpointOf(`${base}/oauth/token`)).toBe("/oauth/token");
    expect(endpointOf(`${base}/db_export/tags-2026-12-01.csv.gz`)).toBe("/db_export/:id");
});

test("requests are logged as they're made, and still give back their response", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(async (input: Request | URL | string) => {
        const url = input as string;
        if (url.includes("/tags")) throw new DOMException("timed out", "TimeoutError");
        return url.includes("/posts") ? Response.json({ code: "maintenance" }, { status: 503 }) : Response.json([]);
    }, { preconnect: original.preconnect });
    try {
        watchRequests("tests", null);
        const res = await fetch(`${Config.e621BaseURL}/posts/5.json?tags=secret`);
        expect(await res.json()).toEqual({ code: "maintenance" });
        expect(await fetch(`${Config.e621BaseURL}/comments.json`).then(async r => r.json())).toEqual([]);
        expect(await fetch(`${Config.e621BaseURL}/tags.json`).catch((err: unknown) => (err as Error).name)).toBe("TimeoutError");
        await fetch(`${Config.e621BaseURL}/oauth/token`, { method: "POST" });
        await fetch("https://example.com/comments.json");
        await Bun.sleep(10);
        await flushRequests();
    } finally {
        globalThis.fetch = original;
    }
    const rows = await DB<Array<object>>`SELECT service, method, endpoint, status, maintenance, counted FROM e621_requests ORDER BY endpoint`;
    const base = { service: "tests", method: "GET", counted: true, maintenance: false };
    expect([...rows]).toEqual([
        { ...base, endpoint: "/comments", status: 200 },
        { ...base, endpoint: "/oauth/token", method: "POST", status: 200, counted: false },
        { ...base, endpoint: "/posts/:id", status: 503, maintenance: true },
        { ...base, endpoint: "/tags", status: 408 },
    ]);
});

test("only what's about e621 itself is counted", async () => {
    const counted = async (status: number, body: object | string = "<html>"): Promise<boolean> => (await resultOf(typeof body === "string" ? new Response(body, { status }) : Response.json(body, { status }))).counted;
    for (const status of [200, 302, 403, 500, 503, 522]) expect(await counted(status)).toBe(true);
    for (const status of [401, 404, 422, 429, 501]) expect(await counted(status)).toBe(false);
    expect(await counted(403, { message: "Post unavailable" })).toBe(false);

    const maintenance = Response.json({ code: "maintenance" }, { status: 503 });
    expect(await resultOf(maintenance)).toEqual({ status: 503, maintenance: true, counted: true });
    // it's still there for whoever made the request
    expect(await maintenance.json()).toEqual({ code: "maintenance" });
    expect(await resultOf(Response.json({}, { status: 503 }))).toMatchObject({ maintenance: false });

    expect(failureOf(new DOMException("timed out", "TimeoutError"), true)).toMatchObject({ status: 408, counted: true });
    expect(failureOf(new Error("refused"), false)).toMatchObject({ status: 0, counted: true });
    expect(failureOf(new Error("refused"), true)).toMatchObject({ status: 0, counted: false });
});

test("every change is kept, across as many batches as it takes", async () => {
    log(0);
    log(1, 302);
    log(2, 404, { counted: false });
    log(3, 522);
    await flushRequests();
    expect(await trackStatus(at(60).getTime())).toBe(3);
    expect(await runs()).toEqual([[200, false, 2, 0, 1], [522, false, 1, 3, 3]]);

    // at the same time as the last one
    log(3, 522);
    log(4, 503, { maintenance: true });
    log(5, 503);
    log(6);
    await flushRequests();
    await trackStatus(at(60).getTime());
    expect(await runs()).toEqual([[200, false, 2, 0, 1], [522, false, 2, 3, 3], [503, true, 1, 4, 4], [503, false, 1, 5, 5], [200, false, 1, 6, 6]]);
    expect(await trackStatus(at(60).getTime())).toBe(0);
});

test("requests that could still be missing some before them wait", async () => {
    log(0);
    log(10, 522);
    await flushRequests();
    expect(await trackStatus(at(12).getTime())).toBe(1);
    expect(await trackStatus(at(15).getTime())).toBe(1);
});

test("a run doesn't go across a gap", async () => {
    log(0);
    log(120);
    log(300);
    await flushRequests();
    await trackStatus(at(400).getTime());
    expect(await runs()).toEqual([[200, false, 2, 0, 120], [200, false, 1, 300, 300]]);
});

test("finished hours are summed up once, and old requests are dropped", async () => {
    for (let i = 1; i <= 100; i++) log(i, i > 98 ? 522 : 200, { ms: i * 10, endpoint: i > 50 ? "/posts" : "/tags" });
    log(3600);
    await flushRequests();
    const hours = async (): Promise<Array<unknown>> => DB`SELECT endpoint, requests, failed, p50, p90, max FROM e621_request_hours ORDER BY hour, endpoint NULLS FIRST`;
    await summarizeRequests(at(3600));
    expect(await hours()).toHaveLength(0);
    for (let i = 0; i < 2; i++) await summarizeRequests(at(3700));
    expect([...await hours()]).toEqual([
        { endpoint: null, requests: 100, failed: 2, p50: 505, p90: 901, max: 1000 },
        { endpoint: "/posts", requests: 50, failed: 2, p50: 755, p90: 951, max: 1000 },
        { endpoint: "/tags", requests: 50, failed: 0, p50: 255, p90: 451, max: 500 },
    ]);

    await summarizeRequests(at(31 * 24 * 60 * 60));
    expect(await DB`SELECT id FROM e621_requests`).toHaveLength(0);
    // the hour that was still going before it was dropped
    expect(await hours()).toHaveLength(5);
});
