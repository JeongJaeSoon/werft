import type { AllowedWrite } from "@werft-ai/platform";
import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { approvalSpends, pendingRequests } from "../schema.ts";
import { allowGiverOf, spendCallApproval } from "./approval-spends.ts";
import { isAssistantSession } from "./assistant-session.ts";
import { assistantsPerson } from "./web-addresses.ts";

/** One call a person is asked about by itself. */
export type AskedCall = AllowedWrite & {
  sessionId: string;
  attemptId: string;
  /** The only allows that count; unset, any of the call's own. */
  requestIds?: readonly string[];
};

/**
 * Whether a person allowed this very call, shown to them whole, which uses
 * the allow up: one kept for the session's later calls is none. Only its own
 * person's does for the assistant. An exchange that spent one and asks again
 * is still that one call.
 */
export async function spendAskedCall(
  tx: Database,
  { inputHash, exchangeId, ...call }: AskedCall,
): Promise<boolean> {
  const { requestIds } = call;
  if (inputHash === null || requestIds?.length === 0) return false;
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
          requestIds && inArray(pendingRequests.requestId, [...requestIds]),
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
    ((await isAssistantSession(tx, call.sessionId)) &&
      giver !== (await assistantsPerson(tx, call.sessionId)))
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
