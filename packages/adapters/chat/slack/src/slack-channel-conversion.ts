import { SLACK_CHANNEL_CONVERSION_SUBTYPES } from "@werft-ai/contracts";
import type {
  AgentIdentityStore,
  ChannelKindNow,
  ChannelSessionPlace,
  SurfaceChannelLifecycle,
  SurfaceInboundClaim,
} from "@werft-ai/platform";
import { z } from "zod";
import type { SlackBotApi } from "./slack-config-api.ts";
import { agentForSlackEvent } from "./slack-decision.ts";
import type { SlackInboundHandler, SlackInboxLogger } from "./slack-inbox.ts";

const conversionSchema = z.object({
  type: z.literal("message"),
  subtype: z.enum(SLACK_CHANNEL_CONVERSION_SUBTYPES),
  channel: z.string().min(1),
});

type ChannelKindDeps = {
  bindings: Pick<SurfaceChannelLifecycle, "channelKindChanged">;
  slack: Pick<SlackBotApi, "channelKind">;
  /** The app's bot token from the secret store; null when it has none. */
  botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
  logger: Pick<SlackInboxLogger, "info">;
};

// The log events of each way a change of kind is noticed.
const FOLLOW_LOGS = {
  slack_channel_converted: {
    changed: "slack.channel_kind_changed",
    unconfirmed: "slack.channel_kind_unconfirmed",
  },
  slack_message_channel_kind: {
    changed: "slack.message_channel_kind_changed",
    unconfirmed: "slack.message_channel_kind_unconfirmed",
  },
} as const;

/**
 * The channel's binding and its sessions follow the kind Slack reports now,
 * each session moved with a `share_session` receipt naming the event and
 * `reason`. `named` is the kind the event claims: without a bot token only
 * private is applied, as it narrows and never widens. Throws when Slack
 * cannot be read or a session is still left out after a second move, so the
 * inbox tries the event again.
 */
export async function followChannelKind(
  deps: ChannelKindDeps,
  claim: Pick<SurfaceInboundClaim, "workspaceId" | "slackAppId" | "eventId">,
  place: ChannelSessionPlace,
  named: ChannelKindNow,
  reason: keyof typeof FOLLOW_LOGS,
): Promise<void> {
  // Read before the move: inside it, the read would need a second database
  // connection while the channel is locked.
  const token = await deps.botToken(claim.workspaceId, claim.slackAppId);
  let applied: ChannelKindNow | null = null;
  // Slack is asked inside the move, after its lock on the channel.
  const kindNow = async () => {
    const kind =
      token === null
        ? named === "private_channel"
          ? named
          : null
        : await deps.slack.channelKind(token, place.channelId);
    applied = kind === "dm" ? null : kind;
    return applied;
  };
  const about = { agent_id: place.agentId, channel_id: place.channelId };
  // True when a session linked while the move ran was left out of it.
  const move = async () => {
    const changed = await deps.bindings.channelKindChanged(
      place,
      kindNow,
      // Members are not read here: who loses the sessions is not counted.
      {
        ref: { event_id: claim.eventId },
        reason,
        by: "slack_event",
        noInstall: () => token === null,
        peopleLosing: null,
      },
    );
    if (changed === null) {
      deps.logger.info("Slack channel kind not confirmed; left as it was", {
        event: FOLLOW_LOGS[reason].unconfirmed,
        ...about,
        named,
      });
      return false;
    }
    deps.logger.info("Slack channel kind followed; sessions moved", {
      event: FOLLOW_LOGS[reason].changed,
      ...about,
      channel_kind: applied,
      binding: changed.binding,
      sessions_moved: changed.moves.length,
      sessions_skipped: changed.skipped.length,
      told: changed.told,
    });
    return changed.skipped.some((skip) => skip.reason === "share_changed");
  };
  // The rest is moved in this pass: on a retry a message finds the binding
  // already matching and would not ask for the move.
  if ((await move()) && (await move())) {
    throw new Error(
      "Slack channel kind change left sessions linked meanwhile; tried again",
    );
  }
}

/**
 * `followChannelKind` for a message in `channelId` that shows the channel is
 * otherwise than its binding says.
 */
export function messageKindFollower(
  deps: ChannelKindDeps,
  claim: Pick<SurfaceInboundClaim, "workspaceId" | "slackAppId" | "eventId">,
  agent: Pick<
    ChannelSessionPlace,
    "workspaceId" | "agentId" | "installationId"
  >,
  teamId: string,
  channelId: string,
): (named: ChannelKindNow) => Promise<void> {
  return (named) =>
    followChannelKind(
      deps,
      claim,
      { ...agent, teamId, channelId },
      named,
      "slack_message_channel_kind",
    );
}

/**
 * The `slack` role's handler for a channel made private or public, which
 * Slack tells as a message in it (`channel_convert_to_private`,
 * `channel_convert_to_public`): the channel's binding and its sessions follow
 * the new kind (`followChannelKind`). The message itself is no one's request
 * and goes no further. Every other event goes to `next`.
 *
 * Conversions can arrive out of order, so the kind applied is the one Slack
 * reports now, not the one the message names.
 */
export function createSlackChannelConversionHandler(
  deps: ChannelKindDeps & {
    agents: Pick<AgentIdentityStore, "resolveSlackEvent">;
    next: SlackInboundHandler;
  },
): SlackInboundHandler {
  return async (claim) => {
    const event = (claim.payload as { event?: unknown }).event;
    const parsed = conversionSchema.safeParse(event);
    if (!parsed.success) return deps.next(claim);
    const agent = await agentForSlackEvent(deps.agents, {
      appId: claim.appId,
      teamId: claim.teamId,
      agentId: claim.agentId,
    });
    if (agent.status === "dropped") return;
    await followChannelKind(
      deps,
      claim,
      {
        workspaceId: agent.workspaceId,
        agentId: agent.agentId,
        installationId: agent.installationId,
        teamId: claim.teamId,
        channelId: parsed.data.channel,
      },
      parsed.data.subtype === "channel_convert_to_private"
        ? "private_channel"
        : "public_channel",
      "slack_channel_converted",
    );
  };
}
