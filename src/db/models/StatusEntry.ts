import DB from "../DB.ts";

import Model from "./Model.ts";

import type { SQL } from "bun";

export const STATUS_LEVELS = ["info", "warning", "error"] as const;
export type StatusLevel = typeof STATUS_LEVELS[number];

export interface StatusEntryAttributes {
    /** The admin who added it by hand, null when it was logged by the service */
    added_by: string | null;
    completed_at: Date | null;
    /** Who marked it completed, or what did, like a recovery */
    completed_by: string | null;
    details: Record<string, unknown>;
    /** null while it's still going on */
    ended_at: Date | null;
    /** Hidden by an admin, kept rather than deleted so it can be looked back at and unhidden */
    hidden_at: Date | null;
    hidden_by: string | null;
    id: number;
    kind: string;
    level: StatusLevel;
    /** The admin who made it by merging others, which are hidden */
    merged_by: string | null;
    /** The entry it was merged into, when that's why it's hidden */
    merged_into: number | null;
    message: string;
    source: string | null;
    started_at: Date;
    updated_at: Date;
}

/** For pages and json, who did what is only shown to admins. Everyone sees when an admin added or merged it */
export interface StatusEntryView {
    added: boolean;
    added_by?: string | null;
    completed_at: string | null;
    completed_by?: string | null;
    details: Record<string, unknown>;
    ended_at: string | null;
    hidden_at?: string | null;
    hidden_by?: string | null;
    id: number;
    kind: string;
    level: StatusLevel;
    merged_by?: string | null;
    /** How many entries it was merged from, null when it wasn't */
    merged_from: number | null;
    merged_into?: number | null;
    message: string;
    source: string | null;
    started_at: string;
}

export interface StatusFilter {
    /** Only hidden ones, otherwise they're left out */
    hidden?: boolean;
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

const filtered = ({ hidden, incomplete }: { hidden: boolean; incomplete: boolean }): SQL.Query<unknown> =>
    DB`${hidden ? DB`hidden_at IS NOT NULL` : DB`hidden_at IS NULL`} ${incomplete ? DB`AND completed_at IS NULL` : DB``}`;

export default class StatusEntry extends Model<StatusEntryAttributes> {
    static override readonly columns = ["id", "kind", "source", "level", "message", "details", "started_at", "ended_at", "completed_at", "completed_by", "updated_at", "added_by", "merged_by", "hidden_at", "hidden_by", "merged_into"];
    static override readonly numbers = ["id", "merged_into"];
    static override readonly table = "status_entries";

