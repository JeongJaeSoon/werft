import type { ReceiptOperation, ReceiptRead } from "@werft-ai/contracts";

// Of a whole agent's memory, so of folders its reader may not see too: with
// the files they do see, the number would tell how many they do not.
const COUNTING: ReadonlySet<string> = new Set<ReceiptOperation>([
  "delete_agent",
  "delete_memory_again",
]);

export const countsAllMemory = (receipt: ReceiptRead): boolean =>
  COUNTING.has(receipt.operation);

/** The receipt without how many files there were, alike whether there were any. */
export function withoutMemoryCount(receipt: ReceiptRead): ReceiptRead {
  if (typeof receipt.result !== "object" || receipt.result === null) {
    return receipt;
  }
  const { memory_files: _count, ...rest } = receipt.result as Record<
    string,
    unknown
  >;
  return { ...receipt, result: rest };
}
