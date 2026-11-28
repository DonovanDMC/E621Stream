const QUOTE = 34, COMMA = 44, NEWLINE = 10, RETURN = 13;

/** Rows of a csv as it streams in, quoted fields can have commas, newlines and doubled quotes in them */
export async function* csvRows(chunks: AsyncIterable<string>): AsyncGenerator<Array<string>> {
    let row: Array<string> = [];
    let field = "";
    let quoted = false;
    // a quote at the end of a chunk could be the first of a doubled one
    let pendingQuote = false;
    for await (const chunk of chunks) {
        let start = 0;
        for (let i = 0; i < chunk.length; i++) {
            const char = chunk.charCodeAt(i);
            if (pendingQuote) {
                pendingQuote = false;
                if (char === QUOTE) {
                    field += "\"";
                    start = i + 1;
                    continue;
                }
                quoted = false;
            }
            if (quoted) {
                if (char === QUOTE) {
                    field += chunk.slice(start, i);
                    start = i + 1;
                    pendingQuote = true;
                }
                continue;
            }
            if (char === QUOTE) {
                field += chunk.slice(start, i);
                start = i + 1;
                quoted = true;
            } else if (char === COMMA) {
                row.push(field + chunk.slice(start, i));
                field = "";
                start = i + 1;
            } else if (char === NEWLINE || char === RETURN) {
                row.push(field + chunk.slice(start, i));
                field = "";
                start = i + 1;
                // \r\n is one line end, and blank lines aren't rows
                if (row.length !== 1 || row[0] !== "") yield row;
                row = [];
            }
        }
        field += chunk.slice(start);
    }
    if (field !== "" || row.length !== 0) {
        row.push(field);
        yield row;
    }
}

/** Rows as objects, keyed by the header row */
export async function* csvRecords(chunks: AsyncIterable<string>): AsyncGenerator<Record<string, string>> {
    let header: Array<string> | null = null;
    for await (const row of csvRows(chunks)) {
        if (!header) {
            header = row;
            continue;
        }
        const record: Record<string, string> = {};
        for (let i = 0; i < header.length; i++) record[header[i]!] = row[i] ?? "";
        yield record;
    }
}
