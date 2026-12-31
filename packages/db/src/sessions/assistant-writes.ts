import type { AllowedWrite } from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { approvalSpends, pendingRequests } from "../schema.ts";
import { allowGiverOf, spendCallApproval } from "./approval-spends.ts";
import { assistantsPerson } from "./web-addresses.ts";

/** One call of the assistant's that writes where others may see it. */
export type AssistantWrite = AllowedWrite & {
  sessionId: string;
  attemptId: string;
};

/**
 * Whether the session's person allowed this very call, shown to them whole,
 * which uses the allow up: one kept for the session's later calls is none.
 * An exchange that spent one and asks again is still that one call.
 */
export async function spendAssistantWrite(
  tx: Database,
  { inputHash, exchangeId, ...call }: AssistantWrite,
): Promise<boolean> {
  if (inputHash === null) return false;
  if (exchangeId !== undefined) {
    const [before] = await tx
      .select({ requestId: approvalSpends.requestId })
      .from(approvalSpends)
      .innerJoin(
        pendingRequests,
        eq(pendingRequests.requestId, approvalSpends.requestId),
      )
      .where(
        and(
          eq(approvalSpends.sessionId, call.sessionId),
          eq(approvalSpends.exchangeId, exchangeId),
          eq(pendingRequests.tool, call.tool),
          eq(pendingRequests.inputHash, inputHash),
        ),
      );
    if (before !== undefined) return true;
  }
  const approval = await spendCallApproval(tx, {
    ...call,
    inputHash,
    // A card that masked or changed any of it has another digest.
    shownHash: inputHash,
    askedInAuto: true,
  });
  if (approval.kind !== "spent") return false;
  const giver = allowGiverOf(approval.allow.subject);
  if (
    giver === null ||
    giver !== (await assistantsPerson(tx, call.sessionId))
  ) {
    return false;
  }
  if (exchangeId !== undefined) {
    await tx
      .update(approvalSpends)
      .set({ exchangeId })
      .where(eq(approvalSpends.requestId, approval.allow.requestId));
  }
  return true;
}
