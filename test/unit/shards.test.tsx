import { expect, test } from "bun:test";

import Shards from "../../src/http/views/Shards.tsx";

test("expired shards are shown in red, with how many the button would drop", async () => {
    const hour = Date.UTC(2026, 10, 27, 16);
    const html = await (
        <Shards
            next={new Date("2026-12-02T06:00:00Z")}
            shards={[
                { bytes: 2048, expired: true, hour, name: "events_2026112716", rows: 1000 },
                { bytes: 4096, expired: false, hour: hour + 3_600_000, name: "events_2026112717", rows: 2000 },
            ]}
        />
    );
    expect(html.match(/<tr class="shard-expired">/g)).toHaveLength(1);
    expect(html).toMatch(/<tr class="shard-expired">\s*<td><code>events_2026112716<\/code>/);
    expect(html).toContain("Expire Now (1)");
    expect(html).toContain("2026-12-02 06:00 UTC");
    expect(html).toContain("3,000 events");
});

test("the button is off with nothing to expire", async () => {
    const html = await <Shards next={new Date()} shards={[{ bytes: 1, expired: false, hour: 0, name: "events_1970010100", rows: 1 }]} />;
    expect(html).toContain("Expire Now (0)");
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).not.toContain("shard-expired");
});
