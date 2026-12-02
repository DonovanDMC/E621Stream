import { afterAll, beforeAll, expect, test } from "bun:test";

import { CloseCodes } from "../../src/gateway/protocol.ts";
import { closeSockets, reset, startService, TestSocket, tokenUser } from "../helpers.ts";

// its own gateway, since this one gets stopped
const PORT = 4202, URL = `ws://127.0.0.1:${PORT}/ws?v=2`;

let gateway: Bun.Subprocess;
beforeAll(async () => {
    await reset();
    gateway = await startService("src/gateway/index.ts", `http://127.0.0.1:${PORT}`, { GATEWAY_PORT: String(PORT) });
});

afterAll(() => {
    closeSockets();
    gateway.kill("SIGKILL");
});

test("stopping closes every session as a restart, so clients reconnect", async () => {
    const { token } = await tokenUser();
    const identified = new TestSocket(URL), waiting = new TestSocket(URL);
    await identified.identify({ auth: { token }, subscriptions: ["*"] });
    await waiting.next("hello");
    gateway.kill("SIGTERM");
    for (const socket of [identified, waiting]) {
        expect(await socket.next("error")).toMatchObject({ d: { code: CloseCodes.Restarting } });
        expect((await socket.closedWith()).code).toBe(CloseCodes.Restarting);
    }
    expect(await gateway.exited).toBe(0);
});
