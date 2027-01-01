import {
  type PendingRequestKind,
  pendingQuestionSchema,
  questionAnswerMismatch,
} from "@werft-ai/contracts";
import {
  ANSWER_APPROVES,
  type AnswerRequestInput,
  approvalForMembers,
  mcpChoiceMismatch,
  mcpConfirmOf,
} from "@werft-ai/platform";
import { guestsAlone } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import type { PersonKind } from "../schema-shared.ts";
import { requestAskedOnlyBy } from "./attempt-requesters.ts";

export const NOTE_NOT_ACCEPTED =
  "An allow takes no reason: allow without one, or deny with the reason";

/** Why the answer does not fit the stored request; null when it does. */
export function answerMismatch(
  payload: {
    kind: string;
    classifier?: unknown;
    remember_offer?: unknown;
    questions?: unknown;
    confirm?: unknown;
  },
  answer: AnswerRequestInput["answer"],
): string | null {
  if (payload.kind !== answer.kind) {
    return `A ${answer.kind} answer cannot settle a ${payload.kind} request`;
  }
  if (answer.kind === "permission") {
    // Its allow is for one more call; nothing makes it last the session.
    if (answer.remember !== undefined && payload.classifier !== undefined) {
      return "A call auto mode refused is allowed once, never for the session";
    }
    // Nothing offered, nothing to keep: the worker would drop it, and the
    // person would believe a rule exists that does not.
    if (answer.remember !== undefined && payload.remember_offer === undefined) {
      return "This request offered nothing to allow for the session";
    }
    // The model would take an allow's words as an instruction from whoever
    // answered, so none are carried, whatever the worker says it takes.
    if (answer.decision === "allow" && answer.reason !== undefined) {
      return NOTE_NOT_ACCEPTED;
    }
    const confirm = mcpConfirmOf(payload);
    // A denial carries the server nothing, so it names no option of its.
    return mcpChoiceMismatch(
      answer.decision === "allow" ? confirm : undefined,
      answer.choice,
    );
  }
  const questions = pendingQuestionSchema.array().parse(payload.questions);
  return questionAnswerMismatch(questions, answer.answers);
}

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
    return (await approvalForMembers(
      { externalUserId: answerer.userId ?? "" },
      {
        lasting: request.lasting,
        guestsAlone: () => guestsAlone(tx, ownerId, sessionId),
      },
    ))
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
