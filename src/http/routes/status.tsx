import Router from "@yiffy/bun-router";

import DB from "../../db/DB.ts";
import { latestRun, listRuns } from "../../db/models/E621StatusRun.ts";
import { getStatus } from "../Status.ts";
import Status from "../views/Status.tsx";
import { render } from "../Views.ts";

// ?log_page=, the status log's page
const logPage = (url: string): number => Number(new URL(url).searchParams.get("log_page")) || 1;

Router.new("/status", "GET")
    .handle(async req => render(<Status data={await getStatus(logPage(req.url))} />));

Router.new("/status.json", "GET")
    .handle(async req => Response.json(await getStatus(logPage(req.url))));

const MAX_RUNS = 1000;
const MAX_HOURS = 24 * 90;
const NO_STORE = { headers: { "Cache-Control": "no-store" } };

function number(params: URLSearchParams, name: string): number | null {
    const value = params.get(name);
    return value !== null && /^\d{1,15}$/.test(value) ? Number(value) : null;
}

// ?from= is a run's id, to get what's changed since. used by status.e621.church
Router.new("/status/e621.json", "GET")
    .handle(async (req) => {
        const from = number(new URL(req.url).searchParams, "from");
        const [latest, runs] = await Promise.all([latestRun(), listRuns(from, from === null ? 100 : MAX_RUNS)]);
        return Response.json({
            last_checked_at: latest?.last_seen_at ?? null,
            runs: runs.map(({ checks, endpoint, id, last_seen_at, maintenance, started_at, status }) => ({ id: Number(id), status, maintenance, endpoint, checks, started_at, last_seen_at })),
        }, NO_STORE);
    });

Router.new("/status/e621/times.json", "GET")
    .handle(async (req) => {
        const params = new URL(req.url).searchParams;
        const hours = Math.min(number(params, "hours") ?? 24 * 7, MAX_HOURS), endpoint = params.get("endpoint");
        const since = new Date(Date.now() - hours * 60 * 60 * 1000);
        const rows = await DB<Array<Record<string, unknown>>>`SELECT hour, requests, failed, p50, p90, p99, max FROM e621_request_hours WHERE endpoint IS NOT DISTINCT FROM ${endpoint}::TEXT AND hour >= ${since} ORDER BY hour`;
        return Response.json({ endpoint, hours: rows }, NO_STORE);
    });
