import type { ProxyLogger } from "./logger.ts";
import { type HoldClock, lineGradeOf } from "./provider-line-hold.ts";

/**
 * On a session call's ledger open and on a turn call's grant question: this
 * proxy holds the call while other calls hold what it needs of its budget.
 * An authorizer from before ignores it and refuses the call at once.
 */
export const budgetWaitHeader = (waits: boolean): Record<string, string> =>
  waits ? { "x-werft-budget-wait": "1" } : {};
/** The reason a turn's call is told to wait for those calls. */
const BUDGET_HELD = "budget_held";
/** How soon a call waiting for the budget asks again. */
export const BUDGET_ASK_AGAIN_MS = 1_000;

type Asked = { kind: string; reasonCode?: string };

/** Whether a turn call's answer tells it to wait for the budget. */
export const budgetHeld = (answer: Asked): boolean =>
  answer.kind === "undecided" && answer.reasonCode === BUDGET_HELD;

/**
 * Whether a turn's call waiting for the budget goes on waiting: told so
 * again, or the authorizer could not decide. A wait in the provider's line
 * is held there.
 */
export const stillForBudget = (answer: Asked): boolean =>
  answer.kind === "undecided" &&
  lineGradeOf(answer as Parameters<typeof lineGradeOf>[0]) === null;

/**
 * Holds a call while other calls hold what it needs of its budget, asking
 * again every second, until it is let go or refused, `until` comes or the
 * exchange ends. At `until` it asks once more as one that does not wait, so
 * the authorizer refuses it for good, and records that, or lets it go. While
 * it waits it holds nothing, so it is in no other call's way.
 */
export async function heldForBudget<A>(
  hold: {
    ask: (waits: boolean) => Promise<A>;
    held: (answer: A) => boolean;
    until: number;
    clock: HoldClock;
    askAgainMs?: number | undefined;
    logger: ProxyLogger;
    fields: Readonly<Record<string, unknown>>;
  },
  /** The answer that told it to wait; absent, the first is asked for here. */
  first?: A,
): Promise<{ answer: A; waited: boolean }> {
  const { ask, held, until, clock, logger, fields } = hold;
  const from = clock.now();
  let waited = false;
  let answer = first;
  for (;;) {
    if (answer === undefined || waited) {
      const waits = clock.now() < until;
      answer = await ask(waits);
      if (!waits || !held(answer)) break;
    }
    if (!waited) logger.info("Credential route waits for the budget", fields);
    waited = true;
    await clock.sleep(
      Math.max(
        0,
        Math.min(hold.askAgainMs ?? BUDGET_ASK_AGAIN_MS, until - clock.now()),
      ),
    );
    if (clock.ended()) break;
  }
  if (waited) {
    logger.info("Credential route budget wait ended", {
      ...fields,
      ended: clock.ended() ? "gone" : clock.now() < until ? "answer" : "hold",
      budget_wait_ms: Math.round(clock.now() - from),
    });
  }
  return { answer: answer as A, waited };
}
