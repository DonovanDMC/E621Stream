import Main from "./layouts/Main.tsx";
import FormButton from "./partials/FormButton.tsx";
import Live from "./partials/Live.tsx";
import Time from "./partials/Time.tsx";

import type { PostCountCheck, PostCountStatus } from "../../ingester/postCount.ts";
import type { HealthData } from "../Health.ts";

const num = (n: number): string => n.toLocaleString("en-US");
// only this many of each are listed, the rest are counted
const SHOWN_IDS = 200;
const SHOWN_RANGES = 100;

const COUNT_CLASSES = {
    pending: "text-info",
    running: "text-info",
    done: "text-success",
    failed: "text-danger",
    cancelled: "text-body-secondary",
} satisfies Record<PostCountStatus, string>;

function Check({ children, label, ok }: { children: JSX.Element | string; label: string; ok: boolean | null }): JSX.Element {
    return (
        <tr>
            <th scope="row" class="text-nowrap" safe>{label}</th>
            <td class={ok === null ? "text-body-secondary" : ok ? "text-success" : "text-danger"}>{ok === null ? "-" : ok ? "ok" : "problem"}</td>
            <td>{children}</td>
        </tr>
    );
}

function uptime(seconds: number): string {
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
    if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
    return `${Math.floor(seconds / 86_400)}d ${Math.floor(seconds % 86_400 / 3600)}h`;
}

export default function Health({ health }: { health: HealthData }): JSX.Element {
    const { egress, events, feeds, latency, posts, routes, services } = health;
    const failingRoutes = Object.entries(routes).filter(([, state]) => state.failing);
    return (
        <Main title="Health" scripts={["live"]}>
            <Live id="health" seconds={15}>
                <h1 class="h3">Health</h1>
                <div class="table-responsive">
                    <table class="table table-sm align-middle">
                        <tbody>
                            <Check label="Postgres" ok={services.postgres.ok}>{services.postgres.ok ? `${services.postgres.ms}ms` : <span safe>{services.postgres.error}</span>}</Check>
                            <Check label="Redis" ok={services.redis.ok}>{services.redis.ok ? `${services.redis.ms}ms` : <span safe>{services.redis.error}</span>}</Check>
                            <Check label="Ingester" ok={health.ingester.started_at !== null && feeds.stale.length === 0}>
                                <>
                                    {health.ingester.version === null ? "never started" : <>running <code safe>{health.ingester.version}</code> since <Time date={health.ingester.started_at === null ? null : new Date(health.ingester.started_at)} /></>}
                                    {feeds.stale.length !== 0 && <div class="text-danger">not polling: {feeds.stale.map(feed => <><code safe>{feed.name}</code> (last <Time date={feed.since === null ? null : new Date(feed.since)} />) </>)}</div>}
                                </>
                            </Check>
                            <Check label="Feeds" ok={feeds.failing.length === 0}>
                                <>
                                    {num(feeds.total - feeds.failing.length)}/{num(feeds.total)} ok{feeds.paused.length !== 0 && <>, paused: {feeds.paused.map(name => <code safe>{name}</code>)}</>}
                                    {feeds.failing.map(feed => <div class="small text-danger"><code safe>{feed.name}</code>: <span safe>{feed.error}</span></div>)}
                                </>
                            </Check>
                            <Check label="Egress" ok={egress.length === 0 ? null : egress.every(proxy => proxy.ok)}>
                                {egress.length === 0 ? "none, requests go straight to e621" : (
                                    <>
                                        {egress.map(proxy => (
                                            <div>
                                                <code safe>{proxy.name}</code>{" "}
                                                {proxy.ok ? `up ${uptime(proxy.uptime)}, ${num(proxy.tunnels)} tunnel(s) open` : <span class="text-danger" safe>{`unreachable: ${proxy.error}`}</span>}
                                            </div>
                                        ))}
                                    </>
                                )}
                            </Check>
                            <Check label="e621 routes" ok={failingRoutes.length === 0}>
                                {failingRoutes.length === 0 ? `${Object.keys(routes).length} known, none failing` : <>failing: {failingRoutes.map(([name, state]) => <><code safe>{name}</code> since <Time date={new Date(state.since)} /> </>)}</>}
                            </Check>
                            <Check label="e621 latency" ok={latency === null ? null : !latency.elevated}>
                                {latency === null ? "not measured yet" : `${latency.p50}ms median, ${latency.p90}ms p90 over ${num(latency.requests)} requests, ${num(latency.failed)} failed${latency.elevated ? " (elevated)" : ""}`}
                            </Check>
                            <Check label="Recovery" ok={null}>{health.recovery === null ? "none running" : <>running <code safe>{health.recovery.id}</code></>}</Check>
                            <Check label="Status log" ok={health.open_status === 0}>{health.open_status === 0 ? "nothing open" : <a href="/admin/status?incomplete=1">{num(health.open_status)} open</a>}</Check>
                            <Check label="Gateway" ok={null}>{`${num(health.gateway.connections)} connection(s)`}</Check>
                            <Check label="Event history" ok={null}>
                                <>{num(events.stored)} events, from <Time date={events.oldest_at === null ? null : new Date(events.oldest_at)} />, last <Time date={events.last_event_at === null ? null : new Date(events.last_event_at)} /> (<a href="/admin/shards">shards</a>)</>
                            </Check>
                            <Check label="Posts" ok={null}>
                                <>{posts.stored === null ? "not counted yet" : <>{num(posts.stored)} stored{posts.destroyed ? <> and {num(posts.destroyed)} destroyed</> : ""}, counted <Time date={posts.counted_at === null ? null : new Date(posts.counted_at)} /></>}{posts.newest_id !== null && <>, newest <code>{posts.newest_id}</code></>}</>
                            </Check>
                        </tbody>
                    </table>
                </div>

                <h2 class="h4 mt-4">Post Count</h2>
                <p class="text-body-secondary">
                    Counts every post on e621 in ranges of ids and compares them with what's stored. Ranges that don't match are split until the posts in them can be listed, to find which ones.
                    It runs on the ingester's background share of requests, so it can take a while.
                </p>
                <PostCount check={health.post_count} />
            </Live>
        </Main>
    );
}

