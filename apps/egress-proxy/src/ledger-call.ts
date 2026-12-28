import { type OutageWait, throughOutage } from "./authorizer-outage.ts";
import { budgetRefusalLog } from "./authorizer-refusals.ts";
import { heldForBudget } from "./budget-hold.ts";
import { HELD_PURPOSES, NOT_DECIDED } from "./credential-constants.ts";
import {
  type EgressGrant,
  grantedFor,
  type LedgerCall,
  type Regranted,
} from "./credential-grant.ts";
import type { createCredentialReplies } from "./credential-replies.ts";
import type { createExchangeLedger } from "./exchange-ledger.ts";
import type { ProxyLogger } from "./logger.ts";
import type { HoldClock } from "./provider-line-hold.ts";
import type { EgressPurpose } from "./purposes.ts";
import { requestEstimate } from "./usage.ts";
import { type GrantRefusal, grantedCall } from "./web-search.ts";

type Replies = ReturnType<typeof createCredentialReplies>;
type Ledger = ReturnType<typeof createExchangeLedger>;

/**
 * What a grant makes of the call it is for: refused, the bytes to send
 * instead, or null when it goes on as it came.
 */
export function heldToGrant(deps: {
  logger: ProxyLogger;
  reply: Replies["reply"];
  reportDenial:
    | ((denial: NonNullable<GrantRefusal["denial"]>) => void)
    | undefined;
}) {
  const { logger, reply, reportDenial } = deps;
  return async function heldTo(
    grant: EgressGrant,
    exchangeId: string,
    route: { path: string; search: string; purpose: EgressPurpose },
    whole: Promise<unknown> | null,
    token: string,
    encoding: string | null,
  ): Promise<Response | Uint8Array | null> {
    // A judgment's grant charges no session, and a session's no judgment:
    // either on the other's route is an authorizer fault. A reserved call's
    // is for the provider route alone.
    if (!grantedFor(grant, route.purpose)) {
      logger.error("Egress authorizer granted for another route", {
        purpose: route.purpose,
        exchange_id: exchangeId,
      });
      return reply(503, NOT_DECIDED, route.purpose);
    }
    const held = await grantedCall(grant, route, whole, token, encoding);
    if (held === null || held instanceof Uint8Array) return held;
    logger.warn(held.because, { ...held.fields, exchange_id: exchangeId });
    if (held.denial) reportDenial?.(held.denial);
    return reply(403, held.reply, route.purpose);
  };
}

/** One billed provider call's entry in the exchange ledger, as it goes. */
export function ledgerCall(call: {
  /** The exchange as it is now: one asked for again is a new one. */
  exchangeId: () => string;
  grant: EgressGrant;
  purpose: EgressPurpose;
  open: Ledger["open"];
  tell: Ledger["tell"];
  replies: Pick<Replies, "reply" | "retryLater" | "budgetExceededReply">;
  hold: {
    clock: HoldClock;
    askAgainMs: number | undefined;
    logger: ProxyLogger;
  };
  /** How the open waits for an API that does not answer it. */
  outage: OutageWait;
  waitEndsAt: () => number;
  fields: () => Record<string, unknown>;
  opened: () => void;
  /** The grant a call that waited goes on, or its refusal. */
  regranted: () => Promise<Response | Regranted>;
}): LedgerCall {
  const { grant, purpose, tell: toLedger, replies, hold } = call;
  // The open's body, once sent: a release repeats it.
  let entry: { exchange_id: string } | null = null;
  const entered = () =>
    entry?.exchange_id === call.exchangeId() ? entry : null;
  return {
    async open(sent, signal) {
      const exchangeId = call.exchangeId();
      const asked = {
        exchange_id: exchangeId,
        ...grant.charged,
        reserve: requestEstimate(sent),
      };
      entry = asked;
      // A session's grant for one request is its title call's.
      const title = grant.requestLimits !== undefined;
      let waitedForBudget = false;
      const { answer, waited } = await throughOutage(
        async () => {
          const held = await heldForBudget({
            ...hold,
            ask: (waits) => call.open(asked, signal, { title, waits }),
            held: (said) => said === "held",
            // A title's grant is given once: after a wait there is none to go on.
            until: title ? 0 : call.waitEndsAt(),
            fields: call.fields(),
          });
          waitedForBudget ||= held.waited;
          return held.answer;
        },
        (said) => said === "unanswered" && !title && HELD_PURPOSES.has(purpose),
        call.outage,
      );
      if (answer === "open") {
        call.opened();
        if (!waited && !waitedForBudget) return null;
        const now = await call.regranted();
        if (now instanceof Response) toLedger({ op: "release", ...asked });
        return now;
      }
      if (answer === "held") {
        // Its caller hung up while it waited: nothing was opened.
        entry = null;
        return replies.retryLater(purpose, "the call ended");
      }
      if (typeof answer === "object") {
        const session = grant.logFields.session_id ?? null;
        hold.logger.warn(...budgetRefusalLog(answer, session, exchangeId));
        return replies.budgetExceededReply();
      }
      // The API may have opened it and lost only its answer.
      toLedger({ op: "release", ...asked });
      return replies.reply(
        503,
        "the usage ledger could not open the call; retry in a few seconds",
        purpose,
      );
    },
    release(answer, kept) {
      const told = entered();
      if (told) toLedger({ op: "release", ...told }, answer, kept);
    },
    cut: async () => {
      const told = entered();
      return told && toLedger({ op: "cut", ...told });
    },
  };
}
