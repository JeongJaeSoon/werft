import { isBudgetRefusal } from "./authorizer-refusals.ts";
import { budgetWaitHeader } from "./budget-hold.ts";
import { LEDGER_TIMEOUT_MS } from "./credential-constants.ts";
import type { ProxyLogger } from "./logger.ts";
import { refusalOf } from "./provider-line-hold.ts";
import { providerStatusHeaders } from "./provider-status.ts";

/** The API's ledger of billed calls, as this proxy asks and tells it. */
export function createExchangeLedger(
  authorizer: { url: string; token: string },
  logger: ProxyLogger,
) {
  const exchangesUrl = new URL("/exchanges", authorizer.url);
  const asProxy = {
    authorization: `Bearer ${authorizer.token}`,
    "content-type": "application/json",
  };

  // A billed call's open in the exchange ledger: "open" lets it go upstream, "held" tells one that `waits` that other calls
  // hold its budget, a budget's refusal comes back as its body, no answer or a 5xx is "unanswered", and anything else, an older API's 404
  // included, is "failed". The same open again opens the call once.
  async function open(
    body: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
    { title, waits }: { title: boolean; waits: boolean },
  ): Promise<"open" | "held" | "unanswered" | "failed" | object> {
    try {
      const response = await fetch(exchangesUrl, {
        method: "POST",
        headers: {
          ...asProxy,
          // The API holds a title call on the account of the session's first
          // turn, not the running one's; one before this header ignores it.
          ...(title ? { "x-werft-exchange-call": "title" } : {}),
          ...budgetWaitHeader(waits),
        },
        body: JSON.stringify({ op: "open", ...body }),
        redirect: "error",
        signal: AbortSignal.any([
          AbortSignal.timeout(LEDGER_TIMEOUT_MS),
          signal,
        ]),
      });
      const answer = refusalOf(await response.json().catch(() => null));
      const state =
        typeof answer === "object" && answer !== null
          ? (answer as { state?: unknown }).state
          : undefined;
      if (
        response.status === 201 ||
        (response.status === 200 && state === "open")
      ) {
        return "open";
      }
      if (waits && response.status === 200 && state === "held") return "held";
      if (response.status === 403 && isBudgetRefusal(answer)) return answer;
      logger.warn("Exchange ledger did not open the call", {
        status: response.status,
        state: typeof state === "string" ? state : null,
      });
      return response.status >= 500 ? "unanswered" : "failed";
    } catch (error) {
      logger.warn("Exchange ledger unreachable", {
        error: error instanceof Error ? error.name : "error",
      });
      return "unanswered";
    }
  }

  // Never rejects; only a cut waits for it. A lost release keeps the row counted.
  async function tell(body: object, provider?: Response, kept = 0) {
    try {
      const response = await fetch(exchangesUrl, {
        method: "POST",
        headers: { ...asProxy, ...providerStatusHeaders(provider, kept) },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(LEDGER_TIMEOUT_MS),
      });
      await response.body?.cancel();
    } catch {}
  }

  return { open, tell };
}
