import DB from "../DB.ts";

import Model from "./Model.ts";

export const STATUS_LEVELS = ["info", "warning", "error"] as const;
export type StatusLevel = typeof STATUS_LEVELS[number];

export interface StatusEntryAttributes {
    completed_at: Date | null;
    /** Who marked it completed, or what did, like a recovery */
    completed_by: string | null;
    details: Record<string, unknown>;
    /** null while it's still going on */
    ended_at: Date | null;
    id: number;
    kind: string;
    level: StatusLevel;
    message: string;
    source: string | null;
    started_at: Date;
    updated_at: Date;
}

/** For pages and json, who completed it is only shown to admins */
export interface StatusEntryView {
    completed_at: string | null;
    completed_by?: string | null;
    details: Record<string, unknown>;
    ended_at: string | null;
    id: number;
    kind: string;
    level: StatusLevel;
    message: string;
    source: string | null;
    started_at: string;
}

export interface StatusFilter {
    incomplete?: boolean;
    limit?: number;
    /** From 1 */
    page?: number;
}

export interface StatusPage {
    entries: Array<StatusEntry>;
    page: number;
    pages: number;
    total: number;
}

// what an update or delete says about how many rows it changed
type Changed = Array<never> & { count: number };

export default class StatusEntry extends Model<StatusEntryAttributes> {
    static override readonly columns = ["id", "kind", "source", "level", "message", "details", "started_at", "ended_at", "completed_at", "completed_by", "updated_at"];
    static override readonly numbers = ["id"];
    static override readonly table = "status_entries";

    declare completed_at: Date | null;
    declare completed_by: string | null;
    declare details: Record<string, unknown>;
    declare ended_at: Date | null;
    declare id: number;
    declare kind: string;
    declare level: StatusLevel;
    declare message: string;
    declare source: string | null;
    declare started_at: Date;
    declare updated_at: Date;

    /** Marks them completed, ones that already are keep who did it first. How many changed */
    static async complete(ids: Array<number>, by: string): Promise<number> {
        if (ids.length === 0) return 0;
        const { count } = await DB<Changed>`UPDATE status_entries SET completed_at = now(), completed_by = ${by}, updated_at = now() WHERE id IN ${DB(ids)} AND completed_at IS NULL`;
        return count;
    }

    /** Ongoing ones are left */
    static async completeAll(by: string): Promise<number> {
        const { count } = await DB<Changed>`UPDATE status_entries SET completed_at = now(), completed_by = ${by}, updated_at = now() WHERE completed_at IS NULL AND ended_at IS NOT NULL`;
        return count;
    }

    /** The one still going on for a source, if there is one */
    static async findOpen(kind: string, source: string | null): Promise<StatusEntry | null> {
        const [row] = await DB<Array<{ id: string }>>`
            SELECT id FROM status_entries WHERE kind = ${kind} AND source IS NOT DISTINCT FROM ${source} AND ended_at IS NULL
            ORDER BY started_at DESC LIMIT 1
        `;
        return row ? this.find(Number(row.id)) : null;
    }

    static async incompleteCount(): Promise<number> {
        const [row] = await DB<Array<{ count: string }>>`SELECT count(*) AS count FROM status_entries WHERE completed_at IS NULL`;
        return Number(row?.count ?? 0);
    }

    /** Newest first, ongoing ones before the rest */
    static async list({ incomplete = false, limit = 100, page = 1 }: StatusFilter = {}): Promise<Array<StatusEntry>> {
        const rows = await DB<Array<{ id: string }>>`
            SELECT id FROM status_entries ${incomplete ? DB`WHERE completed_at IS NULL` : DB``}
            ORDER BY (ended_at IS NULL) DESC, started_at DESC, id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}
        `;
        const order = rows.map(row => Number(row.id));
        const entries = await this.whereIn("id", order);
        return entries.toSorted((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    }

    /** A page of list, one past the end is the last one */
    static async paged({ incomplete = false, limit = 100, page = 1 }: StatusFilter = {}): Promise<StatusPage> {
        const [row] = await DB<Array<{ count: string }>>`SELECT count(*) AS count FROM status_entries ${incomplete ? DB`WHERE completed_at IS NULL` : DB``}`;
        const total = Number(row?.count ?? 0);
        const pages = Math.max(1, Math.ceil(total / limit));
        const current = Math.min(Math.max(1, Math.floor(page)), pages);
        return { entries: await this.list({ incomplete, limit, page: current }), page: current, pages, total };
    }

    /** Completed ones older than this are deleted */
    static async prune(before: Date): Promise<number> {
        const { count } = await DB<Changed>`DELETE FROM status_entries WHERE completed_at IS NOT NULL AND started_at < ${before}`;
        return count;
    }

    static async reopen(id: number): Promise<boolean> {
        const { count } = await DB<Changed>`UPDATE status_entries SET completed_at = NULL, completed_by = NULL, updated_at = now() WHERE id = ${id} AND completed_at IS NOT NULL`;
        return count > 0;
    }

    protected override beforeSave(): void {
        this.updated_at = new Date();
    }

    view(admin = false): StatusEntryView {
        return {
            id: this.id,
            kind: this.kind,
            source: this.source,
            level: this.level,
            message: this.message,
            details: this.details,
            started_at: this.started_at.toISOString(),
            ended_at: this.ended_at?.toISOString() ?? null,
            completed_at: this.completed_at?.toISOString() ?? null,
            ...admin ? { completed_by: this.completed_by } : {},
        };
    }
}
