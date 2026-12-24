import type { PendingRequestKind } from "@werft-ai/contracts";
import { ANSWER_APPROVES } from "@werft-ai/platform";
import { guestsAlone } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import type { PersonKind } from "../schema-shared.ts";
import { requestAskedOnlyBy } from "./attempt-requesters.ts";

/**
 * Why one who is no member may not give this answer, as the policy judged just
 * before, over the turns there are under the session row; null when they may.
 */
export async function answerRefusal(
  tx: Database,
  answerer: { kind: PersonKind; userId: string | null },
  request: {
    ownerId: string;
    sessionId: string;
    requestId: string;
    kind: string;
    /** The answer allows more than the one call. */
    lasting: boolean;
  },
): Promise<"member_approval_only" | "role" | null> {
  if (answerer.kind === "member") return null;
  const { ownerId, sessionId, requestId } = request;
  if (ANSWER_APPROVES[request.kind as PendingRequestKind] !== false) {
    return request.lasting || !(await guestsAlone(tx, ownerId, sessionId))
      ? "member_approval_only"
      : null;
  }
  return answerer.kind === "external" &&
    !(await requestAskedOnlyBy(
      tx,
      ownerId,
      sessionId,
      requestId,
      answerer.userId ?? "",
    ))
    ? "role"
    : null;
}
