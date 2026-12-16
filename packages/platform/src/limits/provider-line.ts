import type { ProviderCallGrade } from "./provider-call-grade.ts";

/**
 * The line model calls stand in while a provider holds a connection and
 * model back (its 429 with a retry-after). Every time here is in one place,
 * and none is a setting.
 */

/** How long after the provider's wait ran out the line still stands. */
export const PROVIDER_LINE_CALM_MS = 5_000;
/**
 * A row not asked about for this long holds no other back: its caller is
 * between tries, or gone. It keeps its place for when it asks again.
 */
export const PROVIDER_LINE_ASKING_MS = 15_000;
/** How long a row nobody asks about keeps its place. */
export const PROVIDER_LINE_PLACE_KEPT_MS = 10 * 60_000;
/**
 * How far back the line's second-grade sends are counted by owner: a
 * provider gives a connection and model its tokens by the minute.
 */
export const PROVIDER_LINE_OUTS_KEPT_MS = 60_000;
/**
 * How much later a second-grade row stands than it first waited, for each
 * second-grade call of its owner the line let out within the counted
 * minute: an owner that sent more goes later, by a bounded time, and none is
 * held back for good. A modelled value, to be settled by measurement.
 */
export const PROVIDER_LINE_LATER_BY_SENT_MS = 10_000;
/**
 * How long after the head was let out with no 429 from the provider it is
 * taken to be through: a provider refuses a call it has no room for as soon
 * as it gets it.
 */
export const PROVIDER_LINE_HEAD_QUIET_MS = 2_000;
/**
 * The time between two calls a standing line lets out on one connection and
 * model, on the database's clock, so every authorizer keeps the same one. A
 * waiting call asks again this long after, times the rows ahead of it. Not
 * to be raised without the model run again: at 500 the line no longer
 * empties (16 seats: short work starts at p95 796 s, not 116 s).
 */
export const PROVIDER_LINE_SEND_INTERVAL_MS = 250;
/** The longest a waiting call is told to stay away before asking again. */
export const PROVIDER_LINE_ASK_AGAIN_LONGEST_MS = 5_000;

/**
 * A request's text is taken for no fewer tokens than its bytes over this: a
 * low count on purpose, as a call it finds larger than all the provider
 * gives the connection and model in a minute could never pass. Read only of
 * a request with nothing marked for the provider's cache, whose tokens the
 * provider counts in full.
 */
export const PROVIDER_REQUEST_BYTES_A_TOKEN = 8;

export type ProviderLineAnswer =
  | { go: true; grade?: ProviderCallGrade }
  | { go: false; grade: ProviderCallGrade; askAgainMs: number }
  /** No wait lets it through: it ends here, and the rows behind it go. */
  | { go: false; tooLarge: true };

const askAgain = (ms: number) =>
  Math.round(
    Math.min(
      PROVIDER_LINE_ASK_AGAIN_LONGEST_MS,
      Math.max(PROVIDER_LINE_SEND_INTERVAL_MS, ms),
    ),
  );

/**
 * Whether a call that asks may go now. While the provider's wait runs, none.
 * After it, the head alone (the row of the first grade that waited longest,
 * then of the second) is let out to try the provider; once it has been out
 * for the quiet time with no 429, the rest follow in the same order, each
 * when no row ahead of it still waits and a send interval after the call
 * let out before it. A 429 starts this over from the head: no call goes
 * ahead of an earlier one of its grade because it is smaller.
 */
export function providerLineAnswer(asked: {
  grade: ProviderCallGrade;
  /** Milliseconds of the provider's wait left; none when at or below zero. */
  waitLeftMs: number;
  /**
   * The rows still asking that go before this one: every one of the first
   * grade for a second-grade call, and the ones of its own grade that have
   * waited longer; between second-grade rows, each put later by its owner's
   * sends (PROVIDER_LINE_LATER_BY_SENT_MS).
   */
  ahead: number;
  /** Since the head was let out after the last 429; null when none was. */
  headOutMs: number | null;
  /**
   * The bytes of the request's text, told only of a request with nothing
   * marked for the provider's cache.
   */
  uncachedBytes?: number | undefined;
  /**
   * The input tokens a minute the provider last said the connection and
   * model have in all; null when it has said none.
   */
  minuteInputTokens?: number | null;
  /** Since the line last let a call out; null when it let none out. */
  sinceLastOutMs?: number | null;
}): ProviderLineAnswer {
  if (
    asked.uncachedBytes !== undefined &&
    asked.minuteInputTokens != null &&
    asked.uncachedBytes / PROVIDER_REQUEST_BYTES_A_TOKEN >
      asked.minuteInputTokens
  ) {
    return { go: false, tooLarge: true };
  }
  const wait = (ms: number): ProviderLineAnswer => ({
    go: false,
    grade: asked.grade,
    askAgainMs: askAgain(ms),
  });
  const behind = asked.ahead * PROVIDER_LINE_SEND_INTERVAL_MS;
  if (asked.waitLeftMs > 0) return wait(Math.max(asked.waitLeftMs, behind));
  if (asked.ahead > 0) return wait(behind);
  if (
    asked.headOutMs !== null &&
    asked.headOutMs < PROVIDER_LINE_HEAD_QUIET_MS
  ) {
    return wait(PROVIDER_LINE_HEAD_QUIET_MS - asked.headOutMs);
  }
  // Its turn has come; it goes at the next send time, told to the ms, and
  // no later than the longest wait should the clock have gone back.
  const early =
    PROVIDER_LINE_SEND_INTERVAL_MS - (asked.sinceLastOutMs ?? Infinity);
  if (early <= 0) return { go: true };
  const askAgainMs = Math.min(
    PROVIDER_LINE_ASK_AGAIN_LONGEST_MS,
    Math.ceil(early),
  );
  return { go: false, grade: asked.grade, askAgainMs };
}
