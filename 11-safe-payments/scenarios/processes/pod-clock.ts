import { setTimeout as wait } from "node:timers/promises";
import { Clock, Injectable } from "@agboss/core";
import type { Milliseconds } from "@agboss/core/units";

/** How many times faster than real time a pod's clock runs: a 30 s lease ends after 5 s. */
export const POD_CLOCK_SPEED = 6;

/** The longest delay a Node timer takes: a longer one would fire at once. */
const LONGEST_TIMER = 2 ** 31 - 1;

/**
 * The clock of a pod: real time, `POD_CLOCK_SPEED` times faster. Its lease, its renewals, its own
 * fence and its recovery sweep all run on it, so they keep their proportions and only the wait is
 * shorter. Every pod counts from the instant the driver gave it (`POD_CLOCK_START`): two pods on one
 * file agree on when a lease ends.
 */
@Injectable({ effect: "reads" })
export class PodClock extends Clock {
  readonly #start = Number(process.env.POD_CLOCK_START ?? Date.now());

  now(): Date {
    return new Date(this.#start + (Date.now() - this.#start) * POD_CLOCK_SPEED);
  }

  /** Resolves after `delay` of this clock, or at once on an abort; it never rejects and keeps no process alive. */
  async sleep(delay: Milliseconds, signal?: AbortSignal): Promise<void> {
    const until = this.monotonicNow() + delay;
    for (let left: number = delay; left > 0 && signal?.aborted !== true; left = until - this.monotonicNow()) {
      const real = Math.min(Math.ceil(left / POD_CLOCK_SPEED), LONGEST_TIMER);
      await wait(real, undefined, { ref: false, ...(signal === undefined ? {} : { signal }) }).catch(() => undefined);
    }
  }

  override monotonicNow(): number {
    return performance.now() * POD_CLOCK_SPEED;
  }
}
