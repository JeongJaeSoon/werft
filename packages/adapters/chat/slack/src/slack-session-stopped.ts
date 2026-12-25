import { formatSurfaceRef, type SlackNotice } from "@werft-ai/contracts";
import {
  RETRYABLE_SESSION_CODES,
  SessionServiceError,
  type SessionStop,
  type ThreadSessionRouter,
} from "@werft-ai/platform";
import { z } from "zod";
import type { SlackBotApi } from "./slack-config-api.ts";
import {
  agentForSlackEvent,
  authorizeSlackInput,
  slackCallerOf,
} from "./slack-decision.ts";
import {
  type SlackInboundHandler,
  type SlackInboxLogger,
  slackInboundLastTry,
} from "./slack-inbox.ts";
import type { SlackNoticeSink } from "./slack-notice-sink.ts";
import { workStopNotice } from "./slack-work-stop.ts";

const SLACK_ID = /^[A-Z0-9]{2,32}$/;

const sessionStoppedSchema = z.object({
  type: z.literal("agent_session_stopped"),
  channel: z.string().regex(SLACK_ID),
  thread_ts: z.string().regex(/^\d+\.\d+$/),
  user: z.string().regex(SLACK_ID),
  /** An emoji on a message of the work, as the door reads one: not Slack's own. */
  emoji: z.literal(true).optional(),
});

/**
 * Slack's own stop button, shown while a thread's status is `processing`:
 * the same stop as the progress message's button, for whoever pressed it. The
 * thread's status follows the session, so nothing sets it here. An emoji that
 * stops is the same, but says nothing where there is nothing to stop. Every
 * other event goes to `next`.
 */
export function createSlackSessionStoppedHandler(
  deps: Parameters<typeof authorizeSlackInput>[0] & {
    threadSessions: Pick<ThreadSessionRouter, "route">;
    stops: Pick<SessionStop, "stop">;
    notices: Pick<SlackNoticeSink, "record">;
    slack: Pick<SlackBotApi, "userInfo">;
    botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
    connectUrl: string;
    logger: SlackInboxLogger;
    newRequestId?: () => string;
    next: SlackInboundHandler;
  },
): SlackInboundHandler {
  const newRequestId = deps.newRequestId ?? (() => crypto.randomUUID());
  return async (claim) => {
    const event = (claim.payload as { event?: { type?: unknown } }).event;
    if (event?.type !== "agent_session_stopped") return deps.next(claim);
    const parsed = sessionStoppedSchema.safeParse(event);
    if (!parsed.success) return;
    const { channel, thread_ts: threadTs, user: slackUserId } = parsed.data;
    const pressedOn = {
      appId: claim.appId,
      teamId: claim.teamId,
      agentId: claim.agentId,
    };
    const agent = await agentForSlackEvent(deps.agents, pressedOn);
    if (agent.status === "dropped") return;
    const tell = (reason: string, notice: SlackNotice) =>
      deps.notices.record({
        workspaceId: agent.workspaceId,
        agentId: agent.agentId,
        installationId: agent.installationId,
        slackAppId: claim.slackAppId,
        teamId: claim.teamId,
        channelId: channel,
        threadTs,
        slackUserId,
        reason,
        notice,
        onceKey: `${agent.installationId}:stop_button:${claim.eventId}`,
      });
    const route = await deps.threadSessions.route(
      agent.installationId,
      formatSurfaceRef(channel, threadTs),
    );
    if (route === "revoked") return;
    const { sessionId } = route;
    // A short answer of the agent, with no work behind it.
    if (sessionId === null) {
      if (parsed.data.emoji) return;
      await tell("nothing_to_stop", { message: "nothingToStop" });
      return;
    }
    const botToken = await deps.botToken(claim.workspaceId, claim.slackAppId);
    if (botToken === null) {
      throw new Error("The Slack app has no bot token stored");
    }
    const requestId = newRequestId();
    const decision = await authorizeSlackInput(deps, {
      event: pressedOn,
      user: await deps.slack.userInfo(botToken, slackUserId),
      action: "session.submit",
      channel: { id: channel, dm: channel.startsWith("D") },
      // Whether they may stop it is the stop's own to judge, and to say.
      resource: { kind: "session", id: sessionId },
      requestId,
      connectUrl: deps.connectUrl,
    });
    if (decision.status === "dropped") return;
    if (decision.decision.outcome !== "allow") {
      if (decision.decision.reason_code === "error") {
        throw new Error("Slack stop decision failed");
      }
      if (decision.notice !== null) {
        await tell(decision.decision.reason_code, decision.notice);
      }
      return;
    }
    let stopped: Awaited<ReturnType<typeof deps.stops.stop>>;
    try {
      stopped = await deps.stops.stop(
        slackCallerOf(decision, requestId),
        sessionId,
        // Slack's repeat of the event is the same stop.
        { idempotencyKey: `slack-stop:button:${claim.eventId}` },
      );
    } catch (error) {
      const final =
        error instanceof SessionServiceError &&
        !RETRYABLE_SESSION_CODES.has(error.code);
      if (!final && !slackInboundLastTry(claim.attempts)) throw error;
      await tell("stop_failed", {
        message: final ? "stopFailed" : "stopGaveUp",
      });
      if (final) return;
      throw error;
    }
    deps.logger.info("Slack stop button", {
      id: claim.id,
      event_id: claim.eventId,
      session_id: sessionId,
      outcome: stopped.outcome,
    });
    if (parsed.data.emoji && stopped.outcome === "nothing_running") return;
    const said = workStopNotice(stopped);
    if (said !== null) await tell(stopped.outcome, said);
  };
}
