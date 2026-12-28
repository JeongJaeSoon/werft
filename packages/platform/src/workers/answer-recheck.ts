import {
  type AuthorizationPolicy,
  AuthorizationUndecidedError,
} from "../access-control/index.ts";
import { judgeGiver, judgeGiverSafely } from "../action/index.ts";
import { mcpChoiceReach } from "../sessions/index.ts";
import type {
  DeliveredAnswer,
  WorkerPendingStore,
} from "../sessions/ports/pending-requests.ts";
import type { WorkerFence } from "./ports/worker-unit-of-work.ts";
import { rejected, unanswerable } from "./worker-gateway-heartbeat.ts";

const NOT_RUN =
  "The call was approved but not run: the person who approved it may no longer approve here, or that could not be confirmed.";

/** What the model is told in place of an allow that no longer stands. */
export const APPROVER_CHANGED_MESSAGE = `${NOT_RUN} It needs a new approval. Make the call again to ask for one.`;

/** For a call auto mode refused, which asks nobody when it is made again. */
export const REFUSED_CALL_APPROVER_CHANGED_MESSAGE = `${NOT_RUN} Making the same call again asks nobody.`;

/** For an allow that ended before the worker took it. */
export const ALLOW_ENDED_MESSAGE =
  "The call was approved but not run: the same call was denied after that, or the session was started over.";

/** judgeGiver, for an allow the worker holds and asks about before its call. */
export async function judgeHeldAllow(...judged: Parameters<typeof judgeGiver>) {
  try {
    return await judgeGiver(...judged);
  } catch (error) {
    // Neither yes nor no: the worker asks again rather than a person.
    if (error instanceof AuthorizationUndecidedError) {
      throw unanswerable(
        "The allow could not be checked: storage is unavailable",
        undefined,
        error.retry?.afterSeconds,
      );
    }
    throw error;
  }
}

/** Before the no goes out: a worker that hears it has it on record. */
export async function withdrawAllow(
  pending: WorkerPendingStore,
  fence: WorkerFence,
  requestId: string,
): Promise<void> {
  const written = await pending.withdrawAllowAtomic({ fence, requestId });
  if (written.outcome !== "ok") rejected(written);
}

/**
 * The answers as they may be handed to the worker, which runs an allowed call
 * at once: an allow is judged again on who gave it, and one that no longer
 * stands goes out as a denial that says so. Nothing is judged after this, for
 * the call then runs inside the worker.
 */
export function standingAnswers(
  authorization: AuthorizationPolicy | undefined,
  sessionId: string,
  answers: readonly DeliveredAnswer[],
  /** Records the policy's no on the allow of a call auto mode refused. */
  withdraw: (requestId: string) => Promise<void>,
  /** A policy that threw: the allow is denied for it, as for a no. */
  onError?: (
    error: unknown,
    answer: { sessionId: string; requestId: string },
  ) => void,
): Promise<DeliveredAnswer[]> {
  return Promise.all(
    answers.map(async (item) => {
      const { answer, allow } = item;
      if (answer.kind !== "permission" || answer.decision !== "allow") {
        return item;
      }
      if (
        authorization !== undefined &&
        allow !== undefined &&
        allow.withdrawn !== true &&
        allow.ended !== true
      ) {
        const reach = mcpChoiceReach(allow.confirm, answer.choice);
        const judged = await judgeGiverSafely(
          authorization,
          {
            sessionId,
            ownerScope: allow.ownerScope,
            allow: { requestId: answer.request_id, subject: allow.subject },
            lasting: answer.remember !== undefined || reach.lasting === true,
            ...(reach.lasting_account === undefined
              ? {}
              : { account: reach.lasting_account }),
            requestId: answer.request_id,
          },
          (error) =>
            onError?.(error, { sessionId, requestId: answer.request_id }),
        );
        if (judged === "allowed") return item;
        if (judged === "refused" && allow.refusedCall === true) {
          await withdraw(answer.request_id);
        }
      }
      return {
        ...item,
        answer: {
          kind: "permission",
          request_id: answer.request_id,
          decision: "deny",
          reason:
            allow?.ended === true
              ? ALLOW_ENDED_MESSAGE
              : allow?.refusedCall === true
                ? REFUSED_CALL_APPROVER_CHANGED_MESSAGE
                : APPROVER_CHANGED_MESSAGE,
        },
      };
    }),
  );
}
