/**
 * The relative form of `archmax_wait`'s `until`: a positive whole number and a
 * unit, such as `30m`, `2h` or `1d`. One grammar, read here by the wait tool and
 * by any host that takes a span in the same spelling — a trigger that says how
 * long a session rests before it is woken, a form field that validates one.
 *
 * Pure and import-free, so it is on `@archmax-ai/harness/spec` and bundles into a
 * page.
 */

/** A whole number and a unit: `ms`, `s`, `m`, `h` or `d`. */
const DURATION = /^(\d+)(ms|s|m|h|d)$/;

const UNIT_MS: Record<string, number> = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** The duration form, as a rejection quotes it. */
export const WAIT_DURATION_FORM = "a relative duration ('30m', '2h', '1d' — integer plus ms|s|m|h|d)";

/** Whether `text` is written as a duration at all, a zero one included: what tells "not positive" from "not a duration". */
export function isWaitDurationShaped(text: string): boolean {
  return DURATION.test(text.trim());
}

/**
 * The milliseconds `text` names, or `undefined` when it is not a positive
 * duration in the wait grammar: an instant, a zero span, a unit the grammar does
 * not know, or a span too long to count exactly.
 */
export function parseWaitDuration(text: string): number | undefined {
  const match = DURATION.exec(text.trim());
  if (!match) return undefined;
  const ms = Number(match[1]) * UNIT_MS[match[2]!]!;
  return ms > 0 && Number.isSafeInteger(ms) ? ms : undefined;
}
