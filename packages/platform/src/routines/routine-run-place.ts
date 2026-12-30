import type { AgentIdentityStore } from "../access-control/ports/agent-identity-store.ts";
import type { AgentBudgetStore } from "../agents/ports/agent-budget-store.ts";
import type { AgentStore } from "../agents/ports/agent-store.ts";
import type { JudgmentBufferStore } from "../conversations/ports/conversation-store.ts";
import { budgetTakesAgentWork } from "../limits/index.ts";
import {
  type ChannelSharingNow,
  inboundHandling,
  lifecycleStopOf,
} from "../surface/index.ts";
import type { ChannelGuestsReadable } from "../surface/ports/channel-kind-readable.ts";
import type { SurfaceAppLookup } from "../surface/ports/surface-app-store.ts";
import type { SurfaceBindingLookup } from "../surface/ports/surface-binding-store.ts";
import type { RoutineRecord, RoutineStore } from "./ports/routine-store.ts";
import type {
  RoutinePassDeps,
  RoutineRunBlock,
  RoutineRunPlace,
} from "./routine-pass.ts";

// An agent has one Slack app; its installs are few.
const IDENTITIES_READ = 20;

/**
 * Whether everyone in the channel is known to be of the workspace, asked as
 * turning an agent's account on there asks it: false for a guest, someone of
 * another organization, and whatever cannot be told.
 */
export const onlyMembersIn = async (
  deps: {
    sharingOf: ChannelSharingNow;
    guestsIn: ChannelGuestsReadable["guestsIn"];
  },
  channel: Parameters<ChannelSharingNow>[0],
): Promise<boolean> =>
  (await deps.sharingOf(channel, "recall")) === "internal" &&
  (await deps.guestsIn(
    channel.workspaceId,
    channel.agentId,
    channel.channelId,
  )) === "absent";

/**
 * Reads, for a routine, why none of its runs may open now, or where one
 * opens. Checked in order: whose word its instructions are, the agent (stopped,
 * or stopped in an emergency in the channel), someone administering it, the
 * channel (the install, the
 * binding, the bot in it, for a look-around whether another organization
 * shares it, and for one that updates packages whether anyone but members is in
 * it), the thread of a routine made in one, the agent's own budget, its
 * model connection. The channel's listen setting and the agent's conversation
 * switch are not asked: a person turned the routine on, and nothing of it is
 * heard in the channel.
 */
