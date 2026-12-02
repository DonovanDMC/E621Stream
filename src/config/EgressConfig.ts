import { z } from "zod";

import { parseEnv } from "./env.ts";

const env = parseEnv("egress", z.object({
    EGRESS_PORT: z.coerce.number().int().positive().default(3000),
    EGRESS_FAMILY: z.coerce.number().pipe(z.literal([4, 6])).default(4), // the ip version it connects to e621 over
    // tunnels are only opened for clients with this as the password in the proxy url, needed when it's reachable from outside the stack
    EGRESS_SECRET: z.string().min(1).optional(),
}));

const EgressConfig = {
    port: env.EGRESS_PORT,
    family: env.EGRESS_FAMILY,
    secret: env.EGRESS_SECRET ?? null,
} as const;

export default EgressConfig;
