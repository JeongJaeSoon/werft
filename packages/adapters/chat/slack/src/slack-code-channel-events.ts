import {
  isChannelThread,
  SLACK_CHANNEL_THREAD_TS,
  SLACK_EMOJI_ASK_VALUES,
  type SlackBlockActionsPayload,
  type SlackEphemeralBlockActionsPayload,
  slackEmojiMeaning,
} from "@werft-ai/contracts";
import type {
  CodeChannelStore,
  SessionStop,
  SurfaceInboundClaim,
} from "@werft-ai/platform";
import { z } from "zod";
import type { CodeChannelGate } from "./slack-code-channel-gate.ts";
import {
  agentForSlackEvent,
  authorizeSlackInput,
  slackCallerOf,
} from "./slack-decision.ts";
import {
  SlackInboundDeferred,
  type SlackInboundHandler,
  type SlackInboxLogger,
} from "./slack-inbox.ts";
import { mentionsBot } from "./slack-mention.ts";
import type { SlackNoticeSink } from "./slack-notice-sink.ts";

/** How soon an event of a channel that may be one opening is looked at again. */
const OPENING_RECHECK_MS = 1_000;

type SlackEvent = { type: string } & Record<string, unknown>;

const EMOJI_ASKS: ReadonlySet<string> = new Set(SLACK_EMOJI_ASK_VALUES);
const SAID = new Set(["message", "app_mention"]);
// What names a thread, and in a code channel names the channel instead.
const PLACED = new Set([...SAID, "agent_session_stopped"]);
const SHUT = new Set([
  "channel_archive",
  "group_archive",
  "channel_deleted",
  "group_deleted",
]);

/**
 * The event as Werft reads it. A code channel is one thread to it: whatever
 * is said there, in a thread or not, goes to the channel's work. Any other
 * channel's event is as Slack sent it.
 */
export async function placeInCodeChannel<E extends SlackEvent>(
  store: Pick<CodeChannelStore, "isOpen">,
  app: { appId: string; teamId: string },
  event: E,
): Promise<E> {
  const { channel } = event;
  return PLACED.has(event.type) &&
    typeof channel === "string" &&
    !channel.startsWith("D") &&
    !(
      typeof event.thread_ts === "string" && isChannelThread(event.thread_ts)
    ) &&
    (await store.isOpen(app, channel))
    ? { ...event, thread_ts: SLACK_CHANNEL_THREAD_TS }
    : event;
}

/** A press on a post of a code channel, as one in its thread. */
export async function pressInCodeChannel(
  deps: { codeChannels?: Pick<CodeChannelStore, "isOpen"> },
  app: { appId: string },
  payload: SlackBlockActionsPayload,
): Promise<SlackBlockActionsPayload> {
  const at = { appId: app.appId, teamId: payload.team.id };
  return !payload.channel.id.startsWith("D") &&
    (await deps.codeChannels?.isOpen(at, payload.channel.id)) === true
    ? {
        ...payload,
        message: { ...payload.message, thread_ts: SLACK_CHANNEL_THREAD_TS },
      }
    : payload;
}

/** The same for a press on what one person alone sees there. */
export async function alonePressInCodeChannel(
  deps: { codeChannels?: Pick<CodeChannelStore, "isOpen"> },
  app: { appId: string },
  payload: SlackEphemeralBlockActionsPayload,
): Promise<SlackEphemeralBlockActionsPayload> {
  const at = { appId: app.appId, teamId: payload.team.id };
  return !payload.channel.id.startsWith("D") &&
    (await deps.codeChannels?.isOpen(at, payload.channel.id)) === true
    ? {
        ...payload,
        container: { ...payload.container, thread_ts: SLACK_CHANNEL_THREAD_TS },
      }
    : payload;
}

const saidSchema = z.object({
  type: z.enum(["message", "app_mention"]),
  channel: z.string(),
  user: z.string(),
  ts: z.string(),
  text: z.string().default(""),
  thread_ts: z.string().optional(),
  bot_id: z.string().optional(),
});

const eventOf = (claim: SurfaceInboundClaim): SlackEvent | null => {
  const { event } = claim.payload as { event?: Record<string, unknown> };
  return typeof event?.type === "string" ? (event as SlackEvent) : null;
};

/**
 * Before the session handler. A message in the thread work left for a code
 * channel goes to that work only while everyone in the code channel is in the
 * thread's channel: otherwise, or when Slack did not say, a mention's writer
 * is told so, and none of it is given to the session.
 */
