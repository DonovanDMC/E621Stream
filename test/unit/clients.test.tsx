import { expect, test } from "bun:test";

import GatewayToken from "../../src/db/models/GatewayToken.ts";
import Clients from "../../src/http/views/Clients.tsx";
import UserHome from "../../src/http/views/UserHome.tsx";

import type { ListedClient } from "../../src/gateway/presence.ts";

const client = (fields: Partial<ListedClient>): ListedClient => ({
    advisories: [], auth: null, client: null, connected_at: "2026-11-01T00:00:00.000Z", ip: "203.0.113.7", library: null, session_id: "a",
    state: "live", subscriptions: [], user: null, user_id: null, ...fields,
});

test("clients show how they authenticated", async () => {
    const html = await (
        <Clients
            admins={[]}
            clients={[
                client({ auth: { private: true, type: "api_key" }, user: "a", user_id: 1 }),
                client({ auth: { private: true, token_id: 1, type: "token" }, user: "b", user_id: 2 }),
                client({ auth: { private: false, token_id: 2, type: "token" }, user: "c", user_id: 3 }),
                client({}),
            ]}
        />
    );
    expect(html).toContain(">api key<");
    expect(html).toContain(">token, private enabled<");
    expect(html).toContain(">token, private disabled<");
});

test("the user page shows which token each connection uses", async () => {
    const tokens = [new GatewayToken({ id: 1, name: "<b>bot</b>", created_at: new Date(), last_used_at: null, private_events: true })];
    const html = await (
        <UserHome
            link={null}
            tokens={tokens}
            clients={[
                client({ auth: { private: true, type: "api_key" }, session_id: "a", user_id: 1 }),
                client({ auth: { private: true, token_id: 1, type: "token" }, session_id: "b", user_id: 1 }),
                client({ auth: { private: false, token_id: 9, type: "token" }, session_id: "c", user_id: 1 }),
            ]}
        />
    );
    expect(html).toContain("Connections (3)");
    expect(html).toContain(">api key<");
    expect(html).toContain("&lt;b&gt;bot&lt;/b&gt;");
    expect(html).toContain("deleted token");
    expect(html).not.toContain("203.0.113.7");
});

test("advisories show on the user page and the clients page", async () => {
    const clients = [client({ advisories: ["post-deletions"], library: { name: "npm:e621stream", version: "0.1.0" }, user_id: 1 }), client({ session_id: "b", user_id: 1 })];
    const home = await <UserHome link={null} tokens={[]} clients={clients} />;
    expect(home).toContain("e621 moved deletions out of post flags");
    expect(home).toContain("For 1 of your connections");
    const admin = await <Clients admins={[]} clients={clients} />;
    expect(admin).toContain("npm:e621stream 0.1.0");
    expect(admin).toContain("1 connection(s)");
});