function PostCount({ check }: { check: PostCountCheck | null }): JSX.Element {
    const running = check?.status === "pending" || check?.status === "running";
    return (
        <>
            <div class="mb-3">
                {running
                    ? <FormButton action="/admin/health/post-count/cancel" buttonClass="btn-outline-danger" text="Cancel" />
                    : <FormButton action="/admin/health/post-count" buttonClass="btn-outline-primary" confirmText="Count every post on e621? It's a few hundred requests." text="Verify Post Count" />}
            </div>
            {check && <PostCountResult check={check} />}
        </>
    );
}

function IDs({ ids, label }: { ids: Array<number>; label: string }): JSX.Element {
    if (ids.length === 0) return <></>;
    return (
        <details class="mb-2">
            <summary>{num(ids.length)} {label}</summary>
            <div class="small text-break">
                {ids.slice(0, SHOWN_IDS).map(id => <><a href={`https://e621.net/posts/${id}`}>{id}</a> </>)}
                {ids.length > SHOWN_IDS && <span class="text-body-secondary">and {num(ids.length - SHOWN_IDS)} more</span>}
            </div>
        </details>
    );
}

function PostCountResult({ check }: { check: PostCountCheck }): JSX.Element {
    const unlisted = check.unlisted?.length ?? 0, known = check.known?.length ?? 0;
    // what e621 counts but won't list can't be stored
    const difference = check.e621 - unlisted - known - check.stored;
    const fraction = check.max_id ? Math.min(1, check.checked_to / check.max_id) : 0;
    return (
        <>
            <p>
                <code safe>{check.id}</code> <span class={COUNT_CLASSES[check.status]}>{check.status}</span>, asked for by <span safe>{check.requested_by}</span> <Time date={new Date(check.requested_at)} />
                {check.finished_at !== null && <>, finished <Time date={new Date(check.finished_at)} /></>}. {num(check.requests)} request(s).
            </p>
            {check.error !== null && <p class="text-danger" safe>{check.error}</p>}
            {check.max_id !== null && (
                <p>
                    {check.status === "running" && <>Counted up to post {num(check.checked_to)} of {num(check.max_id)} ({(fraction * 100).toFixed(1)}%). </>}
                    e621 has <strong>{num(check.e621)}</strong> posts{check.status === "done" ? "" : " so far"}, we have <strong>{num(check.stored)}</strong>
                    {difference === 0 ? <span class="text-success">, they match.</span> : <span class="text-danger">, {num(Math.abs(difference))} {difference > 0 ? "missing" : "extra"}.</span>}
                    {unlisted + known !== 0 && <> {num(unlisted + known)} of e621's aren't in its search, those are expunged posts its counts still have ({num(known)} already known, {num(unlisted)} new).</>}
                </p>
            )}
            <IDs ids={check.missing} label="on e621 but not stored" />
            <IDs ids={check.extra} label="stored but not on e621, marked destroyed" />
            {check.unlisted && check.unlisted.length !== 0 && (
                <details class="mb-2">
                    <summary>{num(check.unlisted.length)} new ones counted by e621 but not in its search, add them to <code>src/ingester/phantomPosts.ts</code></summary>
                    <textarea class="form-control form-control-sm font-monospace mt-1" rows="4" readonly safe>{check.unlisted.join("\n")}</textarea>
                </details>
            )}
            {check.ranges.length !== 0 && (
                <div class="table-responsive">
                    <table class="table table-sm table-bordered data-table">
                        <thead>
                            <tr>
                                <th scope="col">Ids</th>
                                <th scope="col">e621</th>
                                <th scope="col">Stored</th>
                                <th scope="col">Difference</th>
                            </tr>
                        </thead>
                        <tbody>
                            {check.ranges.slice(0, SHOWN_RANGES).map(range => (
                                <tr>
                                    <td class="text-nowrap">{range.to === Number.MAX_SAFE_INTEGER ? `${range.from}+` : `${range.from}..${range.to}`}</td>
                                    <td>{num(range.e621)}</td>
                                    <td>{num(range.stored)}</td>
                                    <td class="text-danger">{range.e621 > range.stored ? "-" : "+"}{num(Math.abs(range.e621 - range.stored))}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {check.ranges.length > SHOWN_RANGES && <p class="text-body-secondary">and {num(check.ranges.length - SHOWN_RANGES)} more</p>}
                </div>
            )}
        </>
    );
}