export function createSlackCodeChannelInput(deps: {
  codeChannels: Pick<CodeChannelStore, "isOpen" | "movedLink">;
  gate: Pick<CodeChannelGate, "ofLink">;
  agents: Parameters<typeof agentForSlackEvent>[0];
  notices: Pick<SlackNoticeSink, "record">;
  logger: Pick<SlackInboxLogger, "info">;
  next: SlackInboundHandler;
}): SlackInboundHandler {
  return async (claim) => {
    const sent = eventOf(claim);
    if (sent === null) return deps.next(claim);
    const event = await placeInCodeChannel(deps.codeChannels, claim, sent);
    if (event !== sent) {
      return deps.next({ ...claim, payload: { ...claim.payload, event } });
    }
    const said = saidSchema.safeParse(event);
    if (!said.success || said.data.thread_ts === undefined) {
      return deps.next(claim);
    }
    const { channel, thread_ts: threadTs, user, ts, text } = said.data;
    const linkId = await deps.codeChannels.movedLink(claim, channel, threadTs);
    if (linkId === null || (await deps.gate.ofLink(linkId)) === "yes") {
      return deps.next(claim);
    }
    deps.logger.info("Slack input kept from work in a code channel", {
      id: claim.id,
      event_id: claim.eventId,
      channel_id: channel,
    });
    const agent = await agentForSlackEvent(deps.agents, claim);
    if (
      agent.status === "dropped" ||
      said.data.bot_id !== undefined ||
      user === agent.botUserId ||
      !mentionsBot(text, agent.botUserId)
    ) {
      return;
    }
    await deps.notices.record({
      workspaceId: agent.workspaceId,
      agentId: agent.agentId,
      installationId: agent.installationId,
      slackAppId: claim.slackAppId,
      teamId: claim.teamId,
      channelId: channel,
      threadTs,
      slackUserId: user,
      reason: "code_channel_audience",
      notice: { message: "codeChannelInputHeld" },
      onceKey: `${agent.installationId}:code_channel_input:${channel}:${ts}`,
    });
  };
}

/** An emoji that asks for work, on a post. */
const reactedSchema = z.object({
  type: z.literal("reaction_added"),
  user: z.string(),
  reaction: z
    .string()
    .refine((name) => EMOJI_ASKS.has(slackEmojiMeaning(name) ?? "")),
  item: z.object({ channel: z.string() }),
});

const joinedSchema = z.object({
  type: z.literal("member_joined_channel"),
  channel: z.string(),
  user: z.string(),
});

/**
 * Ahead of every other handler. Opening a code channel has Slack invite the
 * agent and post what the thread said there, which would read as a channel
 * the agent was brought to and as someone calling it: neither is heard, and
 * nothing is said of them. A person who archives or deletes the channel only
 * stops its work, which goes back to its thread.
 */
