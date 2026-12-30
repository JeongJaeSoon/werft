import { createSessionResponseSchema } from "@werft-ai/contracts";
import type {
  AcceptSessionInput,
  AcceptSessionResult,
} from "@werft-ai/platform";
import {
  findIdempotent,
  type IdempotencyScope,
  lockIdempotencyScope,
} from "../control-shared.ts";
import type { Database } from "../queries.ts";
import type { SessionInputParticipation } from "./input-participation.ts";

/**
 * What answers or refuses a session create before anything is judged, under
 * its key's lock: the answer it already had, or its task ended or its chat
 * thread's link let go.
 */
export async function answeredCreate(
  tx: Database,
  scope: IdempotencyScope,
  input: AcceptSessionInput,
  participation: SessionInputParticipation,
): Promise<AcceptSessionResult | undefined> {
  // Before the key's lock: a give-up takes the task's turn, then the key.
  const taskEnded =
    (input.threadLinkId !== undefined &&
      (await participation.linkTaskEnded(tx, input.threadLinkId))) ||
    (input.taskTurnId !== undefined &&
      (await participation.turnTaskEnded(tx, input.taskTurnId)));
  await lockIdempotencyScope(tx, scope);
  const existing = await findIdempotent(tx, scope);
  if (existing) {
    if (existing.payloadHash !== input.payloadHash) {
      return { outcome: "conflict" };
    }
    return {
      outcome: "replayed",
      response: createSessionResponseSchema.parse(existing.result),
    };
  }
  if (
    taskEnded ||
    (input.threadLinkId !== undefined &&
      (await participation.threadLinkGone(tx, input.threadLinkId)))
  ) {
    return { outcome: "conflict" };
  }
  return undefined;
}
