import type {
  ListSessionCleanupsQuery,
  ListSessionCleanupsResponse,
  RestoreSessionCleanupResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type {
  SessionCleanupAdminStore,
  SessionCleanupRow,
} from "./ports/session-cleanup-admin.ts";
import { viewerFor } from "./session-viewer.ts";

const iso = (at: Date | null) => at?.toISOString() ?? null;

function cleanupView(row: SessionCleanupRow) {
  return {
    session_id: row.sessionId,
    state: row.state,
    cause: row.cause,
    title: row.title,
    agent_id: row.agentId,
    requested_by_user_id: row.requestedByUserId,
    slack_permalink: row.slackPermalink,
    last_used_at: row.lastUsedAt.toISOString(),
    notified_at: row.notifiedAt.toISOString(),
    delete_after: iso(row.deleteAfter),
    slack_notice: row.slackNotice,
    deleted_at: iso(row.deletedAt),
    purge_after: iso(row.purgeAfter),
    restorable: row.restorable,
    deferred_at: iso(row.deferredAt),
    deferred_reason: row.deferredReason,
  };
}

/** An owner's view of the cleanup of unused sessions, and the restore of one it hid. */
export function createSessionCleanupAdminService(deps: {
  authorization: AuthorizationPolicy;
  store: SessionCleanupAdminStore;
  newId?: () => string;
}) {
  const { authorization, store } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const workspaceOf = (caller: Caller) => ({
    kind: "workspace" as const,
    id: caller.ownerId,
  });

  return {
    async list(
      caller: Caller,
      query: ListSessionCleanupsQuery,
    ): Promise<ListSessionCleanupsResponse> {
      await requirePermitted(
        authorization,
        caller,
        "session.workspace_list",
        workspaceOf(caller),
      );
      const page = await store.list({
        workspaceId: caller.ownerId,
        ...(await viewerFor(authorization, caller)),
        list: query.state,
        cursor: query.cursor,
        limit: query.limit,
      });
      return {
        counts: page.counts,
        items: page.items.map(cleanupView),
        next_cursor: page.nextCursor,
      };
    },

    async restore(
      caller: Caller,
      rawSessionId: string,
    ): Promise<RestoreSessionCleanupResponse> {
      await requirePermitted(
        authorization,
        caller,
        "session.cleanup_restore",
        workspaceOf(caller),
      );
      const userId = caller.actor?.userId;
      if (caller.subject.principal?.kind !== "user" || !userId) {
        throw new SessionServiceError(
          "FORBIDDEN",
          "Only a signed-in owner restores a session",
          undefined,
          { reason_code: "role" },
        );
      }
      const sessionId = rawSessionId.toLowerCase();
      const restored = await store.restore({
        workspaceId: caller.ownerId,
        sessionId,
        userId,
        principal: caller,
        receiptId: newId(),
      });
      switch (restored.outcome) {
        case "restored":
          return {
            session_id: sessionId,
            state: "restored",
            restored_at: restored.restoredAt.toISOString(),
          };
        case "not_found":
          throw NOT_FOUND();
        case "not_restorable":
          throw new SessionServiceError(
            "REQUEST_STALE",
            "This session can no longer be restored",
            undefined,
            { reason_code: "not_restorable", state: restored.state },
          );
      }
    },
  };
}

export type SessionCleanupAdminService = ReturnType<
  typeof createSessionCleanupAdminService
>;
