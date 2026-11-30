import { expect, test } from "bun:test";

import Clients from "../../src/http/views/Clients.tsx";

import type { ListedClient } from "../../src/gateway/presence.ts";

const client = (fields: Partial<ListedClient>): ListedClient => ({
    auth: null, client: null, connected_at: "2026-11-01T00:00:00.000Z", ip: "127.0.0.1", session_id: "a",
    state: "live", subscriptions: [], user: null, user_id: null, ...fields,
});

test("clients show how they authenticated", async () => {
    const html = await (
        <Clients
            admins={[]}
            clients={[
                client({ auth: { private: true, type: "api_key" }, user: "a", user_id: 1 }),
                client({ auth: { private: true, type: "token" }, user: "b", user_id: 2 }),
                client({ auth: { private: false, type: "token" }, user: "c", user_id: 3 }),
                client({}),
            ]}
        />
    );
    expect(html).toContain(">api key<");
    expect(html).toContain(">token, private enabled<");
    expect(html).toContain(">token, private disabled<");
});
