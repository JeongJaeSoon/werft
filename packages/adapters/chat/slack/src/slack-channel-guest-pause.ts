import {
  type AgentIdentityStore,
  agentForSlackEvent,
  type SurfaceGuestPauseStore,
} from "@werft-ai/platform";
import { z } from "zod";
import type {
  ChannelGuests,
  SlackGuestQuestion,
} from "./slack-channel-guests.ts";
import type { SlackInboundHandler, SlackInboxLogger } from "./slack-inbox.ts";

/** How long a member event waits for the channel's member list to be read. */
export const SLACK_GUEST_PAUSE_SETTLE_MS = 5_000;

const memberEventSchema = z.object({
  type: z.enum(["member_joined_channel", "member_left_channel"]),
  channel: z.string().min(1),
});

/**
 * Pauses a channel's agent account when a member event leaves a guest or a
 * person of another organization in it, and, when one leaves a paused
 * channel with none, tells the agent's admins. Only `present` pauses and only
 * `absent` tells: `unknown` does neither. The event always goes on to `next`
 * first, and a failure here is logged, never the event's.
 */
export function createSlackGuestPauseHandler(deps: {
  agents: Pick<AgentIdentityStore, "resolveSlackEvent">;
  pauses: SurfaceGuestPauseStore;
  guests(question: SlackGuestQuestion): Promise<ChannelGuests>;
  /** Settles once the member lists being read are in. */
  membersSettled(): Promise<void>;
  logger: Pick<SlackInboxLogger, "warn">;
  settleMs?: number;
  next: SlackInboundHandler;
}): SlackInboundHandler {
  const settleMs = deps.settleMs ?? SLACK_GUEST_PAUSE_SETTLE_MS;

  async function check(
    question: SlackGuestQuestion,
    left: boolean,
  ): Promise<void> {
    const account = await deps.pauses.agentAccountOf(question);
    if (account === null || !account.on) return;
    if (account.guestPausedAt !== null && !left) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      deps.membersSettled(),
      new Promise<void>((done) => {
        timer = setTimeout(done, settleMs);
      }),
    ]).finally(() => clearTimeout(timer));
    const guests = await deps.guests(question);
    if (guests === "present" && account.guestPausedAt === null) {
      await deps.pauses.pause(question);
    } else if (guests === "absent" && account.guestPausedAt !== null) {
      await deps.pauses.guestsLeft(question);
    }
  }

  return async (claim) => {
    const handled = await deps.next(claim);
    const parsed = memberEventSchema.safeParse(
      (claim.payload as { event?: unknown }).event,
    );
    if (!parsed.success) return handled;
    try {
      const agent = await agentForSlackEvent(deps.agents, {
        appId: claim.appId,
        teamId: claim.teamId,
        agentId: claim.agentId,
      });
      if (agent.status !== "resolved") return handled;
      await check(
        {
          workspaceId: agent.workspaceId,
          agentId: agent.agentId,
          installationId: agent.installationId,
          channelId: parsed.data.channel,
          teamId: claim.teamId,
        },
        parsed.data.type === "member_left_channel",
      );
    } catch (error) {
      deps.logger.warn("Slack guest pause failed", {
        event: "slack.guest_pause.failed",
        channel_id: parsed.data.channel,
        error: error instanceof Error ? error.name : "unknown",
      });
    }
    return handled;
  };
}
