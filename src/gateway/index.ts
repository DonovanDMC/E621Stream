import Debug from "@yiffy/debug";

import Config from "../config/Config.ts";
import GatewayConfig from "../config/GatewayConfig.ts";
import { startLogging } from "../util/FileLog.ts";
import I18n from "../util/I18n.ts";
import { reportError, startSentry } from "../util/Sentry.ts";
import { checkServices, clientIP } from "../util/util.ts";

import { parseAuthHeader } from "./auth.ts";
import { COMPRESSION_TYPES, type CompressionType } from "./compression.ts";
import { startHub } from "./hub.ts";
import { startManagement } from "./management.ts";
import { connectionsChanged, startPresence } from "./presence.ts";
import { startPrivate } from "./private.ts";
import { CloseCodes, PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from "./protocol.ts";
import Session, { connectionsByIP, sessions, type SocketData } from "./Session.ts";

startSentry("gateway");
await startLogging("gateway");
await checkServices();

const server = Bun.serve({
    hostname: Config.host,
    port: GatewayConfig.port,
    websocket: {
        data: {} as SocketData,
        perMessageDeflate: true,
        maxPayloadLength: 64 * 1024,
        idleTimeout: GatewayConfig.idleTimeout,
        sendPings: true,
        backpressureLimit: GatewayConfig.maxBufferedBytes * 2,
        async open(ws) {
            ws.data.session = new Session(ws);
            connectionsChanged();
            // closed as a websocket rather than refused, so clients get the close code and know not to retry
            const { version } = ws.data;
            if (version === null || !SUPPORTED_PROTOCOL_VERSIONS.includes(version)) {
                const reason = version === null
                    ? I18n.t("gateway.versionRequired", { version: PROTOCOL_VERSION })
                    : I18n.t("gateway.unsupportedVersion", { version, versions: SUPPORTED_PROTOCOL_VERSIONS.join(", ") });
                await ws.data.session.close(CloseCodes.UnsupportedVersion, reason);
                return;
            }
            await ws.data.session.hello();
        },
        async message(ws, message) {
            if (ws.data.session) {
                try {
                    await ws.data.session.handleMessage(message);
                } catch (err) {
                    Debug("gateway:session", `message handling failed: ${String(err)}`);
                    reportError(err, "gateway message");
                    await ws.data.session.close(CloseCodes.UnknownError, I18n.t("gateway.internalError"));
                }
            }
        },
        close(ws) {
            ws.data.session?.cleanup();
        },
    },
    fetch(req: Bun.BunRequest, srv: Bun.Server<SocketData>) {
        const url = new URL(req.url);
        if (url.pathname === "/health") return new Response("OK");
        if (url.pathname === "/ws") {
            const ip = clientIP(req, srv);
            if (GatewayConfig.maxConnectionsPerIP > 0 && (connectionsByIP.get(ip) ?? 0) >= GatewayConfig.maxConnectionsPerIP) {
                return Response.json({ error: I18n.t("gateway.tooManyConnections", { max: GatewayConfig.maxConnectionsPerIP }) }, 429);
            }
            const compression = url.searchParams.get("compress") as CompressionType;
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
            if (compression) {
                if (!COMPRESSION_TYPES.includes(compression)) return Response.json({ error: I18n.t("gateway.invalidCompression", { types: COMPRESSION_TYPES.join(", ") }) }, 400);
            }
            // required, so nothing written for an older version is ever assumed to be on the current one
            const v = url.searchParams.get("v");
            const version = v === null || v === "" ? null : Number(v);
            const headerAuth = parseAuthHeader(req.headers.get("authorization"));
            if (srv.upgrade(req, { data: { ip, compression, headerAuth, version } })) return;
            return Response.json({ error: I18n.t("gateway.expectedUpgrade") }, 426);
        }
        // otherwise bun sends an empty 204, which looks like it worked when a request meant for the site ends up here
        return Response.json({ error: I18n.t("gateway.notFound") }, 404);
    },
});

startPresence();
void startHub(sessions);
await startPrivate();
await startManagement(sessions);
setInterval(() => {
    for (const session of [...sessions]) void session.recheckAuth().catch(() => null);
}, GatewayConfig.sessionRecheckInterval);
Debug("gateway", `listening on ${server.url.href}`);

// most of the close is waiting on compressed sessions, they close 50ms after the error is sent
const SHUTDOWN_MS = 2000;
let stopping = false;
// told they're being closed for a restart, so they come straight back with their cursor instead of the connection just dropping
async function shutdown(signal: string): Promise<void> {
    if (stopping) return;
    stopping = true;
    Debug("gateway", `${signal}: closing ${sessions.length} session(s)`);
    void server.stop();
    await Promise.race([
        Promise.all([...sessions].map(async session => session.close(CloseCodes.Restarting, I18n.t("gateway.restarting")))),
        Bun.sleep(SHUTDOWN_MS),
    ]);
    await Bun.sleep(100);
    process.exit(0);
}
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => { void shutdown(signal); });
