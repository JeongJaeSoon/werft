import type { WaitWakesApplied } from "@werft-ai/db";
import { WAITS } from "@werft-ai/platform";
import type { ReconcilerLogger } from "./reconcile.ts";

/** Wakes the waits whose thing happened, unless waits are off. */
export async function runWaitWakePass(input: {
  logger: ReconcilerLogger;
  dryRun: boolean;
  wake: (
    onError: (waitId: string, error: unknown) => void,
  ) => Promise<WaitWakesApplied>;
  waits?: typeof WAITS;
}): Promise<void> {
  if (input.dryRun || (input.waits ?? WAITS) === "off") return;
  const applied = await input.wake((waitId, error) =>
    input.logger.warn("Wait not judged", {
      wait_id: waitId,
      error: String(error),
    }),
  );
  if (Object.values(applied).some((count) => count > 0)) {
    input.logger.info("Waits judged", applied);
  }
}
