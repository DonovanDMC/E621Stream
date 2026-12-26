import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { EVENT_TYPES } from "../../src/gateway/events.ts";
import { setHidingHours, setHidingPosts } from "../../src/gateway/hiddenPosts.ts";
import { STORED_RESOURCES } from "../../src/ingester/sources.ts";
import { logStatus } from "../../src/util/statusLog.ts";
import { reset, startService, stopService } from "../helpers.ts";

const PORT = 4200, URL = `http://127.0.0.1:${PORT}`;

let server: Bun.Subprocess | undefined;
beforeAll(async () => {
    await reset();
    await logStatus({ kind: "feed_outage", source: "posts", level: "error", message: "failed 2 times", details: { failures: 2, errors: ["<b>boom</b>"] }, ended_at: null });
    await logStatus({ kind: "feed_skipped", source: "tags", level: "warning", message: "skipped", details: { skipped: { from: "2026-11-01T00:00:00.000Z", to: "2026-11-01T00:05:00.000Z" } } });
    await setHidingPosts();
    await setHidingHours(48);
    server = await startService("src/http/index.tsx", URL, { HTTP_PORT: String(PORT) });
});
afterAll(async () => stopService(server));

const get = async (path: string): Promise<Response> => fetch(`${URL}${path}`, { redirect: "manual" });

describe("json", () => {
    test("/health", async () => {
        const res = await get("/health");
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ ok: true, last_id: null, redis: { status: "up" }, postgres: { status: "up" } });
    });

    test("/info", async () => {
        const res = await get("/info");
        expect(res.headers.get("access-control-allow-origin")).toBe("*");
        expect(await res.json()).toMatchObject({ name: "E621Stream", protocol_version: 2, protocol_versions: [2], websocket_url: Bun.env.PUBLIC_WS_URL, events: EVENT_TYPES, snapshot_resources: STORED_RESOURCES });
    });

    for (const path of ["/stats", "/status.json"]) {
        test(path, async () => {
            const res = await get(path);
            expect(res.status).toBe(200);
            expect(res.headers.get("content-type")).toContain("application/json");
        });
    }
});

test("the status log is paged", async () => {
    const json = await (await get("/status.json?log_page=5")).json() as { status_log: Array<unknown>; status_log_page: unknown };
    // two entries fit on one page, so past the end is page 1
    expect(json.status_log_page).toEqual({ page: 1, pages: 1, total: 2 });
    expect(json.status_log).toHaveLength(2);
});

test("the status log is shown, without who completed things", async () => {
    const json = await (await get("/status.json")).json() as { status_log: Array<Record<string, unknown>> };
    expect(json.status_log.map(entry => entry.kind)).toEqual(["feed_outage", "feed_skipped"]);
    expect(json.status_log[0]).not.toHaveProperty("completed_by");
    const page = await (await get("/status")).text();
    expect(page).toContain("ongoing");
    expect(page).toContain("&lt;b&gt;boom&lt;/b&gt;");
    expect(page).toContain("2026-11-01 00:05 UTC");
});

test("the status page says when posts are being hidden", async () => {
    expect(await (await get("/status.json")).json()).toMatchObject({ hidden_posts: { hours: 48 } });
    expect(await (await get("/status")).text()).toContain("for about 48 hours after");
});

describe("pages", () => {
    for (const path of ["/", "/subscriptions", "/events", "/replaying", "/snapshots", "/compression", "/close-codes", "/clients", "/status"]) {
        test(path, async () => {
            const res = await get(path);
            expect(res.status).toBe(200);
            expect(res.headers.get("cache-control")).toBe("no-cache");
            expect(await res.text()).toContain("</html>");
        });
    }

    test("unknown pages 404", async () => {
        expect((await get("/nope")).status).toBe(404);
    });
});

describe("logged in pages", () => {
    for (const path of ["/me", "/admin", "/admin/clients", "/admin/bans", "/admin/database", "/admin/status", "/admin/shards", "/admin/health"]) {
        test(`${path} sends you to log in, and isn't cached`, async () => {
            const res = await get(path);
            expect(res.status).toBeGreaterThanOrEqual(300);
            expect(res.status).toBeLessThan(400);
            expect(res.headers.get("cache-control")).toBe("no-store");
        });
    }
});
