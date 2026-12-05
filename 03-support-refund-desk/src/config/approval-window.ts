import { hours, minutes, seconds } from "@agboss/core/units";
import type { Milliseconds } from "@agboss/core/units";

/**
 * Parse a human duration (`30s`, `15m`, `4h`) for `scenarios/approval-escalation.ts` overrides.
 */
export function approvalWindowOf(text: string | undefined): Milliseconds {
  if (text === undefined || text === "") {
    return hours(4);
  }
  const match = /^(\d+)(s|m|h)$/u.exec(text);
  if (match === null) {
    throw new Error(`APPROVAL_EXPIRES_IN must look like 30s, 15m or 4h, got "${text}"`);
  }
  const amount = Number(match[1]);
  return match[2] === "s" ? seconds(amount) : match[2] === "m" ? minutes(amount) : hours(amount);
}

/** Default approval window for on-call and senior refund approvers. */
export const APPROVAL_WINDOW: Milliseconds = hours(4);

/** Reminder lead time (a quarter of the 4-hour window). */
export const APPROVAL_REMINDER: Milliseconds = hours(1);

/** The window plus `extra`, as a duration: how far a test or a demo moves time to pass the deadline. */
export const afterWindow = (extra: Milliseconds, window: Milliseconds = APPROVAL_WINDOW): Milliseconds =>
  (window + extra) as Milliseconds;
