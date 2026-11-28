import Config from "../config/Config.ts";
import { csvRecords } from "../util/csv.ts";
import { backfillQueue, e621, request } from "../util/e621.ts";

export interface ExportInfo { name: string; size: number; updated_at: string; url: string }

/** Where today's copy of one of e621's daily database exports is */
export async function findExport(name: string): Promise<ExportInfo> {
    const exports = await request("db exports", () => e621.dbExports.get(), backfillQueue);
    const found = exports.find(item => item.name === name);
    if (!found) throw new Error(`e621 doesn't have a ${name} export`);
    return { name: found.name, size: found.file_size, updated_at: found.updated_at, url: found.url };
}

async function* text(stream: ReadableStream<ArrayBuffer | ArrayBufferView>): AsyncGenerator<string> {
    const decoder = new TextDecoder();
    for await (const chunk of stream.pipeThrough(new DecompressionStream("gzip"))) yield decoder.decode(chunk, { stream: true });
    const rest = decoder.decode();
    if (rest !== "") yield rest;
}

/** A gzipped csv's rows, read as it downloads so the whole thing is never held */
export function readExport(stream: ReadableStream<ArrayBuffer | ArrayBufferView>): AsyncGenerator<Record<string, string>> {
    return csvRecords(text(stream));
}

/**
 * Downloads an export. It's on e621's static host, which doesn't have an ipv6 address for the egress proxies,
 * so it goes direct. it's a file off their cdn rather than the api
 */
export async function downloadExport(info: ExportInfo): Promise<AsyncGenerator<Record<string, string>>> {
    const res = await fetch(info.url, { headers: { "User-Agent": Config.e621UserAgent } });
    if (!res.ok || !res.body) throw new Error(`downloading the ${info.name} export failed: ${res.status}`);
    return readExport(res.body);
}
