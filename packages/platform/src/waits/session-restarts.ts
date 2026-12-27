import { randomUUID } from "node:crypto";
import type { SessionId, WorkspaceId } from "@werft-ai/contracts";
import type {
  ListSessionRestartsResponse,
  RearmSessionWaitRequest,
  RearmSessionWaitResponse,
} from "@werft-ai/contracts/watches-api";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  consoleSessionRequired,
  consoleUserOf,
  NOT_FOUND,
  requirePermitted,
  SESSION_VIEW_ONLY,
  SessionServiceError,
  wouldAllow,
} from "../access-control/index.ts";
import type {
  RestartedItem,
  SessionRestartStore,
} from "./ports/session-restart-store.ts";

const itemOf = ({ until, ...item }: RestartedItem) => {
  const base = { id: item.id, until: until.toISOString(), block: item.block };
  return item.type === "follow_up"
    ? { ...base, type: item.type }
    : {
        ...base,
        type: item.type,
        target: {
          kind: item.target.kind,
          repository: item.target.repository,
          pull_request_number: item.target.pullRequestNumber,
          commit_sha: item.target.commitSha,
          branch: item.target.branch,
        },
      };
};

/**
 * Where a session was started over and what that ended, for whoever reads the
 * session; arming one of those again is for a person who may write in it.
 */
export function createSessionRestartService({
  authorization,
  restarts,
}: {
  authorization: AuthorizationPolicy;
  restarts: SessionRestartStore;
}) {
  return {
    async list(
      caller: Caller,
      sessionId: SessionId,
    ): Promise<ListSessionRestartsResponse> {
      await requirePermitted(authorization, caller, "session.read", {
        kind: "session",
        id: sessionId,
      });
      const listed = await restarts.list(
        caller.ownerId as WorkspaceId,
        sessionId,
      );
      return {
        can_rearm:
          listed.some(({ items }) => items.length > 0) &&
          (await wouldAllow(authorization, caller, "session.submit", {
            kind: "session",
            id: sessionId,
          })),
        items: listed.map((restart) => ({
          at: restart.at.toISOString(),
          by: restart.by && {
            user_id: restart.by.userId,
            name: restart.by.name,
          },
          through_turn_id:
            restart.throughTurn === 0 ? null : String(restart.throughTurn),
          closed: restart.closed,
          stopped_turn: restart.stoppedTurn,
          requests_cancelled: restart.requestsCancelled,
          items: restart.items.map(itemOf),
        })),
      };
    },

    /** As a signed-in person, or the one a Slack press is linked to. */
    async rearm(
      caller: Caller,
      sessionId: SessionId,
      item: RearmSessionWaitRequest,
    ): Promise<RearmSessionWaitResponse> {
      if (
        caller.actor?.linkedAccount === undefined &&
        consoleUserOf(caller) === null
      ) {
        throw consoleSessionRequired(
          "Only a signed-in person arms again what a restart ended",
        );
      }
      await requirePermitted(authorization, caller, "session.submit", {
        kind: "session",
        id: sessionId,
      });
      const receiptId = randomUUID();
      const result = await restarts.rearm({
        principal: caller,
        sessionId,
        ...item,
        receiptId,
      });
      switch (result.outcome) {
        case "armed":
          return { block: null, receipt_id: receiptId };
        case "blocked":
          return { block: result.block, receipt_id: null };
        case "closed":
          throw new SessionServiceError("SESSION_CLOSED", "Session is closed");
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "view_only":
          throw SESSION_VIEW_ONLY();
        case "not_found":
          throw NOT_FOUND();
      }
    },
  };
}

export type SessionRestartService = ReturnType<
  typeof createSessionRestartService
>;
