import type { SurfaceMembership } from "@werft-ai/contracts";
import type {
  AgentIdentityStore,
  AgentWelcomable,
  ChannelArchivedReadable,
  ChannelIntroductionStore,
  ChannelJoinable,
  SurfaceChannelLifecycle,
  SurfaceInboundClaim,
} from "@werft-ai/platform";
import { z } from "zod";
import { SlackApiError, type SlackBotApi } from "./slack-config-api.ts";
import { agentForSlackEvent } from "./slack-decision.ts";
import type { SlackInboundHandler } from "./slack-inbox.ts";

// Slack refusing the token or the app, not saying the bot is out: the
// console shows these apart from a missing invite.
const CONFIG_ERRORS = new Set([
  "missing_scope",
  "not_authed",
  "invalid_auth",
  "account_inactive",
  "token_revoked",
  "token_expired",
  "no_permission",
  "not_allowed_token_type",
  "ekm_access_denied",
]);

/** Slack answered that it takes nothing from this token or app as it is. */
export const isTokenRefused = (error: unknown): boolean =>
  error instanceof SlackApiError &&
  error.answered &&
  CONFIG_ERRORS.has(error.code);

const JOINED: SurfaceMembership = { state: "joined", error: null };

function refused(
  error: unknown,
  otherwise: "awaiting_invite" | "join_failed",
): SurfaceMembership | null {
  // No answer, or a rate limit: nothing is known, so nothing is recorded.
  if (
    !(error instanceof SlackApiError) ||
    !error.answered ||
    error.code === "ratelimited"
  ) {
    return null;
  }
  if (CONFIG_ERRORS.has(error.code)) {
    return { state: "config_error", error: error.code };
  }
  return { state: otherwise, error: error.code };
}

/**
 * Asks Slack whether the bot is in the channel and joins it when it is
 * public and `mayJoin` allows; `mayJoin` is asked after Slack answered, just
 * before the join. A private channel waits for an invite
 * (`member_joined_channel`). Null when Slack could not be asked; joining
 * twice is harmless.
 */
export async function joinSlackChannel(
  slack: Pick<SlackBotApi, "channelMembership" | "joinChannel">,
  botToken: string,
  channelId: string,
  mayJoin: () => boolean | Promise<boolean> = () => true,
): Promise<SurfaceMembership | null> {
  let seen: Awaited<ReturnType<SlackBotApi["channelMembership"]>>;
  try {
    seen = await slack.channelMembership(botToken, channelId);
  } catch (error) {
    // A private channel the bot is not in is one it cannot see.
    return refused(error, "awaiting_invite");
  }
  if (seen.isArchived) return { state: "join_failed", error: "is_archived" };
  if (seen.isMember) return JOINED;
  if (seen.kind !== "public_channel" || !(await mayJoin())) {
    return { state: "awaiting_invite", error: null };
  }
  try {
    await slack.joinChannel(botToken, channelId);
  } catch (error) {
    return refused(error, "join_failed");
  }
  return JOINED;
}

const memberJoinedSchema = z.object({
  type: z.literal("member_joined_channel"),
  user: z.string().min(1),
  channel: z.string().min(1),
  inviter: z.string().min(1).optional(),
});

// Slackbot's own account, which Slack does not mark as a bot.
const SLACKBOT_USER_ID = "USLACKBOT";

/**
 * Whether the Slack user who invited the bot is a person: an app's bot user
 * and Slackbot are not. One Slack refused to describe counts as no person; a
 * rate limit or no answer throws, so the event is tried again.
 */
export async function invitedByPerson(
  slack: Pick<SlackBotApi, "userInfo">,
  botToken: string,
  inviter: string,
  botUserId: string,
): Promise<boolean> {
  if (inviter === botUserId || inviter === SLACKBOT_USER_ID) return false;
  try {
    const user = await slack.userInfo(botToken, inviter);
    return user.is_bot !== true && user.deleted !== true;
  } catch (error) {
    if (
      error instanceof SlackApiError &&
      error.answered &&
      error.code !== "ratelimited"
    ) {
      return false;
    }
    throw error;
  }
}

/**
 * The `slack` role's handler for `member_joined_channel`: when the one who
 * joined is this app's bot, the channel is bound if it was not (an invite
 * is how a person adds the agent to a channel), the binding is `joined`, a
 * channel the bot had left waits for approval again, and a home hears the
 * welcome it was waiting for. A person's invite writes the channel's one
 * introduction, at the step its binding allows. Every other event goes
 * to `next`.
 */
