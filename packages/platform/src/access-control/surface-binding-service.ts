import {
  DEFAULT_SURFACE_CEILING,
  type EmergencyStopSlackBindingRequest,
  type EmergencyStopSlackBindingResponse,
  type ListSlackBindingsResponse,
  type PutSlackBindingRequest,
  type PutSlackBindingResponse,
  type ReenableSlackBindingRequest,
  type ReenableSlackBindingResponse,
  type ResolveSlackBindingRequest,
  type ResolveSlackBindingResponse,
  SLACK_BINDING_LIST_LIMIT,
  SLACK_BINDING_MESSAGES,
  SLACK_BINDING_REASON_CODES,
  SLACK_EMERGENCY_STOP_TEXT,
  type SurfaceBinding,
  WORKSPACE_ROLE_VALUES,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type { AgentWelcomable } from "../surface/ports/agent-welcomable.ts";
import type { ChannelJoinable } from "../surface/ports/channel-joinable.ts";
import type {
  ChannelKindReadable,
  ChannelSharingReadable,
} from "../surface/ports/channel-kind-readable.ts";
import type {
  SurfaceBindingAdmin,
  SurfaceBindingLookup,
  SurfaceBindingRecord,
} from "../surface/ports/surface-binding-store.ts";
import {
  type AuthorizationPolicy,
  type Caller,
  MANAGEMENT_ROLES,
} from "./policy.ts";
import { requirePermitted } from "./require-permitted.ts";
import { SessionServiceError } from "./service-errors.ts";

// `binding.manage` on the agent, which owner, admin and that agent's admins
// hold.
const ACTION = "binding.manage";
const MANAGERS: readonly WorkspaceRole[] = MANAGEMENT_ROLES[ACTION] ?? [];
// `binding.approve`, which only that agent's admins hold.
const APPROVE_ACTION = "binding.approve";

const bindingError = (
  code: ConstructorParameters<typeof SessionServiceError>[0],
  key: keyof typeof SLACK_BINDING_MESSAGES,
) =>
  new SessionServiceError(code, SLACK_BINDING_MESSAGES[key], undefined, {
    reason_code: SLACK_BINDING_REASON_CODES[key],
  });

export function surfaceBindingView(
  record: SurfaceBindingRecord,
): SurfaceBinding {
  return {
    id: record.id,
    workspace_id: record.workspaceId,
    owner_id: record.workspaceId,
    surface: "slack",
    installation_id: record.installationId,
    external_surface_id: record.channelId,
    surface_kind: record.channelKind,
    agent_id: record.agentId,
    mode: record.mode,
    listen: record.listen,
    m1_judgments_per_hour: record.m1JudgmentsPerHour,
    report_mode: record.reportMode,
    ceiling: record.ceiling,
    home: record.home,
    memory_write_policy: record.memoryWritePolicy,
    status: record.status,
    ...(record.approvedAt === null
      ? {}
      : { approved_at: record.approvedAt.toISOString() }),
    ...(record.membership === null ? {} : { membership: record.membership }),
    muted: record.muted,
    emergency_stop:
      record.emergencyStop == null
        ? null
        : {
            stopped_at: record.emergencyStop.stoppedAt.toISOString(),
            stopped_by:
              record.emergencyStop.stoppedBy === null
                ? null
                : {
                    user_id: record.emergencyStop.stoppedBy.userId,
                    name: record.emergencyStop.stoppedBy.name,
                  },
            reason: record.emergencyStop.reason,
          },
    revision: record.revision,
    created_at: record.createdAt.toISOString(),
    revoked_at: record.revokedAt?.toISOString() ?? null,
  };
}

export function createSurfaceBindingService(deps: {
  authorization: AuthorizationPolicy;
  store: SurfaceBindingAdmin &
    Pick<SurfaceBindingLookup, "findLiveSlackChannel">;
  channels: ChannelKindReadable & ChannelSharingReadable;
  /** Joins a bound channel; absent where no bot token can be read. */
  join?: ChannelJoinable;
  welcome?: Pick<AgentWelcomable, "welcome">;
}) {
  const { authorization, store, channels } = deps;

  // A channel the bot cannot join yet is still bound: the binding says why,
  // and the invite, or the next save, carries on.
  async function joined(
    binding: SurfaceBindingRecord,
  ): Promise<SurfaceBindingRecord> {
    // A channel the bot left holds no bot; asking Slack would only race the
    // leave (the store ignores the answer), so the record stays as it is.
    // A channel Slack deleted has no one to join.
    if (binding.status === "left" || binding.status === "gone") return binding;
    let membership = binding.membership;
    try {
      membership = (await deps.join?.(binding)) ?? membership;
      // Slack not finding the channel may have changed the binding (gone,
      // left) or come too late to count: what is stored is the answer.
      if (
        membership?.error === "channel_not_found" &&
        binding.installationId !== null &&
        binding.channelId !== null
      ) {
        const stored = await store.findLiveSlackChannel(
          binding.installationId,
          binding.channelId,
        );
        if (stored) return stored;
      }
      if (binding.home && membership?.state === "joined") {
        await deps.welcome?.welcome(binding.workspaceId, binding.agentId, {
          ask: false,
        });
      }
    } catch {
      // The binding is saved; what Slack or the outbox refused is retried
      // on the next save, the invite or the next activation.
    }
    return { ...binding, membership };
  }

  const permitted = (
    caller: Caller,
    agentId: string,
    action: typeof ACTION | typeof APPROVE_ACTION = ACTION,
  ) =>
    requirePermitted(authorization, caller, action, {
      kind: "agent",
      id: agentId,
    });

  async function resolveBinding(
    caller: Caller,
    agentId: string,
    bindingId: string,
    request: ResolveSlackBindingRequest,
    decision: "approve" | "reject",
  ): Promise<ResolveSlackBindingResponse> {
    await permitted(caller, agentId, APPROVE_ACTION);
    const result = await store[decision]({
      principal: caller,
      workspaceId: caller.ownerId,
      agentId,
      bindingId,
      revision: request.revision,
    });
    switch (result.outcome) {
      case "resolved":
        return {
          slack_binding: surfaceBindingView(
            decision === "approve"
              ? await joined(result.binding)
              : result.binding,
          ),
          receipt_id: result.receiptId,
        };
      case "replayed":
        return {
          slack_binding: surfaceBindingView(result.binding),
          receipt_id: null,
        };
      case "not_found":
        throw new SessionServiceError("NOT_FOUND", "Resource not found");
      case "conflict":
        throw bindingError("REVISION_CONFLICT", "notPending");
      case "outranked":
        throw new SessionServiceError(
          "FORBIDDEN",
          "The caller no longer holds this right",
          undefined,
          { reason_code: "role" },
        );
      default:
        throw new SessionServiceError(
          "FORBIDDEN",
          "This principal is no longer a member of the workspace",
        );
    }
  }

  return {
    async putSlackBinding(
      caller: Caller,
      agentId: string,
      request: PutSlackBindingRequest,
    ): Promise<PutSlackBindingResponse> {
      await permitted(caller, agentId);
      const channelKind =
        request.channel_id === null
          ? "dm"
          : await channels.kindOf(caller.ownerId, agentId, request.channel_id);
      if (request.channel_id !== null && channelKind === "dm") {
        throw bindingError("BAD_REQUEST", "dmChannel");
      }
      // People of another organization never agreed to the notice, so a
      // channel they share listens for mentions only: free is refused, and a
      // new binding that names no setting starts at mention. Unknown, the
      // save goes on: what is held is judged again on every post.
      const externalShared =
        request.channel_id !== null &&
        (request.listen === "free" || request.listen === undefined) &&
        (await channels.sharingOf(
          caller.ownerId,
          agentId,
          request.channel_id,
        )) === "external";
      if (externalShared && request.listen === "free") {
        throw bindingError("BAD_REQUEST", "externalShared");
      }
      const result = await store.set({
        principal: caller,
        workspaceId: caller.ownerId,
        agentId,
        channelId: request.channel_id,
        channelKind,
        mode: request.mode,
        ...(request.listen === undefined ? {} : { listen: request.listen }),
        ...(externalShared ? { newListen: "mention" as const } : {}),
        ...(request.m1_judgments_per_hour === undefined
          ? {}
          : { m1JudgmentsPerHour: request.m1_judgments_per_hour }),
        ...(request.report_mode === undefined
          ? {}
          : { reportMode: request.report_mode }),
        home: request.home,
        ceiling: request.ceiling ?? DEFAULT_SURFACE_CEILING,
        managerRoles: MANAGERS,
        ...(request.reason === undefined ? {} : { reason: request.reason }),
      });
      switch (result.outcome) {
        case "set":
          return {
            slack_binding: surfaceBindingView(await joined(result.binding)),
            receipt_id: result.receiptId,
            dropped_buffered: result.droppedBuffered,
          };
        case "agent_not_found":
          throw new SessionServiceError("NOT_FOUND", "Resource not found");
        case "not_installed":
          throw bindingError("SLACK_NOT_INSTALLED", "notInstalled");
        case "conflict":
          throw bindingError("REVISION_CONFLICT", "conflict");
        case "pending_home":
          throw bindingError("BAD_REQUEST", "pendingHome");
        case "reason_required":
          throw bindingError("BAD_REQUEST", "reasonRequired");
        case "outranked":
          throw new SessionServiceError(
            "FORBIDDEN",
            "The caller no longer holds this right",
            undefined,
            { reason_code: "role" },
          );
        default:
          throw new SessionServiceError(
            "FORBIDDEN",
            "This principal is no longer a member of the workspace",
          );
      }
    },

    /**
     * Whoever may set the channel stops its agent there at once. What is
     * returned is counts: nothing anyone wrote there is read for the caller.
     */
    async emergencyStopSlackBinding(
      caller: Caller,
      agentId: string,
      bindingId: string,
      request: EmergencyStopSlackBindingRequest,
    ): Promise<EmergencyStopSlackBindingResponse> {
      await permitted(caller, agentId);
      const result = await store.emergencyStop({
        principal: caller,
        workspaceId: caller.ownerId,
        agentId,
        bindingId,
        reason: request.reason,
        text: SLACK_EMERGENCY_STOP_TEXT,
        managerRoles: MANAGERS,
      });
      switch (result.outcome) {
        case "stopped":
          return {
            slack_binding: surfaceBindingView(result.binding),
            stopped: result.stopped,
            receipt_id: result.receiptId,
          };
        case "not_found":
          throw new SessionServiceError("NOT_FOUND", "Resource not found");
        case "not_channel":
          throw bindingError("BAD_REQUEST", "notChannel");
        case "already_stopped":
          throw bindingError("REVISION_CONFLICT", "alreadyStopped");
        case "outranked":
          throw new SessionServiceError(
            "FORBIDDEN",
            "The caller no longer holds this right",
            undefined,
            { reason_code: "role" },
          );
        default:
          throw new SessionServiceError(
            "FORBIDDEN",
            "This principal is no longer a member of the workspace",
          );
      }
    },

    /**
     * A member of the stopped private channel now turns it on again, as its
     * manager's save would; the policy asks Slack. A channel already on
     * answers with no receipt and nothing written.
     */
    async reenableSlackBinding(
      caller: Caller,
      agentId: string,
      bindingId: string,
      request: ReenableSlackBindingRequest,
    ): Promise<ReenableSlackBindingResponse> {
      await requirePermitted(authorization, caller, "binding.reenable", {
        kind: "surface_binding",
        id: bindingId,
      });
      const result = await store.endEmergencyStop({
        principal: caller,
        workspaceId: caller.ownerId,
        agentId,
        bindingId,
        reason: request.reason,
        // Any role: the right was the channel's, decided above.
        managerRoles: WORKSPACE_ROLE_VALUES,
      });
      switch (result.outcome) {
        case "ended":
        case "not_stopped":
          return {
            surface_binding_id: result.bindingId,
            receipt_id: result.outcome === "ended" ? result.receiptId : null,
          };
        case "not_found":
          throw new SessionServiceError("NOT_FOUND", "Resource not found");
        case "conflict":
          throw bindingError("REVISION_CONFLICT", "conflict");
        default:
          throw new SessionServiceError(
            "FORBIDDEN",
            "This principal is no longer a member of the workspace",
          );
      }
    },

    approveSlackBinding: (
      caller: Caller,
      agentId: string,
      bindingId: string,
      request: ResolveSlackBindingRequest,
    ) => resolveBinding(caller, agentId, bindingId, request, "approve"),

    rejectSlackBinding: (
      caller: Caller,
      agentId: string,
      bindingId: string,
      request: ResolveSlackBindingRequest,
    ) => resolveBinding(caller, agentId, bindingId, request, "reject"),

    async listSlackBindings(
      caller: Caller,
      agentId: string,
    ): Promise<ListSlackBindingsResponse> {
      await requirePermitted(authorization, caller, "agent.settings_read", {
        kind: "agent",
        id: agentId,
      });
      const rows = await store.list(
        caller.ownerId,
        agentId,
        SLACK_BINDING_LIST_LIMIT,
      );
      return { items: rows.map(surfaceBindingView) };
    },
  };
}

export type SurfaceBindingService = ReturnType<
  typeof createSurfaceBindingService
>;
