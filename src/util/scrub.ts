// builds new objects and arrays as it goes, so the original is never changed and doesn't need cloning.
// cloning every level copied everything under it again, a million post set took most of a second
export function scrub<T>(value: T, sensitiveKeys: Array<string>): T {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(v => scrub(v, sensitiveKeys) as never) as T;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
        if (!sensitiveKeys.includes(k)) out[k] = scrub(v, sensitiveKeys);
    }
    return out as T;
}
