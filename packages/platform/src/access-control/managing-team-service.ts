import type {
  GetManagingTeamReviewResponse,
  ManagingTeamChangePreview,
  ReviewManagingTeamChangeRequest,
  SetAgentManagingTeamRequest,
  SetAgentManagingTeamResponse,
} from "@werft-ai/contracts";
import { accepted, personOf } from "./agent-admin-service.ts";
import {
  type AuthorizationPolicy,
  type Caller,
  conversationViewerFor,
} from "./policy.ts";
import type { ManagingTeamStore } from "./ports/managing-team-store.ts";
import { requirePermitted } from "./require-permitted.ts";
import { SessionServiceError } from "./service-errors.ts";

// Which team manages an agent, what changing it cuts, and what the new team
// looks through afterwards.
export function createManagingTeamService(deps: {
  authorization: AuthorizationPolicy;
  store: ManagingTeamStore;
  newId?: () => string;
}) {
  const { authorization, store } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());

  /** The person who administers the agent, as the store judges them again. */
  const adminOf = async (caller: Caller, agentId: string) => {
    await requirePermitted(authorization, caller, "agent.managers.manage", {
      kind: "agent",
      id: agentId,
    });
    return { principal: caller, ...personOf(caller) };
  };

  const isGuest = async (caller: Caller, agentId: string) =>
    (await conversationViewerFor(authorization, caller, [agentId])).guest !==
    undefined;

  return {
    /**
     * Replaces the agent's managing team, and cuts what `keep` does not name.
     * Owners name any live team; anyone else who administers the agent only a
     * team they are in. Refused when what it cuts is no longer what the
     * preview it answers listed.
     */
    async set(
      caller: Caller,
      agentId: string,
      {
        team_id: teamId,
        keep = {},
        expected_revision: expectedRevision,
      }: SetAgentManagingTeamRequest,
    ): Promise<SetAgentManagingTeamResponse> {
      const actor = await adminOf(caller, agentId);
      const receiptId = newId();
      const result = accepted(
        await store.set({
          actor,
          receiptId,
          agentId,
          teamId,
          keep,
          expectedRevision,
        }),
      );
      if (result.outcome === "preview_changed") {
        throw new SessionServiceError(
          "REVISION_CONFLICT",
          "What this change cuts is not what was previewed; preview it again",
          undefined,
          { reason_code: "preview_changed" },
        );
      }
      return {
        agent: result.agent,
        receipt_id: result.outcome === "unchanged" ? null : receiptId,
      };
    },

    /** What `set` to this team would do now; writes nothing. */
    async preview(
      caller: Caller,
      agentId: string,
      teamId: string,
    ): Promise<ManagingTeamChangePreview> {
      const actor = await adminOf(caller, agentId);
      const seen = await authorization.privateChannelsOf?.(
        caller.subject,
        caller.ownerId,
      );
      const result = accepted(
        await store.preview({
          actor,
          agentId,
          teamId,
          sees: {
            agentIds: seen?.agentIds ?? [],
            privateChannels: seen?.conversationIds ?? [],
            ...(seen?.guest && { guest: seen.guest }),
          },
        }),
      );
      if (result.outcome === "unchanged") {
        throw new SessionServiceError(
          "REVISION_CONFLICT",
          "That team manages the agent already",
        );
      }
      return result.preview;
    },

    /** The agent's last change of managing team, for those who manage it. */
    async review(
      caller: Caller,
      agentId: string,
    ): Promise<GetManagingTeamReviewResponse> {
      await requirePermitted(authorization, caller, "agent.settings_read", {
        kind: "agent",
        id: agentId,
      });
      const guest = await isGuest(caller, agentId);
      return { review: await store.review(caller.ownerId, agentId, guest) };
    },

    /** Marks one part of that change as gone through. */
    async markReviewed(
      caller: Caller,
      agentId: string,
      { part, changed_at: changedAt }: ReviewManagingTeamChangeRequest,
    ): Promise<GetManagingTeamReviewResponse> {
      const actor = await adminOf(caller, agentId);
      const result = accepted(
        await store.markReviewed({
          actor,
          agentId,
          part,
          changedAt,
          guest: await isGuest(caller, agentId),
        }),
      );
      return { review: result.review };
    },
  };
}

export type ManagingTeamService = ReturnType<typeof createManagingTeamService>;
