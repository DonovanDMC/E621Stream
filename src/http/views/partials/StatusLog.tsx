import FormButton from "./FormButton.tsx";
import Time from "./Time.tsx";

import type { StatusEntryView, StatusLevel } from "../../../db/models/StatusEntry.ts";

const LEVEL_CLASSES = { info: "text-body-secondary", warning: "text-warning", error: "text-danger" } satisfies Record<StatusLevel, string>;

// kinds without one are shown as they are
const KIND_NAMES: Record<string, string> = {
    archive: "Event archive",
    backfill: "Backfill",
    feed_outage: "Feed outage",
    feed_skipped: "Feed skipped updates",
    ingester: "Ingester",
    recovery: "Recovery",
};

function length(from: string, to: string | null): string {
    const seconds = Math.max(0, Math.round(((to === null ? Date.now() : Date.parse(to)) - Date.parse(from)) / 1000));
    if (seconds < 60) return `${seconds}s`;
    if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
    if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ${Math.round(seconds % 3600 / 60)}m`;
    return `${Math.floor(seconds / 86_400)}d ${Math.round(seconds % 86_400 / 3600)}h`;
}

const errorsOf = (entry: StatusEntryView): Array<string> => Array.isArray(entry.details.errors) ? entry.details.errors.map(String) : [];
function skippedOf(entry: StatusEntryView): { from: string; to: string } | null {
    const skipped = entry.details.skipped as { from?: unknown; to?: unknown } | undefined;
    return typeof skipped?.from === "string" && typeof skipped.to === "string" ? { from: skipped.from, to: skipped.to } : null;
}

/** With admin, entries can be completed and reopened from it */
export default function StatusLog({ admin = false, entries, returnTo }: { admin?: boolean; entries: Array<StatusEntryView>; returnTo?: string }): JSX.Element {
    if (entries.length === 0) return <p class="text-body-secondary">Nothing yet.</p>;
    return (
        <div class="table-responsive">
            <table class="table table-sm table-bordered data-table">
                <thead>
                    <tr>
                        <th scope="col">Started</th>
                        <th scope="col">What</th>
                        <th scope="col">Length</th>
                        <th scope="col">Details</th>
                        <th scope="col">State</th>
                    </tr>
                </thead>
                <tbody>
                    {entries.map((entry) => {
                        const skipped = skippedOf(entry);
                        const instant = entry.ended_at === entry.started_at;
                        return (
                            <tr>
                                <td class="text-nowrap"><Time date={new Date(entry.started_at)} /></td>
                                <td>
                                    <span class={LEVEL_CLASSES[entry.level]} safe>{KIND_NAMES[entry.kind] ?? entry.kind}</span>
                                    {entry.source !== null && <div><code safe>{entry.source}</code></div>}
                                </td>
                                <td class="text-nowrap">
                                    {entry.ended_at === null ? <span class="text-danger">ongoing, {length(entry.started_at, null)}</span> : instant ? "" : length(entry.started_at, entry.ended_at)}
                                </td>
                                <td class="text-break">
                                    <div safe>{entry.message}</div>
                                    {skipped && <div class="small text-danger">skipped <Time date={new Date(skipped.from)} /> to <Time date={new Date(skipped.to)} /></div>}
                                    {errorsOf(entry).map(error => <div class="small text-body-secondary" safe>{error}</div>)}
                                </td>
                                <td><State admin={admin} entry={entry} returnTo={returnTo} /></td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}

function State({ admin, entry, returnTo }: { admin: boolean; entry: StatusEntryView; returnTo?: string }): JSX.Element {
    const fields = { id: entry.id, ...returnTo === undefined ? {} : { return_to: returnTo } };
    if (entry.completed_at !== null) {
        return (
            <>
                <span class="text-success">completed</span>
                {/* info is completed when it's logged, so there's nobody to show */}
                {admin && entry.completed_by && <div class="small text-body-secondary">by <span safe>{entry.completed_by}</span>, <Time date={new Date(entry.completed_at)} /></div>}
                {admin && entry.level !== "info" && <div class="mt-1"><FormButton action="/admin/status/reopen" buttonClass="btn-outline-secondary" fields={fields} text="Reopen" /></div>}
            </>
        );
    }
    return (
        <>
            <span class="text-warning">open</span>
            {admin && <div class="mt-1"><FormButton action="/admin/status/complete" buttonClass="btn-outline-success" fields={fields} text="Complete" /></div>}
        </>
    );
}
