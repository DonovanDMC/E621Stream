import DB from "../DB.ts";

export interface E621StatusRun {
    checks: number;
    endpoint: string;
    id: string;
    last_request_id: string;
    last_seen_at: Date;
    maintenance: boolean;
    started_at: Date;
    status: number;
}

export async function latestRun(): Promise<E621StatusRun | null> {
    const [run] = await DB<Array<E621StatusRun>>`SELECT * FROM e621_status_runs ORDER BY id DESC LIMIT 1`;
    return run ?? null;
}

/** Oldest first. Starts with the given one, or only the newest without it */
export async function listRuns(from: number | null, limit: number): Promise<Array<E621StatusRun>> {
    if (from !== null) return DB<Array<E621StatusRun>>`SELECT * FROM e621_status_runs WHERE id >= ${from} ORDER BY id LIMIT ${limit}`;
    return (await DB<Array<E621StatusRun>>`SELECT * FROM e621_status_runs ORDER BY id DESC LIMIT ${limit}`).toReversed();
}
