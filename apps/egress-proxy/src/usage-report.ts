import { untilEnded } from "./credential-bodies.ts";
import type { EgressGrant } from "./credential-grant.ts";
import type { ProxyLogger } from "./logger.ts";
import { providerStatusHeaders } from "./provider-status.ts";
import type { MessagesUsage } from "./usage.ts";

// What one Messages call used goes to the API, which prices it and adds it
// to the session's cost. After the exchange, never in its way
// the worker already has its answer, and the ids come from the grant, so
// an attempt that has since lost its session is still charged for it.
export function usageSender(options: {
  url: URL;
  token: string;
  askMs: number;
  backoffMs: readonly number[];
  stopped: AbortSignal;
  logger: ProxyLogger;
}) {
  const { url, token, askMs, backoffMs, stopped, logger } = options;
  return async function sendUsage(
    grant: EgressGrant,
    exchangeId: string,
    usage: MessagesUsage,
    provider?: Response | "unsent",
    askedAgain = 0,
    firstHeaderMs?: number,
  ): Promise<void> {
    const fields = {
      ...grant.logFields,
      exchange_id: exchangeId,
      model: usage.model,
    };
    const body = JSON.stringify({
      exchange_id: exchangeId,
      ...grant.charged,
      usage,
    });
    for (let tried = 0; ; tried++) {
      let status: number | null = null;
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            ...providerStatusHeaders(provider, askedAgain, firstHeaderMs),
          },
          body,
          redirect: "error",
          signal: AbortSignal.any([AbortSignal.timeout(askMs), stopped]),
        });
        status = response.status;
        await response.body?.cancel();
      } catch {}
      if (status !== null && status >= 200 && status < 300) return;
      // A refusal is an answer about the report, and asking again would get
      // the same one; only an authorizer that could not answer is retried.
      const backoff = backoffMs[tried];
      if ((status !== null && status < 500) || backoff === undefined) {
        // The call's ledger row stays and goes on counting its reserve, so
        // the session's later calls are still judged against it.
        logger.error("Provider usage went unreported", { ...fields, status });
        return;
      }
      await untilEnded(Bun.sleep(backoff), stopped).catch(() => {});
    }
  };
}
