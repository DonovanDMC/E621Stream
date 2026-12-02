import { timingSafeEqual } from "node:crypto";

/** Whether the client has the secret, as the password of a basic Proxy-Authorization */
export function authorized(header: string | undefined, secret: string | null): boolean {
    if (secret === null) return true;
    if (!header?.toLowerCase().startsWith("basic ")) return false;
    const decoded = Buffer.from(header.slice(6).trim(), "base64").toString();
    const password = Buffer.from(decoded.slice(decoded.indexOf(":") + 1)), expected = Buffer.from(secret);
    return decoded.includes(":") && password.length === expected.length && timingSafeEqual(password, expected);
}
