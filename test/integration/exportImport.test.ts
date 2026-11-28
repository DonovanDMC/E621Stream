import { beforeEach, expect, test } from "bun:test";

import Backfill from "../../src/db/models/Backfill.ts";
import PostVersionIndex from "../../src/db/models/PostVersionIndex.ts";
import { CRAWLS, importExport } from "../../src/ingester/backfill.ts";
import { readExport } from "../../src/ingester/exports.ts";
import { reset } from "../helpers.ts";

beforeEach(reset);

const source = CRAWLS.find(crawl => crawl.name === "post_versions")!;
// the same columns as e621's, cut down
const CSV = `id,post_id,version,tags,updater_id,updated_at,reason
21,13,1,"fox, wolf",5,2008-10-30 00:27:40.814472,
22,13,2,fox,,2008-10-31 00:00:00,"a ""reason""
over lines"
25,14,1,wolf,7,2008-11-01 12:00:00,
`;
const gzipped = (): ReadableStream<Uint8Array> => new Blob([Bun.gzipSync(Buffer.from(CSV))]).stream();

test("an export's rows are stored, with the crawl left for what's newer", async () => {
    await new Backfill({ source: "post_versions", kind: "export", status: "running" }).save();
    expect(await importExport(source, 40, readExport(gzipped()))).toEqual({ lanes: [{ cursor: 41, lower: 26 }], stored: 3 });
    const versions = await PostVersionIndex.where({ post_id: 13 }, { order: { version: "ASC" } });
    expect(versions.map(v => ({ id: v.id, updater_id: v.updater_id, updated_at: v.updated_at.toISOString() }))).toEqual([
        { id: 21, updater_id: 5, updated_at: "2008-10-30T00:27:40.814Z" },
        { id: 22, updater_id: null, updated_at: "2008-10-31T00:00:00.000Z" },
    ]);
    expect((await Backfill.find("post_versions"))?.stored).toBe(3);
});

test("an export newer than the ceiling leaves nothing to crawl", async () => {
    await new Backfill({ source: "post_versions", kind: "export", status: "running" }).save();
    expect((await importExport(source, 25, readExport(gzipped())))?.lanes).toEqual([]);
});

test("a reset partway stops the import", async () => {
    expect(await importExport(source, 40, readExport(gzipped()))).toBeNull();
});
