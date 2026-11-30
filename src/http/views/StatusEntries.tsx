import Main from "./layouts/Main.tsx";
import FormButton from "./partials/FormButton.tsx";
import StatusLog from "./partials/StatusLog.tsx";

import type { StatusEntryView } from "../../db/models/StatusEntry.ts";

export default function StatusEntries({ entries, incomplete, open }: { entries: Array<StatusEntryView>; incomplete: boolean; open: number }): JSX.Element {
    const here = incomplete ? "/admin/status?incomplete=1" : "/admin/status";
    return (
        <Main title="Status Log">
            <h1 class="h3">Status Log</h1>
            <p class="text-body-secondary">
                Feeds failing or falling behind, recoveries, and anything else the ingester logs. Complete one once it's been dealt with,
                a recovery completes the feed problems it covers on its own. Info is completed when it's logged.
            </p>
            <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
                {incomplete ? <a href="/admin/status" class="btn btn-sm btn-outline-secondary">Show Everything</a> : <a href="/admin/status?incomplete=1" class="btn btn-sm btn-outline-secondary">Only Open ({open})</a>}
                {open !== 0 && <FormButton action="/admin/status/complete-all" buttonClass="btn-outline-success" confirmText={`Complete every open entry that's over? Ongoing ones are left.`} fields={{ return_to: here }} text="Complete All" />}
            </div>
            <StatusLog admin entries={entries} returnTo={here} />
        </Main>
    );
}
