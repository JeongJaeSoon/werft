import type { BootstrapClaimResponse } from "@werft-ai/contracts";
import type { WorkerGatewayClient } from "@werft-ai/runtime-core";
import { claimScope } from "./checkpoint.ts";
import type { WorkerLogger } from "./console-logger.ts";
import { messageOf } from "./message-of.ts";

/**
 * How long a restore fetches history before people are told. A repository of
 * some 20,000 commits and 150 MB came whole in 8 seconds from GitHub, one of
 * 750 MB in 39.
 */
export const HISTORY_FETCH_TOLD_MS = 10_000;

/**
 * Runs a restore's fetches, telling the server once one has lasted
 * `HISTORY_FETCH_TOLD_MS` and again when it stopped, fetched or not. What the
 * server answers holds nothing up: an older one knows no such call.
 */
export function longHistoryFetch(options: {
  gateway: Pick<WorkerGatewayClient, "historyFetch">;
  claim: BootstrapClaimResponse;
  logger: WorkerLogger;
  afterMs: number | undefined;
}): <T>(fetching: () => Promise<T>) => Promise<T> {
  const { claim, gateway, logger } = options;
  let told = Promise.resolve();
  const tell = (fetching: boolean) => {
    // One after the other, so the end is never overtaken by the start.
    told = told.then(async () => {
      try {
        await gateway.historyFetch?.({ ...claimScope(claim), fetching });
      } catch (error) {
        logger.warn("worker.checkpoint.history_fetch_untold", {
          fetching,
          reason: messageOf(error),
        });
      }
    });
  };
  return async (fetching) => {
    let long = false;
    const timer = setTimeout(() => {
      long = true;
      tell(true);
    }, options.afterMs ?? HISTORY_FETCH_TOLD_MS);
    try {
      return await fetching();
    } finally {
      clearTimeout(timer);
      if (long) tell(false);
    }
  };
}
