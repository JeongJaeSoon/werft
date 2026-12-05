import type { ExtensionBundleStore } from "@werft-ai/platform";
import type { Database } from "../../queries.ts";
import { writeFailedReceipt } from "../../succeeded-receipt.ts";

/**
 * What the gate refused of an upload or of its approval, as a failed receipt:
 * the rules and the files they matched, never a value.
 */
export function recordSkillRefusal(
  db: Database,
  input: Parameters<ExtensionBundleStore["recordRefusal"]>[0],
): Promise<void> {
  return db.transaction((tx) =>
    writeFailedReceipt(tx, input.principal, {
      id: input.receiptId,
      operation: input.operation,
      resource: { kind: "skill", id: input.name },
      workspaceId: input.workspaceId,
      result: {
        name: input.name,
        bundle_id: input.bundleId,
        blocks: input.blocks.map(({ rule, paths }) => ({ rule, paths })),
      },
      error: {
        code: "BAD_REQUEST",
        message: "The skill did not pass the checks",
      },
    }),
  );
}
