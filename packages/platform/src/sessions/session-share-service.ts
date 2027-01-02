import {
  ADMIN_SESSION_LIST_LIMIT,
  type AuditTargetsQuery,
  type ListAdminSessionsResponse,
  type ListAuditTargetsResponse,
  type NewSessionShareScope,
  type SessionShareAccess,
  type SessionShareAccessQuery,
  type SessionShareView,
  type SessionState,
  type SetSessionShareRequest,
  type SetSessionShareResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type {
  SessionShare,
  SessionShareStore,
} from "./ports/session-share-store.ts";
import { viewerFor } from "./session-viewer.ts";

// Session share scopes. Reading a share is reading the session; changing it is
// `session.share`, which the policy gives a person's session to its creator
// alone and a key's session to its managers.

/** `private` asked of a session no person started: nobody could see it. */
const noStarter = (code: "BAD_REQUEST" | "REVISION_CONFLICT") =>
  new SessionServiceError(
    code,
    "No person started this session, so it cannot be private",
    undefined,
    { reason_code: "session_without_starter" },
  );

/**
 * How a new session starts shared. The place's own scope (a DM, a private
 * channel) comes before the body's, and the body's `private` needs a person
 * to keep it for. Only a person signed in to the console
 * has a choice remembered: a key is no one's hand, and a script would move
 * the person's next start without them knowing. Omitted, nothing is
 * remembered, and the remembered choice is never filled in here; nor is it
 * kept when the body says not to, as a continued private session does.
 */
export function startShareOf(
  input: {
    shareScope?: "private" | "private_channel";
    body: {
      share_scope?: NewSessionShareScope | undefined;
      remember_share_scope?: boolean | undefined;
    };
  },
  signedInPerson: boolean,
  /** The person the session is recorded as started by; null for none. */
  starterUserId: string | null,
): {
  shareScope?: "private" | "private_channel";
  rememberShareScope?: NewSessionShareScope;
} {
  const sent = input.body.share_scope;
  if (
    sent === "private" &&
    input.shareScope === undefined &&
    starterUserId === null
  ) {
    throw noStarter("BAD_REQUEST");
  }
  const scope = input.shareScope ?? (sent === "private" ? sent : undefined);
  return {
    ...(scope === undefined ? {} : { shareScope: scope }),
    ...(signedInPerson &&
    sent !== undefined &&
    input.body.remember_share_scope !== false
      ? { rememberShareScope: sent }
      : {}),
  };
}

function shareView(share: SessionShare): SessionShareView {
  return {
    session_id: share.sessionId,
    scope: share.scope,
    user_ids: share.userIds,
    team_ids: share.teamIds,
    view_only_user_ids: share.viewOnlyUserIds,
    view_only_team_ids: share.viewOnlyTeamIds,
    revision: share.revision,
    updated_by: share.updatedBy,
    updated_at: share.updatedAt?.toISOString() ?? null,
    audience_limited: share.audienceLimited,
    ...(share.audienceTeams && { audience_teams: share.audienceTeams }),
    ...(share.audience && { audience: share.audience }),
  };
}

export function createSessionShareService(deps: {
  authorization: AuthorizationPolicy;
  store: SessionShareStore;
  /** The state each session is at now; absent, an audit's list names none. */
  statesOf?: (ids: readonly string[]) => Promise<Map<string, SessionState>>;
  newId?: () => string;
}) {
  const { authorization, store } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());

  return {
    async getShare(caller: Caller, sessionId: string) {
      await requirePermitted(authorization, caller, "session.read", {
        kind: "session",
        id: sessionId,
      });
      const { viewer } = await viewerFor(authorization, caller);
      const share = await store.get(caller.ownerId, sessionId, viewer);
      if (!share) throw NOT_FOUND();
      const { audience_teams, ...view } = shareView(share);
      // A key reads no team's name: it is told the ids alone.
      return caller.subject.principal?.kind === "user" && audience_teams
        ? { ...view, audience_teams }
        : view;
    },

    async getShareAccess(
      caller: Caller,
      sessionId: string,
      query: SessionShareAccessQuery,
    ): Promise<SessionShareAccess> {
      // Whom to share with is asked by who may share it.
      await requirePermitted(authorization, caller, "session.share", {
        kind: "session",
        id: sessionId,
      });
      return store.accessOf(caller.ownerId, sessionId, {
        userIds: query.user_ids ?? [],
        teamIds: query.team_ids ?? [],
      });
    },

    async setShare(
      caller: Caller,
      sessionId: string,
      body: SetSessionShareRequest,
    ): Promise<SetSessionShareResponse> {
      await requirePermitted(authorization, caller, "session.share", {
        kind: "session",
        id: sessionId,
      });
      // The policy allows only a person; the share records which one.
      const userId = caller.actor?.userId;
      const workspaceId = caller.actor?.workspaceId;
      if (!userId || !workspaceId) {
        throw new SessionServiceError(
          "FORBIDDEN",
          "Only a person changes who sees a session",
        );
      }
      const receiptId = newId();
      const { viewer } = await viewerFor(authorization, caller);
      const result = await store.set({
        viewer,
        principal: caller,
        ownerId: caller.ownerId,
        workspaceId,
        sessionId,
        scope: body.scope,
        userIds: body.user_ids ?? [],
        teamIds: body.team_ids ?? [],
        ...(body.view_only_user_ids && {
          viewOnlyUserIds: body.view_only_user_ids,
        }),
        ...(body.view_only_team_ids && {
          viewOnlyTeamIds: body.view_only_team_ids,
        }),
        ...(body.expected_revision === undefined
          ? {}
          : { expectedRevision: body.expected_revision }),
        updatedBy: userId,
        receiptId,
      });
      switch (result.outcome) {
        case "not_found":
          throw NOT_FOUND();
        case "invalid_target":
          throw new SessionServiceError(
            "BAD_REQUEST",
            "Every person named must be a live member and every team a team of this workspace",
          );
        case "actor_inactive":
          throw new SessionServiceError(
            "FORBIDDEN",
            "This principal is no longer a member of the workspace",
          );
        case "revision_conflict":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            `expected_revision does not match the current revision ${result.currentRevision}`,
          );
        case "preview_fixed":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            "A preview session is shared with its creator alone",
            undefined,
            { reason_code: "preview_session" },
          );
        case "handed_fixed":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            "Handed work is seen by those who see where it was handed from; change that session's share instead, or open a new session to go on with the team",
            undefined,
            { reason_code: "handed_work" },
          );
        case "channel_fixed":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            "A private channel's session follows its channel until that is public",
            undefined,
            { reason_code: "private_channel_session" },
          );
        case "private_fixed":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            "A private session stays its owner's; open a new session to go on with the team",
            undefined,
            { reason_code: "private_session" },
          );
        case "no_starter":
          throw noStarter("REVISION_CONFLICT");
        case "unchanged":
          return { share: shareView(result.share), receipt_id: null };
        default:
          return { share: shareView(result.share), receipt_id: receiptId };
      }
    },

    async listAuditTargets(
      caller: Caller,
      query: AuditTargetsQuery,
    ): Promise<ListAuditTargetsResponse> {
      // The record names the person looked up, not what the list held.
      await requirePermitted(authorization, caller, "audit_target.list", {
        kind: "user",
        id: query.user_id,
      });
      // The policy allows only a person.
      const workspaceId = caller.actor?.workspaceId;
      if (!caller.actor?.userId || !workspaceId) {
        throw new SessionServiceError(
          "FORBIDDEN",
          "Only a person lists what an audit can read",
        );
      }
      const { viewer } = await viewerFor(authorization, caller);
      const page = await store.auditTargets({
        ownerId: caller.ownerId,
        workspaceId,
        userId: query.user_id,
        // A private channel's session counts as out of reach, whoever is in it.
        viewer: { ...viewer, privateChannels: [] },
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        limit: query.limit,
      });
      const states = await deps.statesOf?.(
        page.items.flatMap((item) =>
          item.kind === "session" ? [item.id] : [],
        ),
      );
      return {
        ...page,
        items: page.items.map((item) =>
          item.kind === "session"
            ? { ...item, state: states?.get(item.id) }
            : item,
        ),
      };
    },

    async listForAdmin(caller: Caller): Promise<ListAdminSessionsResponse> {
      await requirePermitted(authorization, caller, "session.workspace_list", {
        kind: "workspace",
        id: caller.ownerId,
      });
      const rows = await store.listForAdmin(
        caller.ownerId,
        ADMIN_SESSION_LIST_LIMIT,
      );
      return {
        items: rows.map((row) => ({
          session_id: row.sessionId,
          created_by_user_id: row.createdByUserId,
          created_by_api_key_id: row.createdByApiKeyId,
          agent_settings_id: row.agentReleaseId,
          status: row.status,
          admission_state: row.admissionState,
          share_scope: row.shareScope,
          created_at: row.createdAt.toISOString(),
          takeover_required_at: row.takeoverRequiredAt?.toISOString() ?? null,
        })),
      };
    },
  };
}

export type SessionShareService = ReturnType<typeof createSessionShareService>;
