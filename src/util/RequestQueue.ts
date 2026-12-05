import RateLimiter from "@yiffy/ratelimiter";

import Config from "../config/Config.ts";

const MAX_IN_FLIGHT = 2;

// shared with everything else that talks to e621, the limits are in the ratelimit service's config
const limiter = Config.ratelimitURL === undefined ? null : new RateLimiter({ url: Config.ratelimitURL, source: "e621stream", timeout: 1000 });
let limiterFailing = false;

export interface Scheduler { schedule<T>(fn: () => Promise<T>): Promise<T> }
type Lane = "background" | "normal" | "priority";
export default class RequestQueue implements Scheduler {
    background: Scheduler = { schedule: fn => this.enqueue(fn, "background") };
    /** Every this many starts one is background if any are waiting, so it isn't starved by a busy foreground. 0 turns it off */
    backgroundShare: number;
    inFlight = 0;
    interval: number;
    lastStart = 0;
    /** Goes ahead of the rest of the foreground */
    priority: Scheduler = { schedule: fn => this.enqueue(fn, "priority") };
    reserving = false;
    shared: boolean;
    sinceBackground = 0;
    timer: NodeJS.Timeout | null = null;
    waiting: Array<{ lane: Lane; start(): void }> = [];
    constructor(interval: number, shared = false, backgroundShare = 0) {
        this.interval = interval;
        this.shared = shared;
        this.backgroundShare = backgroundShare;
    }

    private enqueue<T>(fn: () => Promise<T>, lane: Lane): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            this.waiting.push({
                lane,
                start: () => {
                    this.inFlight++;
                    fn().then(resolve, reject).finally(() => {
                        this.inFlight--;
                        this.pump();
                    });
                },
            });
            this.pump();
        });
    }

    private pump(): void {
        const now = Date.now();
        if (this.timer !== null || this.reserving || this.waiting.length === 0 || this.inFlight >= MAX_IN_FLIGHT) return;
        const wait = this.lastStart + this.interval - now;
        if (wait > 0) {
            this.timer = setTimeout(() => {
                this.timer = null;
                this.pump();
            }, wait);
            return;
        }
        if (!this.shared || limiter === null) {
            this.startNext();
            return;
        }

        this.reserving = true;
        void limiter.wait(Config.e621BaseURL)
            .then(() => {
                if (limiterFailing) console.error("Ratelimit checks are working again");
                limiterFailing = false;
            }, (err: unknown) => {
                // carries on with just this process's own pacing
                if (!limiterFailing) console.error(`Ratelimit check failed, pacing alone until it's back: ${String(err)}`);
                limiterFailing = true;
            })
            .then(() => {
                this.reserving = false;
                this.startNext();
            });
    }

    private startNext(): void {
        const priority = this.waiting.findIndex(item => item.lane === "priority");
        const foreground = priority === -1 ? this.waiting.findIndex(item => item.lane === "normal") : priority;
        const background = this.waiting.findIndex(item => item.lane === "background");
        const due = this.backgroundShare > 0 && background !== -1 && this.sinceBackground >= this.backgroundShare - 1;
        const [next] = this.waiting.splice(due || foreground === -1 ? Math.max(background, 0) : foreground, 1);
        if (!next) return;
        this.sinceBackground = next.lane === "background" ? 0 : this.sinceBackground + 1;
        this.lastStart = Date.now();
        next.start();
        this.pump();
    }

    schedule<T>(fn: () => Promise<T>): Promise<T> {
        return this.enqueue(fn, "normal");
    }
}
