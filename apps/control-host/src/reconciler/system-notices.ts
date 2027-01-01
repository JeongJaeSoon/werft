import type { ReconcilerLogger } from "./reconcile.ts";

/** As many a pass; the rest wait for the next. */
const A_PASS = 200;

/**
 * Lists in the console what the last days' receipts owe a notice, whether or
 * not a Slack app is there to send one, and drops the notices past their time.
 * A dry pass changes nothing.
 */
export async function runSystemNotices(input: {
  logger: ReconcilerLogger;
  dryRun: boolean;
  collect: (limit: number) => Promise<number>;
  dropOld: (limit: number) => Promise<number>;
}): Promise<void> {
  if (input.dryRun) return;
  const listed = await input.collect(A_PASS);
  const dropped = await input.dropOld(A_PASS);
  if (listed + dropped > 0) {
    input.logger.info("System notices listed", { listed, dropped });
  }
}
