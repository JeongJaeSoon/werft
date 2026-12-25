import type { ReconcilerLogger } from "./reconcile.ts";

/** Settles what sessions people ended were doing outside, and tells whose it was. */
export async function runSessionEndingPass(input: {
  logger: ReconcilerLogger;
  dryRun: boolean;
  settle: (
    onError: (receiptId: string, error: unknown) => void,
  ) => Promise<number>;
}): Promise<void> {
  if (input.dryRun) return;
  const told = await input.settle((receiptId, error) =>
    input.logger.warn("Session ending not settled", {
      receipt_id: receiptId,
      error: String(error),
    }),
  );
  if (told > 0) {
    input.logger.info("Unconfirmed work of ended sessions told", {
      sessions: told,
    });
  }
}
