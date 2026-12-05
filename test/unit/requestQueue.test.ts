import { expect, test } from "bun:test";

import RequestQueue from "../../src/util/RequestQueue.ts";

// which of these start in what order, with everything queued before the first gets a turn
async function order(share: number, foreground: number, background: number): Promise<Array<string>> {
    const queue = new RequestQueue(2, false, share);
    const started: Array<string> = [];
    const run = (name: string) => async (): Promise<void> => {
        started.push(name);
    };
    // holds the queue until everything's waiting
    const hold = queue.schedule(async () => Bun.sleep(20));
    const all = [
        ...Array.from({ length: foreground }, (_, i) => queue.schedule(run(`f${i}`))),
        ...Array.from({ length: background }, (_, i) => queue.background.schedule(run(`b${i}`))),
    ];
    await Promise.all([hold, ...all]);
    return started;
}

test("background gets every nth start while foreground is waiting", async () => {
    // the hold counts as the first foreground start
    expect(await order(4, 8, 2)).toEqual(["f0", "f1", "b0", "f2", "f3", "f4", "b1", "f5", "f6", "f7"]);
});

test("without a share, background waits for foreground to run out", async () => {
    expect(await order(0, 4, 2)).toEqual(["f0", "f1", "f2", "f3", "b0", "b1"]);
});

test("background runs whenever foreground is empty", async () => {
    expect(await order(4, 0, 3)).toEqual(["b0", "b1", "b2"]);
});

test("priority goes ahead of the rest of the foreground, but not the background's share", async () => {
    const queue = new RequestQueue(2, false, 2);
    const started: Array<string> = [];
    const run = (name: string) => async (): Promise<void> => {
        started.push(name);
    };
    const hold = queue.schedule(async () => Bun.sleep(20));
    await Promise.all([
        hold,
        queue.schedule(run("f0")),
        queue.schedule(run("f1")),
        queue.background.schedule(run("b0")),
        queue.priority.schedule(run("p0")),
        queue.priority.schedule(run("p1")),
    ]);
    expect(started).toEqual(["b0", "p0", "p1", "f0", "f1"]);
});

test("requests in withPriority use the priority lane, and count as the same queue for nesting", async () => {
    const { ingestQueue, request, withPriority } = await import("../../src/util/e621.ts");
    const nested = withPriority(async () => request("outer", async () => request("inner", async () => 1, ingestQueue), undefined, 1));
    expect(nested).rejects.toThrow("requested from inside another request on the same queue");
});

test("a request inside another on the same queue throws instead of deadlocking", async () => {
    const { authQueue, request } = await import("../../src/util/e621.ts");
    const nested = request("outer", async () => request("inner", async () => 1, authQueue), authQueue, 1);
    expect(nested).rejects.toThrow("requested from inside another request on the same queue");
    // other queues are fine
    const { privateQueue } = await import("../../src/util/e621.ts");
    expect(await request("outer", async () => request("inner", async () => 2, privateQueue), authQueue)).toBe(2);
});

test("a response that breaks off while downloading is retried, other errors under 500 aren't", async () => {
    const { UnexpectedResponseError } = await import("e621");
    const { privateQueue, request } = await import("../../src/util/e621.ts");
    const failure = (status: number): Error => new UnexpectedResponseError(new Request("https://e621.net/posts.json"), new Response(null, { status }), "ECONNRESET: The socket connection was closed unexpectedly");
    let calls = 0;
    expect(await request("reset", async () => {
        if (++calls === 1) throw failure(200);
        return "ok";
    }, privateQueue)).toBe("ok");
    expect(calls).toBe(2);

    calls = 0;
    const missing = request("missing", async () => {
        calls++;
        throw failure(404);
    }, privateQueue);
    // bun's rejects fails this one before the promise has even settled
    expect(String(await missing.catch((err: unknown) => err))).toContain("Unexpected 404");
    expect(calls).toBe(1);
}, 10_000);
