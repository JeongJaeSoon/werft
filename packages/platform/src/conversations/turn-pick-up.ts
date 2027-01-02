import type {
  ConversationRuntimeId,
  ConversationRuntimeTurn,
  ConversationTurnId,
} from "@werft-ai/contracts";
import type { ConversationTurnQueue } from "../ports/conversation-turn-queue.ts";
import type { ConversationRuntimeToken } from "./ports/runtime-token-store.ts";
import type { RequesterRefusal } from "./web-inputs.ts";

/** Why a message queued is not answered as its runtime picks it up. */
export type TurnPickUpRefusal =
  | RequesterRefusal
  | "agent_inactive"
  | "channel_stopped"
  | "rollout_off";

/**
 * Decides who asked, the agent and the channel of a turn as a new message of
 * theirs there would be decided now; null when it may run, and for a turn that
 * answers no message of a person's.
 */
export type TurnPickUpCheck = (
  turnId: ConversationTurnId,
) => Promise<TurnPickUpRefusal | null>;

/**
 * Ends the turn just leased when it may not run now, and says whether it did.
 * A check that fails refuses too. The refusal stays on the turn as its detail,
 * and the turn ends as one its engine failed: what follows an ended turn checks
 * who asked again, and only then tries it again, tells them, or lets it go.
 */
export async function endedAtPickUp(
  deps: {
    queue: Pick<ConversationTurnQueue, "report">;
    pickUpCheck?: TurnPickUpCheck;
    logger?: {
      info(message: string, fields?: Record<string, unknown>): void;
    };
  },
  leased: ConversationRuntimeTurn,
  by: {
    runtimeId: ConversationRuntimeId;
    token?: ConversationRuntimeToken;
    now: () => Date;
  },
): Promise<boolean> {
  if (deps.pickUpCheck === undefined) return false;
  const fields = { conversation_turn_id: leased.turn_id };
  const refusal = await deps
    .pickUpCheck(leased.turn_id)
    .catch((error: unknown) => {
      deps.logger?.info("Conversation turn could not be checked", {
        ...fields,
        error_name: error instanceof Error ? error.name : "UnknownError",
      });
      return "requester_unconfirmed" as const;
    });
  if (refusal === null) return false;
  await deps.queue.report({
    runtimeId: by.runtimeId,
    ...(by.token === undefined ? {} : { token: by.token }),
    turnId: leased.turn_id,
    leaseId: leased.lease_id,
    result: { outcome: "failed", reason: "engine_failed", detail: refusal },
    now: by.now(),
  });
  deps.logger?.info("Conversation turn ended before its runtime had it", {
    ...fields,
    reason: refusal,
  });
  return true;
}
