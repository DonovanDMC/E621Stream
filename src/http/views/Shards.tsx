import Config from "../../config/Config.ts";

import Main from "./layouts/Main.tsx";
import { bytes } from "./partials/format.ts";
import FormButton from "./partials/FormButton.tsx";
import Live from "./partials/Live.tsx";
import Time from "./partials/Time.tsx";

import type { Shard } from "../../ingester/archive.ts";

const HOUR_MS = 60 * 60 * 1000;
const num = (n: number): string => n.toLocaleString("en-US");

export function ExpireButton({ expired, returnTo }: { expired: number; returnTo: string }): JSX.Element {
    return <FormButton action="/admin/shards/expire" buttonClass="btn-outline-danger" confirmText={`Drop ${expired} expired hour(s) of events now? This can't be undone.`} disabled={expired === 0} fields={{ return_to: returnTo }} text={`Expire Now (${expired})`} />;
}

export default function Shards({ next, shards }: { next: Date; shards: Array<Shard> }): JSX.Element {
    const expired = shards.filter(shard => shard.expired);
    return (
        <Main title="Shards" scripts={["live"]} styles={["pages/shards"]}>
            <Live id="shards" seconds={60}>
                <h1 class="h3">Shards ({shards.length})</h1>
                <p class="text-body-secondary">
                    Each hour of events is its own table, kept for replays.
                    {Config.replayPeriod === 0 ? " Nothing is expired, the replay period is 0." : <> Hours older than {Config.replayPeriod} hours are dropped once a day, the next run is at <Time date={next} />. The red ones would be dropped if it ran now.</>}
                </p>
                <p>
                    {num(shards.reduce((total, shard) => total + shard.rows, 0))} events, {bytes(shards.reduce((total, shard) => total + shard.bytes, 0))}.
                    {expired.length !== 0 && <> {num(expired.reduce((total, shard) => total + shard.rows, 0))} events, {bytes(expired.reduce((total, shard) => total + shard.bytes, 0))} expired.</>}
                </p>
                <div class="mb-3"><ExpireButton expired={expired.length} returnTo="/admin/shards" /></div>
                {shards.length === 0 ? <p>There aren't any yet.</p> : (
                    <div class="table-responsive">
                        <table class="table table-sm table-bordered data-table">
                            <thead>
                                <tr>
                                    <th scope="col">Shard</th>
                                    <th scope="col">From</th>
                                    <th scope="col">To</th>
                                    <th scope="col">Events</th>
                                    <th scope="col">Size</th>
                                </tr>
                            </thead>
                            <tbody>
                                {shards.map(shard => (
                                    <tr class={shard.expired ? "shard-expired" : undefined}>
                                        <td><code safe>{shard.name}</code></td>
                                        <td class="text-nowrap"><Time date={new Date(shard.hour)} /></td>
                                        <td class="text-nowrap"><Time date={new Date(shard.hour + HOUR_MS)} /></td>
                                        <td>{num(shard.rows)}</td>
                                        <td>{bytes(shard.bytes)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </Live>
        </Main>
    );
}