export function createSlackMemberJoinedHandler(deps: {
  agents: Pick<AgentIdentityStore, "resolveSlackEvent">;
  bindings: Pick<
    SurfaceChannelLifecycle,
    | "ensureInvitedChannel"
    | "observeLifecycle"
    | "recordJoin"
    | "requireApproval"
  >;
  welcome: Pick<AgentWelcomable, "welcome">;
  introductions: Pick<ChannelIntroductionStore, "claim">;
  slack: Pick<SlackBotApi, "channelKind" | "userInfo">;
  botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
  next: SlackInboundHandler;
}): SlackInboundHandler {
  return async (claim) => {
    const parsed = memberJoinedSchema.safeParse(
      (claim.payload as { event?: unknown }).event,
    );
    if (!parsed.success) return deps.next(claim);
    const agent = await agentForSlackEvent(deps.agents, {
      appId: claim.appId,
      teamId: claim.teamId,
      agentId: claim.agentId,
    });
    if (agent.status === "dropped" || parsed.data.user !== agent.botUserId) {
      return;
    }
    const { channel } = parsed.data;
    // A join that a later leave already overtook must not revive the channel.
    if (
      !(await deps.bindings.observeLifecycle(
        agent.installationId,
        channel,
        lifecycleTime(claim),
      ))
    ) {
      return;
    }
    const botToken = await deps.botToken(claim.workspaceId, claim.slackAppId);
    if (botToken === null) {
      throw new Error("The Slack app has no bot token stored");
    }
    const kind = await deps.slack.channelKind(botToken, channel);
    if (kind === "dm") return;
    let binding = await deps.bindings.ensureInvitedChannel(
      agent.installationId,
      channel,
      kind,
    );
    // A `left` or `gone` binding passes: recordJoin brings it back when
    // this join is newer than the leave.
    if (
      binding === null ||
      (binding.status !== "ready" &&
        binding.status !== "pending_approval" &&
        binding.status !== "left" &&
        binding.status !== "gone")
    ) {
      return;
    }
    if (
      binding.status === "ready" &&
      binding.channelKind === "public_channel" &&
      kind === "private_channel"
    ) {
      binding = (await deps.bindings.requireApproval(binding.id)) ?? binding;
    }
    const at = lifecycleTime(claim);
    // A leave noted since the check above wins: no membership, no welcome.
    const recorded = await deps.bindings.recordJoin(
      agent.installationId,
      channel,
      binding.id,
      at,
      kind,
    );
    if (!recorded) return;
    if (binding.home && binding.status === "ready") {
      await deps.welcome.welcome(binding.workspaceId, binding.agentId, {
        ask: false,
      });
    }
    // Slack names no inviter when the bot joined on its own
    // (`conversations.join`, a console save): no person asked for it.
    const { inviter } = parsed.data;
    if (
      inviter !== undefined &&
      (await invitedByPerson(deps.slack, botToken, inviter, agent.botUserId))
    ) {
      await deps.introductions.claim({
        installationId: agent.installationId,
        channelId: channel,
        inviterSlackUserId: inviter,
      });
    }
  };
}

const memberLeftSchema = z.union([
  z.object({
    type: z.literal("member_left_channel"),
    user: z.string().min(1),
    channel: z.string().min(1),
  }),
  // Sent to the bot itself, so it names no user: the one who left is the
  // bot whose app received it.
  z.object({
    type: z.enum(["channel_left", "group_left"]),
    channel: z.string().min(1),
  }),
]);

// join and leave events carry no `ts`; `event_ts` ("<seconds>.<micros>") is
// the time Slack stamped them, and the envelope's time is the fallback. An
// integer of microseconds, since a Date would tie two events in one ms.
export function lifecycleTime(claim: SurfaceInboundClaim): number | null {
  const stamp = (claim.payload.event as { event_ts?: unknown } | undefined)
    ?.event_ts;
  const parts =
    typeof stamp === "string"
      ? /^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(stamp)
      : null;
  if (parts) {
    const us =
      Number(parts[1]) * 1_000_000 + Number((parts[2] ?? "").padEnd(6, "0"));
    // Past 2^53 two stamps would collapse into one number and mis-order.
    if (Number.isSafeInteger(us)) return us;
  }
  return claim.eventTime === null ? null : claim.eventTime.getTime() * 1000;
}

