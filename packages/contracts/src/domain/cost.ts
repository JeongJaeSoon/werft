import { z } from "zod";

/** Money is stored as numeric and travels as a decimal string, never a float. */
export const costUsdSchema = z.string().regex(/^\d+(\.\d+)?$/);

/**
 * A USD amount in a notice, as the console's figures show it: two decimals,
 * and an amount under half a cent not read as nothing.
 */
export function noticeUsd(costUsd: number): string {
  if (!(Number.isFinite(costUsd) && costUsd >= 0)) {
    throw new RangeError(`cost must be a finite amount >= 0: ${costUsd}`);
  }
  return costUsd > 0 && costUsd < 0.005
    ? "<$0.01"
    : `$${costUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
