import Debug from "@yiffy/debug";

import DB from "../db/DB.ts";
import StatusEntry, { type StatusLevel } from "../db/models/StatusEntry.ts";

import type { Recovery } from "../gateway/recovery.ts";

const MAX_ERRORS = 5;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const PRUNE_MS = 60 * 60 * 1000;
// what a recovery can fill in
export const RECOVERABLE_KINDS = ["feed_outage", "feed_skipped"];

export interface StatusOptions {
    /** The admin who added it by hand */
    added_by?: string | null;
    /** Info is completed from the start, there's nothing to do about it */
    completed?: boolean;
    details?: Record<string, unknown>;
    ended_at?: Date | null;
    kind: string;
    level: StatusLevel;
    message: string;
    source?: string | null;
    started_at?: Date;
}

/** Logs something that's already happened, or with ended_at null something that's still going on */
export async function logStatus({ added_by: addedBy = null, completed, details = {}, ended_at: endedAt, kind, level, message, source = null, started_at: startedAt = new Date() }: StatusOptions): Promise<StatusEntry> {
    const done = completed ?? level === "info";
    return StatusEntry.create({
        kind,
        source,
        level,
        message,
        details,
        started_at: startedAt,
        ended_at: endedAt === undefined ? startedAt : endedAt,
        completed_at: done ? new Date() : null,
        added_by: addedBy,
    });
}

/** Never throws, a status that couldn't be logged shouldn't stop what it's about */
export async function tryLogStatus(options: StatusOptions): Promise<void> {
    await logStatus(options).catch((err: unknown) => { Debug("status", `couldn't log ${options.kind}: ${String(err)}`); });
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * Something that keeps failing, as one entry for the whole time instead of one each time.
 * An entry left open by a restart is picked back up
 */
export class Outage {
    #entry: StatusEntry | null = null;
    #errors: Array<string> = [];
    #failures = 0;
    // whether we know what's open, a restart can leave one
    #loaded = false;

    constructor(readonly kind: string, readonly source: string | null, readonly level: StatusLevel = "error") {}

    #details(extra: Record<string, unknown> = {}): Record<string, unknown> {
        return { ...this.#entry?.details, failures: this.#failures, errors: this.#errors, ...extra };
    }

    async #load(): Promise<void> {
        if (this.#loaded) return;
        this.#entry = await StatusEntry.findOpen(this.kind, this.source);
        if (this.#entry) {
            this.#failures = Number(this.#entry.details.failures ?? 0);
            this.#errors = Array.isArray(this.#entry.details.errors) ? this.#entry.details.errors.map(String) : [];
        }
        this.#loaded = true;
    }

    /** Closes the open entry if there is one, extra is added to its details */
    async ended(extra?: Record<string, unknown>, note?: string): Promise<StatusEntry | null> {
        await this.#load();
        const entry = this.#entry;
        if (entry) {
            const message = `failed ${plural(this.#failures, "time")}${note ? `, ${note}` : ""}`;
            await entry.update({ message, details: this.#details(extra), ended_at: new Date() });
        }
        this.#entry = null;
        this.#errors = [];
        this.#failures = 0;
        return entry;
    }

    /** Opens the entry, or adds to the one that's open */
    async failed(err: unknown): Promise<void> {
        // first, it brings back the counts from before a restart
        await this.#load();
        this.#failures++;
        const error = String(err);
        // only the latest few distinct errors are kept
        this.#errors = [...this.#errors.filter(e => e !== error), error].slice(-MAX_ERRORS);
        const message = `failed ${plural(this.#failures, "time")}`;
        if (this.#entry) await this.#entry.update({ message, details: this.#details() });
        else this.#entry = await logStatus({ kind: this.kind, source: this.source, level: this.level, message, details: this.#details(), ended_at: null });
    }
}

/**
 * Feed problems the recovery filled in are completed. Skips are covered by what was skipped,
 * and outages by how long they went on for
 */
export async function completeRecovered(recovery: Pick<Recovery, "from" | "id" | "progress" | "to">): Promise<number> {
    const sources = Object.entries(recovery.progress).filter(([, progress]) => progress.status === "done").map(([name]) => name);
    if (sources.length === 0) return 0;
    const { count } = await DB<Array<never> & { count: number }>`
        UPDATE status_entries SET completed_at = now(), completed_by = ${`recovery ${recovery.id}`}, updated_at = now()
        WHERE completed_at IS NULL AND ended_at IS NOT NULL AND kind IN ${DB(RECOVERABLE_KINDS)} AND source IN ${DB(sources)}
        AND COALESCE((details->'skipped'->>'from')::TIMESTAMPTZ, started_at) >= ${new Date(recovery.from)}
        AND COALESCE((details->'skipped'->>'to')::TIMESTAMPTZ, ended_at) <= ${new Date(recovery.to)}
    `;
    return count;
}

/** Completed entries are kept for a month */
export function startStatusPrune(): void {
    const prune = async (): Promise<void> => {
        const count = await StatusEntry.prune(new Date(Date.now() - RETENTION_MS)).catch((err: unknown) => {
            Debug("status", `pruning failed: ${String(err)}`);
            return 0;
        });
        if (count !== 0) Debug("status", `pruned ${count} entries`);
    };
    void prune();
    setInterval(() => void prune(), PRUNE_MS);
}
