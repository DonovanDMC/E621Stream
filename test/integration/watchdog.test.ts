import { expect, test } from "bun:test";

import StatusEntry from "../../src/db/models/StatusEntry.ts";
import Redis from "../../src/db/Redis.ts";
import { reportStall, stalledKey } from "../../src/ingester/watchdog.ts";

test("a frozen main thread gets the process killed, and the next start logs it", async () => {
    const script = `
        import { startWatchdog } from "./src/ingester/watchdog.ts";
        startWatchdog(500, 100);
        await Bun.sleep(200);
        const end = Date.now() + 15_000;
        while (Date.now() < end);
        process.exit(0);
    `;
    const proc = Bun.spawn(["bun", "-e", script], { cwd: `${import.meta.dir}/../..`, stdout: "ignore", stderr: "pipe" });
    const start = Date.now();
    await proc.exited;
    expect(proc.signalCode).toBe("SIGKILL");
    expect(Date.now() - start).toBeLessThan(10_000);
    expect(await new Response(proc.stderr).text()).toContain("watchdog: the main thread hasn't run since");
    expect(await Redis.get(stalledKey)).not.toBeNull();

    await reportStall();
    expect(await Redis.get(stalledKey)).toBeNull();
    const [entry] = await StatusEntry.where({ kind: "ingester", level: "error" });
    expect(entry?.message).toMatch(/^froze for \d+s and was restarted$/);
    expect(entry?.completed_at).toBeNull();
}, 20_000);
