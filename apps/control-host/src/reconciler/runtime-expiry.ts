import type { ConversationRuntimeTokenStore } from "@werft-ai/platform";
import type { ReconcilerLogger } from "./reconcile.ts";

/** How long a Kubernetes runtime may stay silent before its enrolment goes. */
export const RUNTIME_SILENT_FORGET_MS = 24 * 60 * 60_000;

/**
 * Removes the enrolments of Kubernetes runtimes that are gone: a Pod replaced
 * by a rollout never asks again. A dry pass changes nothing.
 */
export async function runRuntimeExpiry(input: {
  logger: ReconcilerLogger;
  dryRun: boolean;
  store: Pick<ConversationRuntimeTokenStore, "forgetSilent">;
  now?: Date;
}): Promise<number> {
  if (input.dryRun) return 0;
  const now = input.now ?? new Date();
  const gone = await input.store.forgetSilent(
    new Date(now.getTime() - RUNTIME_SILENT_FORGET_MS),
  );
  if (gone.length > 0) {
    input.logger.info("Silent conversation runtimes removed", {
      seats: gone.map((token) => token.seat),
    });
  }
  return gone.length;
}
