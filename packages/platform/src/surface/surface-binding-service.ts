import {
  DEFAULT_SURFACE_CEILING,
  type EmergencyStopSlackBindingRequest,
  type EmergencyStopSlackBindingResponse,
  type ListSlackBindingsResponse,
  type PatchSlackBindingRequest,
  type PutSlackBindingRequest,
  type PutSlackBindingResponse,
  type ReenableSlackBindingRequest,
  type ReenableSlackBindingResponse,
  type RemoveSlackBindingResponse,
  type ResolveSlackBindingRequest,
  type ResolveSlackBindingResponse,
  type RoutineChannelRefusal,
  SLACK_BINDING_LIST_LIMIT,
  SLACK_BINDING_MESSAGES,
  SLACK_BINDING_REASON_CODES,
  type SurfaceBinding,
  type SurfaceChannelKind,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  OUTRANKED,
  requirePermitted,
  SessionServiceError,
  unlessUnseen,
  wouldAllow,
} from "../access-control/index.ts";
import type { AgentWelcomable } from "./ports/agent-welcomable.ts";
import type { ChannelIntroductionStore } from "./ports/channel-introduction-store.ts";
import type { ChannelJoinable } from "./ports/channel-joinable.ts";
import type {
  ChannelArchivedReadable,
  ChannelGuestsReadable,
  ChannelKindReadable,
  ChannelSharingReadable,
} from "./ports/channel-kind-readable.ts";
import type { ChannelMemberCheckable } from "./ports/channel-member-checkable.ts";
import type {
  SurfaceBindingAdmin,
  SurfaceBindingLookup,
  SurfaceBindingRecord,
  UnjoinedBindings,
} from "./ports/surface-binding-store.ts";

/** A channel a look-around routine of the agent is to read. */
export type WatchedChannel = {
  agentId: string;
  installationId: string;
  channelId: string;
};

// `binding.manage` on the agent, which a workspace owner and that agent's managers
// hold.
const ACTION = "binding.manage";
// `binding.approve`, which only that agent's managers hold.
const APPROVE_ACTION = "binding.approve";

const bindingError = (
  code: ConstructorParameters<typeof SessionServiceError>[0],
  key: keyof typeof SLACK_BINDING_MESSAGES,
) =>
  new SessionServiceError(code, SLACK_BINDING_MESSAGES[key], undefined, {
    reason_code: SLACK_BINDING_REASON_CODES[key],
  });

const REFUSALS = {
  not_found: NOT_FOUND,
  agent_not_found: NOT_FOUND,
  not_installed: () => bindingError("SLACK_NOT_INSTALLED", "notInstalled"),
  conflict: () => bindingError("REVISION_CONFLICT", "conflict"),
  pending_home: () => bindingError("BAD_REQUEST", "pendingHome"),
  reason_required: () => bindingError("BAD_REQUEST", "reasonRequired"),
  not_channel: () => bindingError("BAD_REQUEST", "notChannel"),
  already_stopped: () => bindingError("REVISION_CONFLICT", "alreadyStopped"),
  external_shared: () => bindingError("BAD_REQUEST", "agentAccountExternal"),
  not_shared: () => bindingError("BAD_REQUEST", "notShared"),
  sharing_unknown: () => bindingError("BAD_REQUEST", "sharedUseUnknown"),
  workspace_off: () => bindingError("BAD_REQUEST", "sharedUseOff"),
  outranked: OUTRANKED,
  actor_inactive: ACTOR_INACTIVE,
} satisfies Record<string, () => SessionServiceError>;
type Refusal = keyof typeof REFUSALS;

function accepted<R extends { outcome: string }>(
  result: R,
  own: Partial<Record<Refusal, () => SessionServiceError>> = {},
): Exclude<R, { outcome: Refusal }> {
  if (Object.hasOwn(REFUSALS, result.outcome)) {
    const outcome = result.outcome as Refusal;
    throw (own[outcome] ?? REFUSALS[outcome])();
  }
  return result as Exclude<R, { outcome: Refusal }>;
}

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
    agent_account: record.agentAccount,
    agent_account_guest_paused_at:
      record.agentAccountGuestPausedAt?.toISOString() ?? null,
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
    listen_changed:
      record.listenChanged == null
        ? null
        : {
            at: record.listenChanged.at.toISOString(),
            by_name: record.listenChanged.by?.name ?? null,
            via: record.listenChanged.via,
          },
    external_shared: record.externalShared === true,
    shared_tools: record.sharedTools === true,
    shared_files: record.sharedFiles === true,
    ...(record.codeChannel ? { code_channel: true } : {}),
    revision: record.revision,
    created_at: record.createdAt.toISOString(),
    revoked_at: record.revokedAt?.toISOString() ?? null,
  };
}

