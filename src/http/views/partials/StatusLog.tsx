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

/** With admin, entries can be completed and reopened from it. With selectForm, each can be picked for that form */
export default function StatusLog({ admin = false, entries, returnTo, selectForm }: { admin?: boolean; entries: Array<StatusEntryView>; returnTo?: string; selectForm?: string }): JSX.Element {
    if (entries.length === 0) return <p class="text-body-secondary">Nothing yet.</p>;
    return (
        <div class="table-responsive">
            <table class="table table-sm table-bordered data-table">
                <thead>
                    <tr>
                        {selectForm !== undefined && <th scope="col"><span class="visually-hidden">Selected</span></th>}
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
                                {selectForm !== undefined && (
                                    <td>
                                        <input type="checkbox" class="form-check-input" name="id" value={String(entry.id)} form={selectForm} aria-label={`Select entry ${entry.id}`} data-select-target="box" data-action="click->select#pick" />
                                    </td>
                                )}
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
                                    {errorsOf(entry).map((error, index) => <ErrorText error={error} id={`status-${entry.id}-error-${index}`} />)}
                                    <Notices admin={admin} entry={entry} />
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

// the id keeps the right one open when a refresh adds rows above it
function ErrorText({ error, id }: { error: string; id: string }): JSX.Element {
    const [first = "", ...rest] = error.trim().split(/\r?\n/);
    if (rest.length === 0) return <div class="small text-body-secondary" safe>{first}</div>;
    return (
        <details id={id} class="small text-body-secondary">
            <summary safe>{first}</summary>
            <div class="status-error" safe>{rest.join("\n")}</div>
        </details>
    );
}

// so something an admin did is never mistaken for what was logged. names are only shown to admins
function Notices({ admin, entry }: { admin: boolean; entry: StatusEntryView }): JSX.Element {
    const who = (name: string | null | undefined): JSX.Element => admin && name ? <span safe>{name}</span> : <>an admin</>;
    return (
        <>
            {entry.added && <div class="small text-info">added by hand by {who(entry.added_by)}</div>}
            {entry.merged_from !== null && <div class="small text-info">merged from {entry.merged_from} entries by {who(entry.merged_by)}</div>}
            {admin && entry.hidden_at && (
                <div class="small text-body-secondary">
                    hidden{entry.merged_into ? <> (merged into #{entry.merged_into})</> : ""} by <span safe>{entry.hidden_by ?? "?"}</span>, <Time date={new Date(entry.hidden_at)} />
                </div>
            )}
        </>
    );
}

function State({ admin, entry, returnTo }: { admin: boolean; entry: StatusEntryView; returnTo?: string }): JSX.Element {
    const fields = { id: entry.id, ...returnTo === undefined ? {} : { return_to: returnTo } };
    if (entry.completed_at !== null) {
        return (
            <>
                <span class="text-success">completed</span>
                {/* info is completed when it's logged, so there's nobody to show */}
                {/* the date sets the column's width, names can be up to 32 characters so they wrap instead */}
                {admin && entry.completed_by && (
                    <div class="small text-body-secondary">
                        <div class="text-break">by <span safe>{entry.completed_by}</span></div>
                        <div class="text-nowrap"><Time date={new Date(entry.completed_at)} /></div>
                    </div>
                )}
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