export function createSlackCodeChannelEvents(
  deps: Omit<Parameters<typeof authorizeSlackInput>[0], "agents"> & {
    codeChannels: Pick<CodeChannelStore, "channelOf" | "returnToThread">;
    agents: Parameters<typeof agentForSlackEvent>[0];
    stops: Pick<SessionStop, "stop" | "stopArchived">;
    notices: Pick<SlackNoticeSink, "record">;
    slack: {
      userInfo(
        botToken: string,
        userId: string,
      ): Promise<Parameters<typeof authorizeSlackInput>[1]["user"]>;
    };
    botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
    connectUrl: string;
    logger: Pick<SlackInboxLogger, "info" | "warn">;
    newRequestId?: () => string;
    next: SlackInboundHandler;
  },
): SlackInboundHandler {
  const newRequestId = deps.newRequestId ?? (() => crypto.randomUUID());

  // As whoever archived the channel, when they may stop the work; else as no
  // one, for the archive. It is stopped either way: nobody reads its channel.
  async function stopReturned(
    claim: SurfaceInboundClaim,
    channel: string,
    by: unknown,
    back: NonNullable<Awaited<ReturnType<CodeChannelStore["returnToThread"]>>>,
  ): Promise<void> {
    const slackUserId = typeof by === "string" ? by : null;
    const caller =
      slackUserId === null
        ? null
        : await mayStop(claim, slackUserId, {
            channel,
            sessionId: back.sessionId,
          }).catch((error: unknown) => {
            deps.logger.warn("Who archived a code channel is not known", {
              session_id: back.sessionId,
              error: error instanceof Error ? error.message : String(error),
            });
            return null;
          });
    const key = `slack-stop:archive:${claim.eventId}`;
    let outcome: string =
      caller === null
        ? "not_permitted"
        : (
            await deps.stops.stop(caller, back.sessionId, {
              idempotencyKey: key,
            })
          ).outcome;
    if (outcome === "not_permitted" || outcome === "restricted") {
      outcome = await deps.stops.stopArchived(
        claim.workspaceId,
        back.sessionId,
        {
          idempotencyKey: `${key}:unasked`,
          archivedBySlackUserId: slackUserId,
        },
      );
    }
    deps.logger.info("Work stopped as its code channel was archived", {
      session_id: back.sessionId,
      outcome,
    });
  }

  /**
   * The person as one who stops the work, asked of `channel`, the archived one
   * the event names; null for one who may not.
   */
  async function mayStop(
    claim: SurfaceInboundClaim,
    slackUserId: string,
    { channel, sessionId }: { channel: string; sessionId: string },
  ): Promise<ReturnType<typeof slackCallerOf> | null> {
    const botToken = await deps.botToken(claim.workspaceId, claim.slackAppId);
    if (botToken === null) return null;
    const requestId = newRequestId();
    const decision = await authorizeSlackInput(deps, {
      event: {
        appId: claim.appId,
        teamId: claim.teamId,
        agentId: claim.agentId,
      },
      user: await deps.slack.userInfo(botToken, slackUserId),
      action: "session.submit",
      channel: { id: channel, dm: false },
      resource: {
        kind: "session",
        id: sessionId,
        sessionAct: "control",
      },
      requestId,
      connectUrl: deps.connectUrl,
    });
    return decision.status === "dropped" ||
      decision.decision.outcome !== "allow"
      ? null
      : slackCallerOf(decision, requestId);
  }

  /** The work of `channel` is over: whoever asks for more there is told so. */
  async function tellOver(
    claim: SurfaceInboundClaim,
    channel: string,
    slackUserId: string,
  ): Promise<void> {
    const agent = await agentForSlackEvent(deps.agents, claim);
    if (agent.status === "dropped" || slackUserId === agent.botUserId) return;
    await deps.notices.record({
      workspaceId: agent.workspaceId,
      agentId: agent.agentId,
      installationId: agent.installationId,
      slackAppId: claim.slackAppId,
      teamId: claim.teamId,
      channelId: channel,
      threadTs: SLACK_CHANNEL_THREAD_TS,
      slackUserId,
      reason: "code_channel_over",
      notice: { message: "codeChannelOver" },
      onceKey: `${agent.installationId}:code_channel_over:${channel}:${slackUserId}`,
    });
  }

  return async (claim) => {
    const event = eventOf(claim);
    const reacted = reactedSchema.safeParse(event);
    if (reacted.success) {
      const { user, item } = reacted.data;
      const at = await deps.codeChannels.channelOf(claim, item.channel);
      return at === null || at === "opening" || at.open || at.hidden
        ? deps.next(claim)
        : tellOver(claim, item.channel, user);
    }
    const channel = event?.channel;
    if (
      event === null ||
      typeof channel !== "string" ||
      channel.startsWith("D")
    ) {
      return deps.next(claim);
    }
    if (SHUT.has(event.type)) {
      const back = await deps.codeChannels.returnToThread(
        claim,
        channel,
        claim.receivedAt,
      );
      if (back !== null) {
        await stopReturned(claim, channel, event.user, back);
      }
      return deps.next(claim);
    }
    const joined = joinedSchema.safeParse(event);
    if (!SAID.has(event.type) && !joined.success) return deps.next(claim);
    const at = await deps.codeChannels.channelOf(claim, channel);
    if (at === null) return deps.next(claim);
    if (at === "opening") throw new SlackInboundDeferred(OPENING_RECHECK_MS);
    if (joined.success) {
      const agent = await agentForSlackEvent(deps.agents, claim);
      return agent.status !== "dropped" && agent.botUserId === joined.data.user
        ? undefined
        : deps.next(claim);
    }
    const said = saidSchema.safeParse(event);
    if (!said.success) return deps.next(claim);
    if (Number(said.data.ts) * 1000 <= at.openedAt.getTime()) return;
    // Of hidden work the next one says so, over or not.
    if (at.open || at.hidden) return deps.next(claim);
    // The work is over: a channel being archived, or opened again since,
    // starts none.
    if (said.data.bot_id !== undefined) return;
    await tellOver(claim, channel, said.data.user);
  };
}
