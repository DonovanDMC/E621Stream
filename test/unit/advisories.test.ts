import { describe, expect, test } from "bun:test";

import { advisoriesFor, libraryBefore, olderThan, type Advisory } from "../../src/gateway/advisories.ts";

describe("olderThan", () => {
    test("compares each part as a number", () => {
        expect(olderThan("1.2.0", "1.10.0")).toBe(true);
        expect(olderThan("1.10.0", "1.2.0")).toBe(false);
        expect(olderThan("1.2", "1.2.0")).toBe(false);
        expect(olderThan("1.2", "1.2.1")).toBe(true);
    });

    test("something it can't read isn't older", () => {
        expect(olderThan("dev", "1.0.0")).toBe(false);
    });
});

test("advisories are matched by subscriptions and library", () => {
    const advisories: Array<Advisory> = [
        { id: "flags", level: "info", audience: "", message: "", applies: ({ types }) => types.includes("post_flag.create") },
        { id: "old", level: "deprecated", audience: "", message: "", applies: libraryBefore("npm:e621stream", "0.2.0") },
    ];
    const ids = (target: Parameters<typeof advisoriesFor>[0]): Array<string> => advisoriesFor(target, advisories).map(advisory => advisory.id);
    expect(ids({ library: null, types: ["post.create"] })).toEqual([]);
    expect(ids({ library: null, types: ["post_flag.create"] })).toEqual(["flags"]);
    expect(ids({ library: { name: "npm:e621stream", version: "0.1.0" }, types: [] })).toEqual(["old"]);
    expect(ids({ library: { name: "npm:e621stream", version: "0.2.0" }, types: [] })).toEqual([]);
    expect(ids({ library: { name: "rubygems:e621stream", version: "0.1.0" }, types: [] })).toEqual([]);
});
