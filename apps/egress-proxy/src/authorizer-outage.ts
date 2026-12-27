import { budgetHeld, stillForBudget } from "./budget-hold.ts";
import {
  type Answer,
  DEFAULT_UNDECIDED_BACKOFF_MS,
  decidedWithin,
  type HoldClock,
} from "./provider-line-hold.ts";
import type { EgressProxyOptions } from "./proxy-options.ts";

/**
 * How long a request waits for an authorizer that gives no answer (one being
 * replaced) or cannot decide, asked again meanwhile. As long as the lease a
 * worker is left with while the API restarts (RESTART_LEASE_TTL_MS): past it
 * the engine that sent the request is being stopped anyway. Nothing goes
 * upstream while it waits, and each ask is judged afresh.
 */
export const AUTHORIZER_HOLD_MS = 75_000;
/**
 * An asker not left without an answer for this long begins another outage
 * with its next one. Above one ask's own limit and the wait before it.
 */
const SAME_OUTAGE_MS = 30_000;

/**
 * The outages askers are in, so that one waits its hold out once: a request
 * its client sends again after the hold was spent does not start another.
 */
export function createOutages(
  holdMs: number = AUTHORIZER_HOLD_MS,
  now: () => number = () => performance.now(),
) {
  const met = new Map<string, { since: number; last: number }>();
  return {
    /**
     * A request first asked for at `from` got no answer: what is left of its
     * asker's hold, never counted from later than `from`, so a request alone
     * without an answer ends too.
     */
    unanswered(asker: string, from: number): number {
      const at = now();
      for (const [other, { last }] of met) {
        if (at - last > SAME_OUTAGE_MS) met.delete(other);
      }
      const since = Math.min(met.get(asker)?.since ?? from, from);
      met.set(asker, { since, last: at });
      return holdMs - (at - since);
    },
    answered(asker: string): void {
      met.delete(asker);
    },
  };
}

/** Whose hold a wait counts against, and how it waits. */
export type OutageWait = {
  outages: ReturnType<typeof createOutages>;
  asker: string;
  backoffMs: readonly number[];
  /** Resolves early once the request is over. */
  sleep: (ms: number) => Promise<unknown>;
  ended: () => boolean;
};

const marked = (answer: unknown): boolean =>
  typeof answer === "object" && answer !== null && "unanswered" in answer;

/**
 * {@link throughOutage} for one request, its wait given. An answer marked
 * `unanswered` is none unless the caller says how to tell.
 */
export type HeldWhile = <A>(
  ask: () => Promise<A>,
  unanswered?: (answer: A) => boolean,
) => Promise<A>;

/**
 * Asks about one credential request, and holds it while no answer comes, a
 * restarting API's place taken meanwhile: a word to wait is an answer.
 */
export function createDecided(
  outage: OutageWait & HoldClock,
  /** Whether the request is held at all, or handed its first answer. */
  holds: boolean,
  holding: () => void,
) {
  const { outages, asker } = outage;
  const noAnswer = (answer: Answer) =>
    stillForBudget(answer) && !budgetHeld(answer);
  return async <A extends Answer>(
    asking: (withinMs?: number) => Promise<A>,
  ): Promise<A> => {
    const from = outage.now();
    let ms = 0;
    const told = async (withinMs?: number) => {
      const answer = await asking(withinMs);
      if (noAnswer(answer)) ms = outages.unanswered(asker, from);
      else outages.answered(asker);
      return answer;
    };
    const first = await told();
    if (!holds || !noAnswer(first)) return first;
    holding();
    const { backoffMs } = outage;
    return decidedWithin(told, { ms, backoffMs }, outage, first);
  };
}

/** The forward proxy's holds, counted by the client that asks. */
export function createClientHolds(hold: EgressProxyOptions["undecidedHold"]) {
  const outages = createOutages(hold?.ms);
  const backoffMs = hold?.backoffMs ?? DEFAULT_UNDECIDED_BACKOFF_MS;
  /** `again` runs after each ask without an answer, before the next. */
  return (asker: string, ended: () => boolean, again: () => void): HeldWhile =>
    async <A>(
      ask: () => Promise<A>,
      unanswered: (answer: A) => boolean = marked,
    ) => {
      const none = (answer: A) => {
        if (!unanswered(answer)) return false;
        again();
        return true;
      };
      const wait = { outages, asker, backoffMs, sleep: Bun.sleep, ended };
      return (await throughOutage(ask, none, wait)).answer;
    };
}

/**
 * Asks, and while no answer comes asks again until one does, the asker's
 * hold is spent or `ended` says its request is over; the last answer then.
 */
export async function throughOutage<A>(
  ask: () => Promise<A>,
  unanswered: (answer: A) => boolean,
  { outages, asker, backoffMs, sleep, ended }: OutageWait,
): Promise<{ answer: A; waited: boolean }> {
  const from = performance.now();
  for (let asked = 0; ; asked += 1) {
    const answer = await ask();
    const waited = asked > 0;
    if (!unanswered(answer)) {
      outages.answered(asker);
      return { answer, waited };
    }
    const left = outages.unanswered(asker, from);
    const backoff = backoffMs[Math.min(asked, backoffMs.length - 1)] ?? 0;
    if (ended() || left <= 0) return { answer, waited };
    await sleep(Math.min(backoff, left));
    if (ended()) return { answer, waited };
  }
}
