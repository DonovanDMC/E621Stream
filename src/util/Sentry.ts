import * as Sentry from "@sentry/bun";
import { UnexpectedResponseError } from "e621";

import Config from "../config/Config.ts";

import { AuthError } from "./errors.ts";

const SENSITIVE_HEADERS = ["authorization", "cookie", "proxy-authorization"];
const UNUSED_INTEGRATIONS = ["ProcessSession", "BunServer", "Express", "Fastify", "Hapi", "Hono", "Koa", "Nitro"];

/** Sends uncaught exceptions to SENTRY_DSN, and anything given to reportError. Before Bun.serve, so it can wrap it */
export function startSentry(service: string): void {
    if (!Config.sentryDSN) return;
    Sentry.init({
        dsn: Config.sentryDSN,
        release: Config.version,
        environment: Bun.env.NODE_ENV ?? "production",
        serverName: service,
        initialScope: { tags: { service } },
        // bugsink only takes errors, so no sessions, and the framework ones are for frameworks we don't use
        integrations: integrations => [
            ...integrations.filter(integration => !UNUSED_INTEGRATIONS.includes(integration.name)),
            Sentry.bunServerIntegration({ sessions: false }),
        ],
        // otherwise every request to e621 gets sentry-trace and baggage headers
        tracePropagationTargets: [],
        beforeSend(event) {
            if (event.request?.headers) event.request.headers = Object.fromEntries(Object.entries(event.request.headers).filter(([name]) => !SENSITIVE_HEADERS.includes(name.toLowerCase())));
            return event;
        },
    });
}

// e621 being down or refusing us is already in the status log, and would be one exception per feed per poll
function isOutsideFailure(err: unknown): boolean {
    if (err instanceof AuthError || err instanceof UnexpectedResponseError) return true;
    if (!(err instanceof Error)) return false;
    if (err.name === "TimeoutError" || err.name === "AbortError") return true;
    const { code } = err as { code?: unknown };
    return typeof code === "string" && /^(E[A-Z]+|Connection\w+|FailedToOpenSocket)$/.test(code);
}

/** For errors that are caught and logged, but are still bugs. what is a short description of what was happening */
export function reportError(err: unknown, what: string, extra?: Record<string, unknown>): void {
    if (isOutsideFailure(err)) return;
    Sentry.captureException(err, { tags: { what }, extra });
}
