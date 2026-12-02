import { afterAll, beforeAll, expect, test } from "bun:test";

import { authorized } from "../../src/egress/auth.ts";
import { startService, stopService } from "../helpers.ts";

const basic = (credentials: string): string => `Basic ${btoa(credentials)}`;

test("only the secret as the password is let through", () => {
    expect(authorized(undefined, null)).toBe(true);
    expect(authorized(undefined, "s3cret")).toBe(false);
    expect(authorized(basic("anyone:s3cret"), "s3cret")).toBe(true);
    expect(authorized(basic("anyone:wrong!"), "s3cret")).toBe(false);
    expect(authorized(basic("s3cret"), "s3cret")).toBe(false);
    expect(authorized(basic("a:b:s3cret"), "s3cret")).toBe(false);
    expect(authorized(`Bearer ${btoa("x:s3cret")}`, "s3cret")).toBe(false);
});

const PORT = 4210;
let egress: Bun.Subprocess | undefined;
beforeAll(async () => {
    egress = await startService("src/egress/index.ts", `http://127.0.0.1:${PORT}`, { EGRESS_PORT: String(PORT), EGRESS_SECRET: "s3cret" });
}, 20_000);
afterAll(async () => stopService(egress));

// a host it won't tunnel to, so nothing leaves the machine. 403 means it got past the secret. a refused tunnel is thrown with its status
async function connect(credentials?: string): Promise<number> {
    const proxy = credentials ? `http://${credentials}@127.0.0.1:${PORT}` : `http://127.0.0.1:${PORT}`;
    return fetch("https://example.com/", { proxy }).then(res => res.status, (err: unknown) => (err as { status?: number }).status ?? 0);
}

test("tunnels need the secret", async () => {
    expect(await connect()).toBe(407);
    expect(await connect("e621stream:wrong")).toBe(407);
    expect(await connect("e621stream:s3cret")).toBe(403);
});