/**
 * The `slack` role's handler for the bot leaving a channel (it was removed,
 * or left): `channel_left` or `group_left`, or `member_left_channel` naming
 * this app's bot. A private channel's binding becomes `left`: inactive until
 * the bot is invited again, and then it waits for approval, so the old
 * approval does not come back. A public channel's binding waits for an
 * invite. Every other event goes to `next`.
 */
export function createSlackMemberLeftHandler(deps: {
  agents: Pick<AgentIdentityStore, "resolveSlackEvent">;
  bindings: Pick<SurfaceChannelLifecycle, "botLeft">;
  next: SlackInboundHandler;
}): SlackInboundHandler {
  return async (claim) => {
    const parsed = memberLeftSchema.safeParse(
      (claim.payload as { event?: unknown }).event,
    );
    if (!parsed.success) return deps.next(claim);
    const agent = await agentForSlackEvent(deps.agents, {
      appId: claim.appId,
      teamId: claim.teamId,
      agentId: claim.agentId,
    });
    if (
      agent.status === "dropped" ||
      (parsed.data.type === "member_left_channel" &&
        parsed.data.user !== agent.botUserId)
    ) {
      return;
    }
    await deps.bindings.botLeft(
      agent.installationId,
      parsed.data.channel,
      lifecycleTime(claim),
    );
  };
}

/** Asks Slack, with the agent's own bot, whether a channel is archived now. */
export function createSlackArchivedCheck(deps: {
  slack: Pick<SlackBotApi, "channelMembership">;
  botToken(workspaceId: string, agentId: string): Promise<string | null>;
}): ChannelArchivedReadable {
  return async (workspaceId, agentId, channelId) => {
    const held = await deps.botToken(workspaceId, agentId);
    if (held === null) throw new Error("The agent has no Slack bot token");
    return (await deps.slack.channelMembership(held, channelId)).isArchived;
  };
}

/**
 * Joins a live channel binding's channel and records what Slack said on
 * the binding, and hands back what the binding holds then. Null, and nothing
 * recorded, for the DM row, a binding that is off, an app with no bot token,
 * or a Slack that did not answer.
 */
export function createSlackChannelJoiner(deps: {
  bindings: Pick<
    SurfaceChannelLifecycle,
    "setMembership" | "botRemovedFrom" | "lastLeaveNoted" | "channelNotFound"
  >;
  slack: Pick<SlackBotApi, "channelMembership" | "joinChannel">;
  botToken(workspaceId: string, agentId: string): Promise<string | null>;
}): ChannelJoinable {
  return async (binding) => {
    const { channelId, installationId } = binding;
    if (channelId === null || binding.mode === "off") return null;
    const botToken = await deps.botToken(binding.workspaceId, binding.agentId);
    if (botToken === null) return null;
    // A person removed the bot from this public channel, so only an invite
    // brings it back, not a release going live, a reinstall or a settings
    // change. Slack is still asked, so an invite whose event was lost shows.
    // The removal is read from the channel's event record, which a Slack
    // error recorded on the membership does not erase, and only once Slack
    // answered, so a leave noted while the question was out still counts.
    // A leave Slack delivers after the join call cannot be seen here at all.
    // The newest leave noted before the question guards the write: a leave
    // noted meanwhile drops this answer, even where the membership it left
    // is the one this run read.
    const leaveNoted =
      installationId === null
        ? undefined
        : await deps.bindings.lastLeaveNoted(installationId, channelId);
    const mayJoin = async () =>
      !(
        (binding.membership?.state === "awaiting_invite" &&
          binding.membership.error === null) ||
        (installationId !== null &&
          (await deps.bindings.botRemovedFrom(installationId, channelId)))
      );
    const askedAt = Date.now() * 1000;
    const membership = await joinSlackChannel(
      deps.slack,
      botToken,
      channelId,
      mayJoin,
    );
    // Slack not finding the channel: a public one was deleted, a private one
    // may also have lost the bot. The store tells the two apart; a binding
    // it changes takes no membership answer, nor does one the bot joined
    // after Slack was asked (`stale`).
    if (
      membership?.error === "channel_not_found" &&
      installationId !== null &&
      (await deps.bindings.channelNotFound(
        installationId,
        channelId,
        askedAt,
      )) !== "unchanged"
    ) {
      return membership;
    }
    if (
      membership !== null &&
      (binding.membership?.state !== membership.state ||
        binding.membership.error !== membership.error)
    ) {
      // An invite or a leave recorded meanwhile stands, and is the answer.
      return deps.bindings.setMembership(
        binding.id,
        membership,
        binding.membership,
        leaveNoted,
      );
    }
    return membership;
  };
}
