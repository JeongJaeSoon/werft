import type {
  ListSessionAchievementsResponse,
  RejudgeSessionResponse,
  ReviewAchievementRequest,
  ReviewAchievementResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  OUTRANKED,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type { TeamActor } from "../access-control/ports/team-store.ts";
import { viewerOf } from "../sessions/index.ts";
import type { AchievementJudgmentStore } from "./achievement-judgment-store.ts";
import {
  type JudgeConnections,
  requireDecisionModel,
} from "./judge-connections.ts";

function personOf(caller: Caller, refusal: string): TeamActor {
  const userId = caller.actor?.userId;
  const workspaceId = caller.actor?.workspaceId;
  if (caller.subject.principal?.kind !== "user" || !userId || !workspaceId) {
    throw new SessionServiceError("FORBIDDEN", refusal, undefined, {
      reason_code: "role",
    });
  }
  return { principal: caller, workspaceId, userId };
}

// What each refusal an achievement store answers becomes, whichever write
// answered it.
const REFUSALS = {
  actor_inactive: OUTRANKED,
  not_found: NOT_FOUND,
};
type Refusal = keyof typeof REFUSALS;

/** Throws a refusal's error; any other outcome comes back, narrowed. */
function accepted<R extends { outcome: string }>(
  result: R,
): Exclude<R, { outcome: Refusal }> {
  if (Object.hasOwn(REFUSALS, result.outcome)) {
    throw REFUSALS[result.outcome as Refusal]();
  }
  return result as Exclude<R, { outcome: Refusal }>;
}

/**
 * A session's achievements and its latest judgment, its manual rejudge, and
 * a person's review of one achievement.
 */
export function createSessionAchievementService(deps: {
  authorization: AuthorizationPolicy;
  store: Pick<AchievementJudgmentStore, "list" | "rejudge" | "find" | "review">;
  /** Without a decision model a review and a rejudge are refused. */
  judgeConnections: Pick<JudgeConnections, "ids">;
  newId?: () => string;
}) {
  const newId = deps.newId ?? (() => crypto.randomUUID());
  return {
    async list(
      caller: Caller,
      rawSessionId: string,
    ): Promise<ListSessionAchievementsResponse> {
      const sessionId = rawSessionId.toLowerCase();
      await requirePermitted(deps.authorization, caller, "session.read", {
        kind: "session",
        id: sessionId,
      });
      const listed = await deps.store.list(
        caller.ownerId,
        sessionId,
        viewerOf(caller),
      );
      if (listed === null) {
        throw NOT_FOUND();
      }
      return listed;
    },

    /**
     * Owners, admins and the agent's admins who can read the session; a
     * person, never a key.
     */
    async review(
      caller: Caller,
      rawAchievementId: string,
      request: ReviewAchievementRequest,
    ): Promise<ReviewAchievementResponse> {
      const achievementId = rawAchievementId.toLowerCase();
      const found = await deps.store.find(caller.ownerId, achievementId);
      if (found === null) throw NOT_FOUND();
      await requirePermitted(deps.authorization, caller, "session.read", {
        kind: "session",
        id: found.sessionId,
      });
      await requirePermitted(deps.authorization, caller, "achievement.review", {
        kind: "agent",
        id: found.agentId,
      });
      const actor = personOf(
        caller,
        "Only a signed-in person reviews an achievement",
      );
      await requireDecisionModel(deps.judgeConnections);
      const receiptId = newId();
      const result = await deps.store.review({
        actor,
        achievementId,
        action: request.action,
        note: request.note ?? null,
        receiptId,
      });
      if (result.outcome === "not_reviewable") {
        throw new SessionServiceError(
          "REVISION_CONFLICT",
          request.action === "confirm"
            ? "Only an achievement that needs review can be confirmed"
            : "This achievement was already reviewed",
          undefined,
          { reason_code: "not_reviewable" },
        );
      }
      const reviewed = accepted(result);
      return { achievement: reviewed.achievement, receipt_id: receiptId };
    },

    /** Admins who can read the session; a person, never a key. */
    async rejudge(
      caller: Caller,
      rawSessionId: string,
    ): Promise<RejudgeSessionResponse> {
      const sessionId = rawSessionId.toLowerCase();
      await requirePermitted(deps.authorization, caller, "session.read", {
        kind: "session",
        id: sessionId,
      });
      await requirePermitted(
        deps.authorization,
        caller,
        "achievement_rule.manage",
        { kind: "workspace", id: caller.ownerId },
      );
      const actor = personOf(
        caller,
        "Only a signed-in person rejudges a session",
      );
      await requireDecisionModel(deps.judgeConnections);
      const receiptId = newId();
      const result = accepted(
        await deps.store.rejudge({ actor, sessionId, receiptId }),
      );
      return { judgment_id: result.judgmentId, receipt_id: receiptId };
    },
  };
}

export type SessionAchievementService = ReturnType<
  typeof createSessionAchievementService
>;
