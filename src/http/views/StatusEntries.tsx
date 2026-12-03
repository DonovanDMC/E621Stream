import Main from "./layouts/Main.tsx";
import FormButton from "./partials/FormButton.tsx";
import Live from "./partials/Live.tsx";
import Pager from "./partials/Pager.tsx";
import StatusLog from "./partials/StatusLog.tsx";

import type { StatusEntryView } from "../../db/models/StatusEntry.ts";

export interface StatusEntriesProps {
    entries: Array<StatusEntryView>;
    incomplete: boolean;
    open: number;
    page: number;
    pages: number;
    /** In this view, all of them or the open ones */
    total: number;
}

const url = (incomplete: boolean, page: number): string => {
    const params = new URLSearchParams({ ...incomplete ? { incomplete: "1" } : {}, ...page === 1 ? {} : { page: String(page) } });
    return `/admin/status${params.size === 0 ? "" : `?${params.toString()}`}`;
};

export default function StatusEntries({ entries, incomplete, open, page, pages, total }: StatusEntriesProps): JSX.Element {
    // completing one comes back to the same page
    const here = url(incomplete, page);
    return (
        <Main title="Status Log" scripts={["live"]}>
            <Live id="status-log" seconds={15}>
                <h1 class="h3">Status Log ({total})</h1>
                <p class="text-body-secondary">
                    Feeds failing or falling behind, recoveries, and anything else the ingester logs. Complete one once it's been dealt with,
                    a recovery completes the feed problems it covers on its own. Info is completed when it's logged.
                </p>
                <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
                    {incomplete ? <a href={url(false, 1)} class="btn btn-sm btn-outline-secondary">Show Everything</a> : <a href={url(true, 1)} class="btn btn-sm btn-outline-secondary">Only Open ({open})</a>}
                    {open !== 0 && <FormButton action="/admin/status/complete-all" buttonClass="btn-outline-success" confirmText="Complete every open entry that's over? Ongoing ones are left." fields={{ return_to: here }} text="Complete All" />}
                </div>
                <StatusLog admin entries={entries} returnTo={here} />
                <Pager href={n => url(incomplete, n)} label="Status log pages" page={page} pages={pages} />
            </Live>
        </Main>
    );
}
