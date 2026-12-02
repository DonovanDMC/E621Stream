import { expect, test } from "bun:test";

import Health from "../../src/http/views/Health.tsx";

import type { HealthData } from "../../src/http/Health.ts";
import type { PostCountCheck } from "../../src/ingester/postCount.ts";

const check = (fields: Partial<PostCountCheck>): PostCountCheck => ({
    id: "p1", status: "done", requested_by: "<b>someone</b>", requested_at: "2026-12-01T00:00:00.000Z", started_at: "2026-12-01T00:00:00.000Z", finished_at: "2026-12-01T01:00:00.000Z",
    error: null, max_id: 1000, checked_to: 1000, e621: 1000, stored: 998, requests: 10, ranges: [{ from: 1, to: 300, e621: 300, stored: 298 }], missing: [5, 6], extra: [], ...fields,
});

const health = (fields: Partial<HealthData>): HealthData => ({
    services: { postgres: { ok: true, ms: 1 }, redis: { ok: false, ms: 5000, error: "redis timed out" } },
    egress: [{ name: "egress-1", ok: true, connections: 3, tunnels: 2, uptime: 7300 }, { name: "egress-2", ok: false, error: "<refused>" }],
    ingester: { started_at: "2026-12-01T00:00:00.000Z", version: "1.0.0" },
    feeds: { total: 3, failing: [{ name: "posts", error: "<oops>", since: null }], stale: [], paused: ["tags"] },
    gateway: { connections: 2 },
    latency: null,
    routes: { direct: { failing: true, since: "2026-12-01T00:00:00.000Z" } },
    recovery: null,
    open_status: 0,
    events: { stored: 10, oldest_at: null, last_event_at: null },
    posts: { stored: 998, destroyed: 3, counted_at: null, newest_id: 1000 },
    post_count: null,
    ...fields,
});

test("problems are shown, escaped", async () => {
    const html = await <Health health={health({})} />;
    expect(html).toContain("redis timed out");
    expect(html).toContain("&lt;oops&gt;");
    expect(html).toContain("2/3 ok");
    expect(html).toContain("Verify Post Count");
});

test("a finished check shows the difference and the missing posts", async () => {
    const html = await <Health health={health({ post_count: check({}) })} />;
    expect(html).toContain("2 missing");
    expect(html).toContain("href=\"https://e621.net/posts/5\"");
    expect(html).toContain("&lt;b&gt;someone&lt;/b&gt;");
    expect(html).toContain("1..300");
});

test("a running check can be cancelled instead", async () => {
    const html = await <Health health={health({ post_count: check({ status: "running", checked_to: 500, finished_at: null }) })} />;
    expect(html).toContain("/admin/health/post-count/cancel");
    expect(html).not.toContain("Verify Post Count");
    expect(html).toContain("50.0%");
});

test("posts e621 counts but won't list don't count as missing", async () => {
    const html = await <Health health={health({ post_count: check({ e621: 1000, stored: 999, unlisted: [70912], missing: [], ranges: [] }) })} />;
    expect(html).toContain("they match");
    expect(html).toContain("1 of e621's aren't in its search");
    expect(html).toMatch(/<textarea[^>]*>70912<\/textarea>/);
});

test("known phantoms count toward matching, and only new ones are listed to copy", async () => {
    const html = await <Health health={health({ post_count: check({ e621: 1000, stored: 997, known: [1, 2], unlisted: [3], missing: [], ranges: [] }) })} />;
    expect(html).toContain("they match");
    expect(html).toContain("2 already known, 1 new");
    expect(html).toMatch(/<textarea[^>]*>3<\/textarea>/);
});

test("each egress is shown, with its uptime or why it couldn't be reached", async () => {
    const html = await <Health health={health({})} />;
    expect(html).toContain("up 2h 1m, 2 tunnel(s) open");
    expect(html).toContain("unreachable: &lt;refused&gt;");
    expect(await <Health health={health({ egress: [] })} />).toContain("requests go straight to e621");
});
