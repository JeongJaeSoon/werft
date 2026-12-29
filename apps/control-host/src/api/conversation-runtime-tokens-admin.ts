import type {
  ConversationRuntimeTokens,
  ConversationRuntimeTokenView,
  DeleteConversationRuntimeTokenResponse,
  RevokeConversationRuntimeTokenResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  type ConversationRuntimeEnrollmentService,
  type ConversationRuntimeTokenRecord,
  type ConversationRuntimeTokenStore,
  hasRuntimeEnded,
  isRuntimeAlive,
  PERSON_TURN_TAKE_MS,
  requireSignInAdmin,
  SessionServiceError,
} from "@werft-ai/platform";

/** A token as the owner routes show it. */
function conversationRuntimeTokenView(
  token: ConversationRuntimeTokenRecord,
  heldTurns: number,
  now = new Date(),
): ConversationRuntimeTokenView {
  return {
    id: token.id,
    seat: token.seat,
    origin: token.origin,
    enrolled_via: token.enrolledVia,
    pod_uid: token.podUid,
    runtime_id: token.runtimeId,
    created_at: token.createdAt.toISOString(),
    first_used_at: token.firstUsedAt?.toISOString() ?? null,
    turns_at_once: token.turnsAtOnce,
    reported_at: token.reportedAt?.toISOString() ?? null,
    revoked_at: token.revokedAt?.toISOString() ?? null,
    revoke_reason: token.revokeReason,
    held_turns: heldTurns,
    responding: isRuntimeAlive(token, heldTurns, now),
  };
}

/**
 * Every token that opens the api, and those taken back whose runtime did not
 * end as it should have, with the turns each holds now.
 */
export async function conversationRuntimeTokenViews(deps: {
  tokens: Pick<ConversationRuntimeTokenStore, "list">;
  held: () => Promise<Map<string, number>>;
  now?: (() => Date) | undefined;
}): Promise<ConversationRuntimeTokenView[]> {
  const [tokens, held] = await Promise.all([deps.tokens.list(), deps.held()]);
  const now = deps.now?.() ?? new Date();
  return tokens.flatMap((token) => {
    const heldTurns = held.get(token.id) ?? 0;
    return hasRuntimeEnded(token, heldTurns)
      ? []
      : [conversationRuntimeTokenView(token, heldTurns, now)];
  });
}

/** The owners' view of the conversation runtimes' tokens, revoking one and forgetting one. */
export function createConversationRuntimeTokensAdmin(deps: {
  authorization: AuthorizationPolicy;
  tokens: Pick<ConversationRuntimeTokenStore, "list" | "remove">;
  enrollment: Pick<ConversationRuntimeEnrollmentService, "revokeByAdmin">;
  /** How many turns each token holds now. */
  held: () => Promise<Map<string, number>>;
  /** How many runtimes are there now. */
  live: () => Promise<{ runtimes: number }>;
  /** The last ask of any runtime, a forgotten one's included. */
  lastReport: () => Promise<{ reportedAt: Date } | null>;
  answeringAgents: (
    workspaceId: string,
  ) => Promise<{ id: string; name: string }[]>;
  now?: () => Date;
}) {
  async function unanswered(workspaceId: string) {
    if ((await deps.live()).runtimes > 0) return undefined;
    const since = (await deps.lastReport())?.reportedAt ?? null;
    const now = deps.now?.() ?? new Date();
    if (since !== null && now.getTime() - since.getTime() < PERSON_TURN_TAKE_MS)
      return undefined;
    const agents = await deps.answeringAgents(workspaceId);
    if (agents.length === 0) return undefined;
    return { since: since?.toISOString() ?? null, agents };
  }

  return {
    async list(caller: Caller): Promise<ConversationRuntimeTokens> {
      const { workspaceId } = await requireSignInAdmin(
        deps.authorization,
        caller,
      );
      const silent = await unanswered(workspaceId);
      return {
        tokens: await conversationRuntimeTokenViews(deps),
        ...(silent === undefined ? {} : { unanswered: silent }),
      };
    },

    async revoke(
      caller: Caller,
      id: string,
    ): Promise<RevokeConversationRuntimeTokenResponse> {
      const audit = await requireSignInAdmin(deps.authorization, caller);
      const revoked = await deps.enrollment.revokeByAdmin({ id, audit });
      if (revoked === null) {
        throw new SessionServiceError(
          "NOT_FOUND",
          "No live conversation runtime token has this id",
        );
      }
      return {
        // Its turns ended with it.
        token: conversationRuntimeTokenView(revoked.token, 0),
        ended_turn_ids: [...revoked.endedTurnIds],
        receipt_id: audit.receiptId,
      };
    },

    async remove(
      caller: Caller,
      id: string,
    ): Promise<DeleteConversationRuntimeTokenResponse> {
      const audit = await requireSignInAdmin(deps.authorization, caller);
      const removed = await deps.tokens.remove({ id, audit });
      switch (removed.outcome) {
        case "removed":
          return { receipt_id: audit.receiptId };
        case "unknown":
          throw new SessionServiceError(
            "NOT_FOUND",
            "No conversation runtime token has this id",
          );
        case "live":
          throw new SessionServiceError(
            "REQUEST_STALE",
            "The token is live: revoke it first",
            undefined,
            { reason_code: "runtime_token_live" },
          );
        case "holds_turns":
          throw new SessionServiceError(
            "REQUEST_STALE",
            "A turn leased under the token has not ended yet",
            undefined,
            { reason_code: "runtime_token_holds_turns" },
          );
      }
    },
  };
}

export type ConversationRuntimeTokensAdmin = ReturnType<
  typeof createConversationRuntimeTokensAdmin
>;
