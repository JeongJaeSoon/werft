import type {
  BindingListen,
  ConversationJudgmentId,
  ConversationKind,
  ConversationTurnId,
} from "@werft-ai/contracts";
import { createConversationCalls } from "./conversation-calls.ts";
import type { ConversationCallStore } from "./ports/conversation-call-store.ts";
import type {
  FollowUpStore,
  FollowUpWake,
  FollowUpWakeInput,
  WakingInThread,
} from "./ports/follow-up-store.ts";

/** A woken turn and its permit, written where a follow-up's wake is judged. */
export type FollowUpTurnIssue = (
  input: Pick<
    FollowUpWakeInput,
    "attempt" | "block" | "asker" | "sharing" | "claimMs"
  > & {
    followUp: WakingInThread;
    turnId: ConversationTurnId;
    releaseId: string | null;
    connectionId: string;
    model: string;
    maxTokens: number;
    maxRequestBytes: number;
    ttlMs: number;
  },
) => Promise<
  | {
      outcome: "issued";
      /** Sent as the API key of each of the turn's calls. */
      token: string;
      /** The turn to queue: one its writer left unqueued, when taken over. */
      turnId: ConversationTurnId;
      expiresAt: Date;
      place: ConversationKind;
      listen: BindingListen;
    }
  | Exclude<FollowUpWake, { outcome: "issued" }>
  // Its connection is gone or its model off the connection's list: not judged.
  | { outcome: "unavailable" }
>;

/**
 * Issues a woken turn's permit the way an agent's unasked turn's is: the
 * same token, kept by its hash, for the same connection and model check.
 * What that issue writes is the wake instead, judged and written under the
 * follow-up's locks, which read the agent's team, the channel and the posts
 * for themselves.
 */
export function followUpTurnIssues(deps: {
  followUps: Pick<FollowUpStore, "wakeAtomic">;
  /** The calls' store; its unasked turn's write is not used. */
  calls: ConversationCallStore;
  catalog: Parameters<typeof createConversationCalls>[0]["catalog"];
}): FollowUpTurnIssue {
  return async ({
    followUp,
    attempt,
    block,
    asker,
    sharing,
    claimMs,
    ...turn
  }) => {
    const asked: { woke?: FollowUpWake } = {};
    const issued = await createConversationCalls({
      store: {
        ...deps.calls,
        async issueUnsolicitedTurnAtomic(write) {
          const woke = await deps.followUps.wakeAtomic({
            id: followUp.id,
            workspaceId: followUp.workspaceId,
            attempt,
            block,
            asker,
            sharing,
            claimMs,
            late: false,
            dryRun: false,
            turn: {
              turnId: write.turnId,
              tokenHash: write.tokenHash,
              releaseId: write.releaseId,
              connectionId: write.connectionId,
              path: write.path,
              model: write.model,
              maxTokens: write.maxTokens,
              maxRequestBytes: write.maxRequestBytes,
              callKey: write.callKey,
              ttlMs: write.ttlMs,
            },
          });
          asked.woke = woke;
          // Anything but a wake is read from the wake's answer, not this one.
          return woke.outcome === "issued"
            ? {
                outcome: "issued",
                expiresAt: woke.expiresAt,
                place: woke.place,
                listen: woke.listen,
              }
            : { outcome: "duplicate" };
        },
      },
      catalog: deps.catalog,
    }).issueUnsolicitedTurn({
      ...turn,
      workspaceId: followUp.workspaceId,
      agentId: followUp.agentId,
      conversationId: followUp.conversationId,
      topicId: followUp.topicId,
      // No judgment stands behind a follow-up, and the wake reads its team,
      // channel and posts under its own locks: nothing reads these.
      judgmentId: "" as ConversationJudgmentId,
      teamId: "",
      channelId: "",
      sources: [],
    });
    if (issued.outcome === "unavailable") return { outcome: "unavailable" };
    const { woke } = asked;
    if (woke === undefined) throw new Error("a follow-up's wake was not asked");
    if (woke.outcome !== "issued") return woke;
    if (issued.outcome !== "issued") {
      throw new Error(
        `a woken turn's permit was not issued: ${issued.outcome}`,
      );
    }
    return {
      outcome: "issued",
      token: issued.token,
      turnId: woke.turnId,
      expiresAt: woke.expiresAt,
      place: woke.place,
      listen: woke.listen,
    };
  };
}