    declare added_by: string | null;
    declare completed_at: Date | null;
    declare completed_by: string | null;
    declare details: Record<string, unknown>;
    declare ended_at: Date | null;
    declare hidden_at: Date | null;
    declare hidden_by: string | null;
    declare id: number;
    declare kind: string;
    declare level: StatusLevel;
    declare merged_by: string | null;
    declare merged_into: number | null;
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
            SELECT id FROM status_entries WHERE kind = ${kind} AND source IS NOT DISTINCT FROM ${source} AND ended_at IS NULL AND hidden_at IS NULL
            ORDER BY started_at DESC LIMIT 1
        `;
        return row ? this.find(Number(row.id)) : null;
    }

    /** Ongoing ones can't be, they're still being logged to. How many were hidden */
    static async hide(ids: Array<number>, by: string): Promise<number> {
        if (ids.length === 0) return 0;
        const { count } = await DB<Changed>`UPDATE status_entries SET hidden_at = now(), hidden_by = ${by}, updated_at = now() WHERE id IN ${DB(ids)} AND hidden_at IS NULL AND ended_at IS NOT NULL`;
        return count;
    }

    static async incompleteCount(): Promise<number> {
        const [row] = await DB<Array<{ count: string }>>`SELECT count(*) AS count FROM status_entries WHERE completed_at IS NULL AND hidden_at IS NULL`;
        return Number(row?.count ?? 0);
    }

    /** Newest first, ongoing ones before the rest */
    static async list({ hidden = false, incomplete = false, limit = 100, page = 1 }: StatusFilter = {}): Promise<Array<StatusEntry>> {
        const rows = await DB<Array<{ id: string }>>`
            SELECT id FROM status_entries WHERE ${filtered({ hidden, incomplete })}
            ORDER BY (ended_at IS NULL) DESC, started_at DESC, id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}
        `;
        const order = rows.map(row => Number(row.id));
        const entries = await this.whereIn("id", order);
        return entries.toSorted((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    }

    /**
     * A new entry standing in for them, they're hidden rather than changed. It covers all of their time at the worst level,
     * and is only completed if they all were. What each one was is in details.merged. A string when they can't be merged
     */
    static async merge(ids: Array<number>, message: string | null, by: string): Promise<StatusEntry | "different" | "notEnough" | "ongoing"> {
        const entries = (await this.whereIn("id", [...new Set(ids)], { hidden_at: null })).toSorted((a, b) => a.started_at.getTime() - b.started_at.getTime() || a.id - b.id);
        const [first] = entries;
        if (!first || entries.length < 2) return "notEnough";
        if (entries.some(entry => entry.kind !== first.kind || entry.source !== first.source)) return "different";
        if (entries.some(entry => entry.ended_at === null)) return "ongoing";

        const done = entries.every(entry => entry.completed_at !== null);
        const errors = [...new Set(entries.flatMap(entry => Array.isArray(entry.details.errors) ? entry.details.errors.map(String) : []))];
        const skips = entries.map(entry => entry.details.skipped as { from?: unknown; to?: unknown } | undefined)
            .filter((skip): skip is { from: string; to: string } => typeof skip?.from === "string" && typeof skip.to === "string");
        // ones that were merged before are flattened, so it's always the originals
        const merged = entries.flatMap(entry => Array.isArray(entry.details.merged)
            ? entry.details.merged as Array<unknown>
            : [{ id: entry.id, message: entry.message, started_at: entry.started_at.toISOString(), ended_at: entry.ended_at!.toISOString() }]);
        const values = {
            kind: first.kind,
            source: first.source,
            level: STATUS_LEVELS[Math.max(...entries.map(entry => STATUS_LEVELS.indexOf(entry.level)))]!,
            message: message ?? (entries.every(entry => entry.message === first.message) ? first.message : `${first.message}, and ${entries.length - 1} more`),
            details: {
                ...errors.length === 0 ? {} : { errors },
                ...skips.length === 0 ? {} : { skipped: { from: skips.map(skip => skip.from).toSorted()[0], to: skips.map(skip => skip.to).toSorted().at(-1) } },
                merged,
            },
            started_at: first.started_at,
            ended_at: new Date(Math.max(...entries.map(entry => entry.ended_at!.getTime()))),
            completed_at: done ? new Date() : null,
            completed_by: done ? by : null,
            merged_by: by,
        };
        const id = await DB.begin(async (tx) => {
            const [row] = await tx<Array<{ id: string }>>`INSERT INTO status_entries ${tx(values, ...Object.keys(values) as Array<keyof typeof values>)} RETURNING id`;
            await tx`UPDATE status_entries SET hidden_at = now(), hidden_by = ${by}, merged_into = ${row!.id}, updated_at = now() WHERE id IN ${tx(entries.map(entry => entry.id))}`;
            return Number(row!.id);
        });
        return (await this.find(id))!;
    }

    /** A page of list, one past the end is the last one */
    static async paged({ hidden = false, incomplete = false, limit = 100, page = 1 }: StatusFilter = {}): Promise<StatusPage> {
        const [row] = await DB<Array<{ count: string }>>`SELECT count(*) AS count FROM status_entries WHERE ${filtered({ hidden, incomplete })}`;
        const total = Number(row?.count ?? 0);
        const pages = Math.max(1, Math.ceil(total / limit));
        const current = Math.min(Math.max(1, Math.floor(page)), pages);
        return { entries: await this.list({ hidden, incomplete, limit, page: current }), page: current, pages, total };
    }

    /** Completed or hidden ones older than this are deleted */
    static async prune(before: Date): Promise<number> {
        const { count } = await DB<Changed>`DELETE FROM status_entries WHERE (completed_at IS NOT NULL OR hidden_at IS NOT NULL) AND started_at < ${before}`;
        return count;
    }

    static async reopen(id: number): Promise<boolean> {
        const { count } = await DB<Changed>`UPDATE status_entries SET completed_at = NULL, completed_by = NULL, updated_at = now() WHERE id = ${id} AND completed_at IS NOT NULL`;
        return count > 0;
    }

    /** How many were unhidden */
    static async unhide(ids: Array<number>): Promise<number> {
        if (ids.length === 0) return 0;
        const { count } = await DB<Changed>`UPDATE status_entries SET hidden_at = NULL, hidden_by = NULL, merged_into = NULL, updated_at = now() WHERE id IN ${DB(ids)} AND hidden_at IS NOT NULL`;
        return count;
    }

    protected override beforeSave(): void {
        this.updated_at = new Date();
    }

    view(admin = false): StatusEntryView {
        return {
            id: this.id,
            added: this.added_by !== null,
            merged_from: this.merged_by === null ? null : Array.isArray(this.details.merged) ? this.details.merged.length : 0,
            kind: this.kind,
            source: this.source,
            level: this.level,
            message: this.message,
            details: this.details,
            started_at: this.started_at.toISOString(),
            ended_at: this.ended_at?.toISOString() ?? null,
            completed_at: this.completed_at?.toISOString() ?? null,
            ...admin
                ? { completed_by: this.completed_by, added_by: this.added_by, merged_by: this.merged_by, hidden_at: this.hidden_at?.toISOString() ?? null, hidden_by: this.hidden_by, merged_into: this.merged_into }
                : {},
        };
    }
}