export function routineRunPlaces(deps: {
  holdOf: RoutineStore["holdOf"];
  agents: Pick<AgentStore, "get">;
  identities: Pick<AgentIdentityStore, "list" | "resolveSlackEvent">;
  bindings: Pick<SurfaceBindingLookup, "findLiveSlackChannel">;
  places: Pick<JudgmentBufferStore, "place">;
  apps: Pick<SurfaceAppLookup, "findForAgent">;
  /** Why no run may work in the thread a routine was made in, as `routineRunThreads` reads it. */
  thread(
    routine: RoutineRecord,
    threadTs: string,
    place: RoutineRunPlace,
  ): Promise<RoutineRunBlock | null>;
  budgets: Pick<AgentBudgetStore, "get">;
  /** Whether the provider's refusal of the connection or model stands. */
  providerRefused(call: {
    connectionId: string;
    model: string;
  }): Promise<boolean>;
  sharingOf: ChannelSharingNow;
  /** Asked for a routine that updates a repository's packages alone. */
  guestsIn: ChannelGuestsReadable["guestsIn"];
}): RoutinePassDeps["placeOf"] {
  return async (routine: RoutineRecord) => {
    const { workspaceId, agentId, installationId, channelId } = routine;
    const hold = await deps.holdOf(routine.id);
    if (hold !== null) return { block: hold };
    const detail = await deps.agents.get(workspaceId, agentId);
    const release = detail?.active_settings ?? null;
    if (
      detail === null ||
      detail.agent.status !== "active" ||
      release === null
    ) {
      return { block: "agent_stopped" };
    }
    if (detail.agent.without_manager) return { block: "no_agent_admin" };

    const identity = (
      await deps.identities.list(workspaceId, agentId, IDENTITIES_READ)
    ).find(
      (held) =>
        held.installationId === installationId && held.status === "active",
    );
    // As an event from that app and team is read: an install revoked, or
    // now another agent's, moves nothing.
    const installed =
      identity === undefined
        ? null
        : await deps.identities.resolveSlackEvent({
            appId: identity.appId,
            teamId: identity.teamId,
          });
    const live =
      installed?.status !== "resolved" ||
      installed.installationId !== installationId ||
      installed.agentId.toLowerCase() !== agentId.toLowerCase()
        ? null
        : await deps.bindings.findLiveSlackChannel(installationId, channelId);
    const app =
      live === null ? null : await deps.apps.findForAgent(workspaceId, agentId);
    if (
      identity === undefined ||
      live === null ||
      app === null ||
      live.agentId.toLowerCase() !== agentId.toLowerCase()
    ) {
      return { block: "place_unreachable" };
    }
    const place = await deps.places.place({
      kind: "channel",
      workspaceId,
      agentId,
      teamId: identity.teamId,
      channelId,
    });
    const lifecycleStop = lifecycleStopOf(place, live);
    if (
      lifecycleStop === "agent_inactive" ||
      lifecycleStop === "workspace_stopped" ||
      live.emergencyStop != null
    ) {
      return { block: "agent_stopped" };
    }
    const handling = inboundHandling({
      place: "channel",
      work: "none",
      engaged: false,
      input: "routine_run",
      rollout: place.rollout,
      mode: live.mode,
      listen: live.listen,
      lifecycleStop,
    });
    if (
      handling.kind !== "table" ||
      handling.handling !== "start_task" ||
      (live.membership != null && live.membership.state !== "joined")
    ) {
      return { block: "place_unreachable" };
    }
    // What it writes of a repository's packages is for the workspace's own
    // people, so it waits while anyone else may read the channel.
    if (
      routine.updatesRepositoryId !== null &&
      !(await onlyMembersIn(deps, { ...live, channelId }))
    ) {
      return { block: "channel_guests" };
    }
    const sharing = await deps.sharingOf(
      { ...live, channelId },
      routine.kind === "look_around" ? "listen" : "call",
    );
    if (sharing === null) return { block: "sharing_unconfirmed" };
    if (sharing === "external") return { block: "channel_shared" };
    const at: RoutineRunPlace = {
      bindingId: live.id,
      teamId: identity.teamId,
      channelKind: live.channelKind,
      ceiling: live.ceiling,
      releaseId: release.id,
      slackAppId: app.id,
    };
    const inThread =
      routine.threadTs === null
        ? null
        : await deps.thread(routine, routine.threadTs, at);
    if (inThread !== null) return { block: inThread };
    return (
      (await agentRunBlock(deps, workspaceId, agentId, release)) ?? {
        block: null,
        place: at,
      }
    );
  };
}

/** Why the agent's own budget or its model connection opens no run now. */
export async function agentRunBlock(
  deps: Pick<
    Parameters<typeof routineRunPlaces>[0],
    "budgets" | "providerRefused"
  >,
  workspaceId: string,
  agentId: string,
  release: {
    connection_id: string;
    runtime_config_snapshot: { model?: unknown };
  },
): Promise<{
  block: "budget_zero" | "budget_refused" | "provider_refused";
} | null> {
  const budget = await deps.budgets.get(workspaceId, agentId);
  if (budget?.limit.costUsd === 0) return { block: "budget_zero" };
  if (!budgetTakesAgentWork(budget)) return { block: "budget_refused" };
  const { model } = release.runtime_config_snapshot;
  return (await deps.providerRefused({
    connectionId: release.connection_id,
    model: typeof model === "string" ? model : "",
  }))
    ? { block: "provider_refused" }
    : null;
}
