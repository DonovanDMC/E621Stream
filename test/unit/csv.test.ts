import { expect, test } from "bun:test";

import { csvRecords, csvRows } from "../../src/util/csv.ts";

async function rows(...chunks: Array<string>): Promise<Array<Array<string>>> {
    const out: Array<Array<string>> = [];

    for await (const row of csvRows((async function* (): AsyncGenerator<string> { yield* chunks; })())) out.push(row);
    return out;
}

test("quoted fields keep their commas, newlines and doubled quotes", async () => {
    expect(await rows("a,\"b,c\",\"say \"\"hi\"\"\",\"two\nlines\",\n1,,3,4\n")).toEqual([["a", "b,c", "say \"hi\"", "two\nlines", ""], ["1", "", "3", "4"]]);
});

test("rows split across chunks, even between doubled quotes", async () => {
    expect(await rows("a,\"x\"", "\"y\",b\r", "\nc,d")).toEqual([["a", "x\"y", "b"], ["c", "d"]]);
    expect(await rows("\"ab\"", ",c\n")).toEqual([["ab", "c"]]);
});

test("records are keyed by the header", async () => {
    const out: Array<Record<string, string>> = [];

    for await (const record of csvRecords((async function* (): AsyncGenerator<string> { yield "id,name\n1,fox\n2,\n"; })())) out.push(record);
    expect(out).toEqual([{ id: "1", name: "fox" }, { id: "2", name: "" }]);
});
