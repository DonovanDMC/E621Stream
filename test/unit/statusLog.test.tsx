import { expect, test } from "bun:test";

import { pageNumbers } from "../../src/http/views/partials/Pager.tsx";
import StatusEntries from "../../src/http/views/StatusEntries.tsx";

import type { StatusEntryView } from "../../src/db/models/StatusEntry.ts";

const entry = (fields: Partial<StatusEntryView>): StatusEntryView => ({
    id: 1, kind: "feed_skipped", source: "posts", level: "warning", message: "skipped", details: {},
    started_at: "2026-11-01T00:00:00.000Z", ended_at: "2026-11-01T00:00:00.000Z", completed_at: null, completed_by: null, ...fields,
});

test("admins can complete open entries and reopen completed ones, but not info", async () => {
    const html = await (
        <StatusEntries
            incomplete={false}
            open={1}
            page={1}
            pages={1}
            total={3}
            entries={[
                entry({ id: 1 }),
                entry({ id: 2, completed_at: "2026-11-01T01:00:00.000Z", completed_by: "<i>someone</i>" }),
                entry({ id: 3, level: "info", kind: "ingester", source: null, completed_at: "2026-11-01T00:00:00.000Z" }),
            ]}
        />
    );
    expect(html.match(/action="\/admin\/status\/complete"/g)).toHaveLength(1);
    expect(html.match(/action="\/admin\/status\/reopen"/g)).toHaveLength(1);
    expect(html).toContain("/admin/status/complete-all");
    expect(html).toContain("&lt;i&gt;someone&lt;/i&gt;");
    expect(html).toContain("name=\"return_to\" value=\"/admin/status\"");
});

test("kinds are shown by name, unless they don't have one", async () => {
    const html = await <StatusEntries incomplete={false} open={0} page={1} pages={1} total={2} entries={[entry({ id: 1 }), entry({ id: 2, kind: "something_new" })]} />;
    expect(html).toContain("Feed skipped updates");
    expect(html).not.toContain(">feed_skipped<");
    expect(html).toContain(">something_new<");
});

test("pages near the current one are linked, the rest are cut down to the first and last", () => {
    expect(pageNumbers(1, 1)).toEqual([1]);
    expect(pageNumbers(1, 4)).toEqual([1, 2, 3, 4]);
    expect(pageNumbers(1, 10)).toEqual([1, 2, 3, null, 10]);
    expect(pageNumbers(6, 10)).toEqual([1, null, 4, 5, 6, 7, 8, null, 10]);
    expect(pageNumbers(10, 10)).toEqual([1, null, 8, 9, 10]);
});

test("the admin pager keeps the open filter, and completing comes back to the same page", async () => {
    const html = await <StatusEntries incomplete open={250} page={2} pages={3} total={250} entries={[entry({ id: 1 })]} />;
    expect(html).toContain("href=\"/admin/status?incomplete=1&page=3\"");
    // page 1 is left off
    expect(html).toContain("href=\"/admin/status?incomplete=1\"");
    expect(html).toContain("name=\"return_to\" value=\"/admin/status?incomplete=1&page=2\"");
    expect(await <StatusEntries incomplete={false} open={0} page={1} pages={1} total={1} entries={[entry({ id: 1 })]} />).not.toContain("pagination");
});
