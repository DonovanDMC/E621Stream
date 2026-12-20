import { STATUS_LEVELS, type StatusEntryView } from "../../db/models/StatusEntry.ts";

import Main from "./layouts/Main.tsx";
import FormButton from "./partials/FormButton.tsx";
import Live from "./partials/Live.tsx";
import Pager from "./partials/Pager.tsx";
import StatusLog from "./partials/StatusLog.tsx";

export interface StatusEntriesProps {
    entries: Array<StatusEntryView>;
    /** Only the hidden ones, which are left out otherwise */
    hidden: boolean;
    incomplete: boolean;
    open: number;
    page: number;
    pages: number;
    /** In this view */
    total: number;
}

interface View { hidden: boolean; incomplete: boolean; page: number }
const url = ({ hidden, incomplete, page }: View): string => {
    const params = new URLSearchParams({ ...hidden ? { hidden: "1" } : {}, ...incomplete ? { incomplete: "1" } : {}, ...page === 1 ? {} : { page: String(page) } });
    return `/admin/status${params.size === 0 ? "" : `?${params.toString()}`}`;
};

export default function StatusEntries({ entries, hidden, incomplete, open, page, pages, total }: StatusEntriesProps): JSX.Element {
    // completing one comes back to the same page
    const here = url({ hidden, incomplete, page });
    return (
        <Main title="Status Log" scripts={["live"]} styles={["pages/status"]}>
            <Live id="status-log" seconds={15}>
                <h1 class="h3">{hidden ? "Hidden Status Log Entries" : "Status Log"} ({total})</h1>
                <p class="text-body-secondary">
                    Feeds failing or falling behind, recoveries, and anything else the ingester logs. Complete one once it's been dealt with,
                    a recovery completes the feed problems it covers on its own. Info is completed when it's logged.
                    Nothing is deleted, hidden entries are kept here and can be unhidden. Ones added or merged by hand say so, on the public page too.
                </p>
                <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
                    {hidden
                        ? <a href={url({ hidden: false, incomplete: false, page: 1 })} class="btn btn-sm btn-outline-secondary">Back to the Log</a>
                        : (
                                <>
                                    {incomplete ? <a href={url({ hidden, incomplete: false, page: 1 })} class="btn btn-sm btn-outline-secondary">Show Everything</a> : <a href={url({ hidden, incomplete: true, page: 1 })} class="btn btn-sm btn-outline-secondary">Only Open ({open})</a>}
                                    <a href={url({ hidden: true, incomplete: false, page: 1 })} class="btn btn-sm btn-outline-secondary">Hidden</a>
                                    {open !== 0 && <FormButton action="/admin/status/complete-all" buttonClass="btn-outline-success" confirmText="Complete every open entry that's over? Ongoing ones are left." fields={{ return_to: here }} text="Complete All" />}
                                </>
                            )}
                </div>
                {!hidden && <AddForm returnTo={here} />}
                <div data-controller="select">
                    {/* the boxes are in the table, and point at this with form= */}
                    <form method="post" id="status-selected" action={hidden ? "/admin/status/unhide" : "/admin/status/merge"} class="d-flex flex-wrap align-items-center gap-2 mb-2">
                        <input type="hidden" name="return_to" value={here} />
                        {hidden
                            ? <button type="submit" class="btn btn-sm btn-outline-primary">Unhide Selected</button>
                            : (
                                    <>
                                        <input type="text" class="form-control form-control-sm w-auto" name="message" placeholder="merged message (optional)" aria-label="Message for the merged entry" />
                                        <button type="submit" class="btn btn-sm btn-outline-primary" onclick="return confirm('Merge the selected entries into a new one? They\'re hidden, not deleted.')">Merge Selected</button>
                                        <button type="submit" class="btn btn-sm btn-outline-danger" formaction="/admin/status/hide" onclick="return confirm('Hide the selected entries? They can be unhidden. Ongoing ones are left.')">Hide Selected</button>
                                    </>
                                )}
                        <span class="small text-body-secondary">shift click to pick a range</span>
                    </form>
                    <StatusLog admin entries={entries} returnTo={here} selectForm="status-selected" />
                </div>
                <Pager href={n => url({ hidden, incomplete, page: n })} label="Status log pages" page={page} pages={pages} />
            </Live>
        </Main>
    );
}

// for something that happened that the ingester didn't log itself
function AddForm({ returnTo }: { returnTo: string }): JSX.Element {
    return (
        <details class="mb-3">
            <summary>Add an entry</summary>
            <form method="post" action="/admin/status/create" class="d-flex flex-wrap align-items-center gap-2 mt-2">
                <input type="hidden" name="return_to" value={returnTo} />
                <input type="text" class="form-control form-control-sm w-auto" name="kind" placeholder="kind, like ingester" aria-label="Kind" required />
                <input type="text" class="form-control form-control-sm w-auto" name="source" placeholder="source (optional)" aria-label="Source" />
                <select class="form-select form-select-sm w-auto" name="level" aria-label="Level">
                    {STATUS_LEVELS.map(level => <option value={level} selected={level === "error"}>{level}</option>)}
                </select>
                <input type="text" class="form-control form-control-sm w-auto flex-grow-1" name="message" placeholder="message" aria-label="Message" required />
                <input type="text" class="form-control form-control-sm w-auto" name="started_at" placeholder="started: iso time, or 6h ago (default now)" aria-label="Started" />
                <input type="text" class="form-control form-control-sm w-auto" name="ended_at" placeholder="ended (default when it started)" aria-label="Ended" />
                <div class="form-check mb-0">
                    <input type="checkbox" class="form-check-input" name="ongoing" value="1" id="status-ongoing" />
                    <label class="form-check-label" for="status-ongoing">ongoing</label>
                </div>
                <button type="submit" class="btn btn-sm btn-primary">Add</button>
            </form>
        </details>
    );
}