export function createSurfaceBindingService(deps: {
  authorization: AuthorizationPolicy;
  store: SurfaceBindingAdmin &
    Pick<SurfaceBindingLookup, "findLiveSlackChannel">;
  /** Asked only of a channel `join` did not get the bot into. */
  unjoined?: UnjoinedBindings;
  channels: ChannelKindReadable & ChannelSharingReadable;
  guests: ChannelGuestsReadable;
  /** Absent, only a channel Slack deleted is taken off the list. */
  archived?: ChannelArchivedReadable;
  /**
   * Who is in a private channel now; absent, no one who only reads the
   * agent's settings is told of one.
   */
  members?: Pick<ChannelMemberCheckable, "isMember">;
  /** Joins a bound channel; absent where no bot token can be read. */
  join?: ChannelJoinable;
  welcome?: Pick<AgentWelcomable, "welcome">;
  introductions?: Pick<ChannelIntroductionStore, "approved">;
  logger?: {
    warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  };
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

  async function mayTell(
    caller: Caller,
    agentId: string,
    { channelKind, channelId }: SurfaceBindingRecord,
  ): Promise<boolean> {
    if (channelKind === "public_channel" || channelKind === "dm") return true;
    const { principal } = caller.subject;
    return (
      principal?.kind === "user" &&
      channelId !== null &&
      (await deps.members?.isMember({
        workspaceId: caller.ownerId,
        agentId,
        channelId,
        userId: principal.id,
      })) === true
    );
  }

  const archivedNow: ChannelArchivedReadable = async (...channel) => {
    try {
      return (await deps.archived?.(...channel)) ?? false;
    } catch {
      throw new SessionServiceError(
        "BACKEND_UNAVAILABLE",
        SLACK_BINDING_MESSAGES.slackUnavailable,
        { afterSeconds: 10 },
        { reason_code: SLACK_BINDING_REASON_CODES.slackUnavailable },
      );
    }
  };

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
    const result = accepted(
      await store[decision]({
        principal: caller,
        workspaceId: caller.ownerId,
        agentId,
        bindingId,
        revision: request.revision,
      }),
      { conflict: () => bindingError("REVISION_CONFLICT", "notPending") },
    );
    // An outcome the store does not name is taken as a lost membership.
    if (result.outcome !== "replayed" && result.outcome !== "resolved") {
      throw ACTOR_INACTIVE();
    }
    // The introduction a person's invite held for this approval. The
    // approval stands whatever happens here; the same approval sent again
    // replays and tries again.
    const { installationId, channelId } = result.binding;
    if (
      decision === "approve" &&
      installationId !== null &&
      channelId !== null
    ) {
      await deps.introductions
        ?.approved(installationId, channelId)
        .catch((error: unknown) =>
          deps.logger?.warn("A channel introduction was not released", {
            installationId,
            channelId,
            error,
          }),
        );
    }
    if (result.outcome === "replayed") {
      return {
        slack_binding: surfaceBindingView(result.binding),
        receipt_id: null,
      };
    }
    return {
      slack_binding: surfaceBindingView(
        decision === "approve" ? await joined(result.binding) : result.binding,
      ),
      receipt_id: result.receiptId,
    };
  }

  // What Slack says of the channel a save names, once the save is allowed
  // there. `mayBind`: the save may make the binding, which then needs to know
  // whether the channel is shared even when it names no setting.
  async function allowedChannel(
    caller: Caller,
    agentId: string,
    request: Pick<
      PutSlackBindingRequest,
      "channel_id" | "listen" | "agent_account"
    > &
      Pick<PatchSlackBindingRequest, "shared_tools" | "shared_files">,
    mayBind: boolean,
  ): Promise<{ channelKind: SurfaceChannelKind; externalShared: boolean }> {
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
    // save goes on: what is held is judged again on every post. The agent's
    // account is for the agent's own people, so it is turned on only where
    // Slack says no other organization shares the channel and no guest is
    // in it. What is turned on for a shared channel is turned on for the
    // organizations Slack names now, which the save then reads: refused
    // where it does not answer.
    const sharing =
      request.channel_id !== null &&
      (request.listen === "free" ||
        request.agent_account === true ||
        request.shared_tools === true ||
        request.shared_files === true ||
        (mayBind && request.listen === undefined))
        ? await channels.sharingOf(caller.ownerId, agentId, request.channel_id)
        : undefined;
    if (request.agent_account === true && sharing !== "internal") {
      throw bindingError(
        "BAD_REQUEST",
        sharing === "external"
          ? "agentAccountExternal"
          : "agentAccountSharingUnknown",
      );
    }
    if (request.agent_account === true && request.channel_id !== null) {
      const guests = await deps.guests.guestsIn(
        caller.ownerId,
        agentId,
        request.channel_id,
      );
      if (guests !== "absent") {
        throw bindingError(
          "BAD_REQUEST",
          guests === "present"
            ? "agentAccountGuest"
            : "agentAccountGuestUnknown",
        );
      }
    }
    if ((request.shared_tools || request.shared_files) && sharing === null) {
      throw REFUSALS.sharing_unknown();
    }
    const externalShared = sharing === "external";
    if (externalShared && request.listen === "free") {
      throw bindingError("BAD_REQUEST", "externalShared");
    }
    return { channelKind, externalShared };
  }

  return {
    async putSlackBinding(
      caller: Caller,
      agentId: string,
      request: PutSlackBindingRequest,
    ): Promise<PutSlackBindingResponse> {
      const { channelKind, externalShared } = await allowedChannel(
        caller,
        agentId,
        request,
        true,
      );
      const result = accepted(
        await store.set({
          principal: caller,
          workspaceId: caller.ownerId,
          agentId,
          channelId: request.channel_id,
          channelKind,
          expectedRevision: request.expected_revision ?? null,
          mode: request.mode,
          ...(request.listen === undefined ? {} : { listen: request.listen }),
          ...(externalShared ? { newListen: "mention" as const } : {}),
          ...(request.m1_judgments_per_hour === undefined
            ? {}
            : { m1JudgmentsPerHour: request.m1_judgments_per_hour }),
          ...(request.report_mode === undefined
            ? {}
            : { reportMode: request.report_mode }),
          ...(request.agent_account === undefined
            ? {}
            : { agentAccount: request.agent_account }),
          home: request.home,
          ceiling: request.ceiling ?? DEFAULT_SURFACE_CEILING,
          ...(request.reason === undefined ? {} : { reason: request.reason }),
        }),
      );
      // An outcome the store does not name is taken as a lost membership.
      if (result.outcome !== "set") throw ACTOR_INACTIVE();
      return {
        slack_binding: surfaceBindingView(await joined(result.binding)),
        receipt_id: result.receiptId,
        dropped_buffered: result.droppedBuffered,
      };
    },

    /** Changes only what the request names on a channel already bound. */
    async patchSlackBinding(
      caller: Caller,
      agentId: string,
      request: PatchSlackBindingRequest,
    ): Promise<PutSlackBindingResponse> {
      const { channelKind } = await allowedChannel(
        caller,
        agentId,
        request,
        false,
      );
      const { mode, listen, home, reason } = request;
      const result = accepted(
        await store.change({
          principal: caller,
          workspaceId: caller.ownerId,
          agentId,
          channelId: request.channel_id,
          channelKind,
          ...(mode === undefined ? {} : { mode }),
          ...(listen === undefined ? {} : { listen }),
          ...(request.report_mode === undefined
            ? {}
            : { reportMode: request.report_mode }),
          ...(request.agent_account === undefined
            ? {}
            : { agentAccount: request.agent_account }),
          ...(request.shared_tools === undefined
            ? {}
            : { sharedTools: request.shared_tools }),
          ...(request.shared_files === undefined
            ? {}
            : { sharedFiles: request.shared_files }),
          ...(home === undefined ? {} : { home }),
          ...(reason === undefined ? {} : { reason }),
          ...(request.emergency_stopped_at === undefined
            ? {}
            : { emergencyStoppedAt: new Date(request.emergency_stopped_at) }),
        }),
      );
      // An outcome the store does not name is taken as a lost membership.
      if (result.outcome !== "set") throw ACTOR_INACTIVE();
      return {
        slack_binding: surfaceBindingView(await joined(result.binding)),
        receipt_id: result.receiptId,
        dropped_buffered: result.droppedBuffered,
      };
    },

    /**
     * Gets a public channel ready for the agent to read: null once its bot is
     * in it, else why it is not taken. A channel the agent was not set in is
     * joined listening to mentions alone, a setting its binding holds before
     * the bot is in; where the join fails no such binding stays.
     */
    async watchSlackChannel(
      caller: Caller,
      { agentId, installationId, channelId }: WatchedChannel,
    ): Promise<RoutineChannelRefusal | null> {
      await permitted(caller, agentId);
      const kind = await channels.kindOf(caller.ownerId, agentId, channelId);
      if (kind !== "public_channel") return "private_channel";
      const sharing = await channels.sharingOf(
        caller.ownerId,
        agentId,
        channelId,
      );
      if (sharing === "external") return "external_shared";
      if (sharing === null) return "sharing_unconfirmed";
      const live = await store.findLiveSlackChannel(installationId, channelId);
      if (live !== null) {
        if (live.mode === "off" || live.listen === "off") return "channel_off";
        return (await joined(live)).membership?.state === "joined"
          ? null
          : "not_in_channel";
      }
      const made = await store.set({
        principal: caller,
        workspaceId: caller.ownerId,
        agentId,
        channelId,
        channelKind: kind,
        expectedRevision: null,
        mode: "on",
        listen: "mention",
        home: false,
        ceiling: DEFAULT_SURFACE_CEILING,
      });
      // An emergency stop holds the channel still.
      if (made.outcome === "reason_required") return "channel_off";
      const result = accepted(made);
      if (result.outcome !== "set") throw ACTOR_INACTIVE();
      const { membership } = await joined(result.binding);
      if (membership?.state === "joined") return null;
      await deps.unjoined?.dropUnjoined({
        principal: caller,
        bindingId: result.binding.id,
        revision: result.binding.revision,
      });
      return "not_in_channel";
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
      const result = accepted(
        await store.emergencyStop({
          principal: caller,
          workspaceId: caller.ownerId,
          agentId,
          bindingId,
          reason: request.reason,
        }),
      );
      // An outcome the store does not name is taken as a lost membership.
      if (result.outcome !== "stopped") throw ACTOR_INACTIVE();
      return {
        slack_binding: surfaceBindingView(result.binding),
        stopped: result.stopped,
        receipt_id: result.receiptId,
      };
    },

    /**
     * A member of the stopped private channel now ends the stop on this
     * binding; the policy asks Slack. Its manager's settings stay, and it
     * goes on only if the stop found it on. A binding no stop holds answers
     * with no receipt and nothing written.
     */
    async reenableSlackBinding(
      caller: Caller,
      agentId: string,
      bindingId: string,
      request: ReenableSlackBindingRequest,
    ): Promise<ReenableSlackBindingResponse> {
      // The channel's member need not see the agent; anyone else who does not
      // is told of neither.
      await unlessUnseen(authorization, caller, agentId, () =>
        requirePermitted(authorization, caller, "binding.reenable", {
          kind: "surface_binding",
          id: bindingId,
        }),
      );
      const result = accepted(
        await store.endEmergencyStop({
          principal: caller,
          workspaceId: caller.ownerId,
          agentId,
          bindingId,
          reason: request.reason,
        }),
      );
      // An outcome the store does not name is taken as a lost membership.
      if (result.outcome !== "ended" && result.outcome !== "not_stopped") {
        throw ACTOR_INACTIVE();
      }
      return {
        surface_binding_id: result.bindingId,
        receipt_id: result.outcome === "ended" ? result.receiptId : null,
      };
    },

    /** Takes a channel Slack deleted or archived off the agent's list. */
    async removeSlackBinding(
      caller: Caller,
      agentId: string,
      bindingId: string,
    ): Promise<RemoveSlackBindingResponse> {
      await permitted(caller, agentId);
      const asked = {
        principal: caller,
        workspaceId: caller.ownerId,
        agentId,
        bindingId,
      };
      let removed = await store.removeGone(asked);
      if (
        removed.outcome === "conflict" &&
        removed.channelId !== null &&
        (await archivedNow(caller.ownerId, agentId, removed.channelId))
      ) {
        removed = await store.removeGone({ ...asked, archived: true });
      }
      const result = accepted(removed, {
        conflict: () => bindingError("REVISION_CONFLICT", "notGone"),
      });
      // An outcome the store does not name is taken as a lost membership.
      if (result.outcome !== "removed" && result.outcome !== "replayed") {
        throw ACTOR_INACTIVE();
      }
      return {
        surface_binding_id: result.bindingId,
        receipt_id: result.outcome === "removed" ? result.receiptId : null,
      };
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
      const manages = await wouldAllow(authorization, caller, ACTION, {
        kind: "agent",
        id: agentId,
      });
      const told = manages
        ? rows
        : await Promise.all(
            rows.map(async (row) =>
              (await mayTell(caller, agentId, row)) ? [row] : [],
            ),
          ).then((kept) => kept.flat());
      return {
        items: told.map(surfaceBindingView),
        hidden_private_channels: rows.length - told.length,
      };
    },
  };
}

export type SurfaceBindingService = ReturnType<
  typeof createSurfaceBindingService
>;
