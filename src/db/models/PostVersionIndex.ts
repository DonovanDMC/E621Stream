import DB from "../DB.ts";

import Model from "./Model.ts";

export interface PostVersionIndexAttributes {
    id: number;
    post_id: number;
    updated_at: Date;
    updater_id: number | null;
    version: number;
}

// e621 says updater_id is always there, but some old versions don't have one
type Version = Pick<PostVersionIndexAttributes, "id" | "post_id" | "version"> & { updated_at: string; updater_id: number | null };

/** Which post version a post's version number is, and who made it. the rest of the version isn't kept */
export default class PostVersionIndex extends Model<PostVersionIndexAttributes> {
    static override readonly columns = ["post_id", "version", "id", "updater_id", "updated_at"];
    static override readonly numbers = ["post_id", "id", "updater_id"];
    static override readonly primaryKey = ["post_id", "version"];
    static override readonly table = "post_version_index";

    declare id: number;
    declare post_id: number;
    declare updated_at: Date;
    declare updater_id: number | null;
    declare version: number;

    /** The version made around a time, a post's updated_at is when its newest version was made */
    static async madeAt(postID: number, at: string, slackMS: number): Promise<PostVersionIndexAttributes | null> {
        return (await PostVersionIndex.madeAtEach([{ id: postID, updated_at: at }], slackMS)).get(postID) ?? null;
    }

    /** madeAt for many posts in one query, keyed by post id. One query each was a round trip for every post on a page */
    static async madeAtEach(posts: Array<{ id: number; updated_at: string }>, slackMS: number): Promise<Map<number, PostVersionIndexAttributes>> {
        if (posts.length === 0) return new Map();
        const rows = await DB<Array<{ id: string; post_id: string; updated_at: Date; updater_id: string | null; version: number }>>`
            SELECT DISTINCT ON (post_id) post_id, version, id, updater_id, updated_at FROM ${DB(PostVersionIndex.table)}
            WHERE post_id = ANY(${DB.array(posts.map(post => post.id), "INT8")})
            ORDER BY post_id, version DESC
        `;
        const newest = new Map(rows.map(row => [Number(row.post_id), row]));
        const found = new Map<number, PostVersionIndexAttributes>();
        for (const post of posts) {
            const row = newest.get(post.id);
            if (!row || Math.abs(row.updated_at.getTime() - Date.parse(post.updated_at)) > slackMS) continue;
            found.set(post.id, { id: Number(row.id), post_id: post.id, version: row.version, updater_id: row.updater_id === null ? null : Number(row.updater_id), updated_at: row.updated_at });
        }
        return found;
    }

    // a version never changes, so ones already stored are left
    static async remember(versions: Array<Version>): Promise<void> {
        if (versions.length === 0) return;
        await DB`
            INSERT INTO ${DB(PostVersionIndex.table)} (post_id, version, id, updater_id, updated_at)
            SELECT * FROM unnest(
                ${DB.array(versions.map(v => v.post_id), "INT8")}, ${DB.array(versions.map(v => v.version), "INT4")}, ${DB.array(versions.map(v => v.id), "INT8")},
                ${DB.array(versions.map(v => v.updater_id), "INT8")}, ${DB.array(versions.map(v => v.updated_at), "TIMESTAMPTZ")}
            )
            ON CONFLICT DO NOTHING
        `;
    }
}
