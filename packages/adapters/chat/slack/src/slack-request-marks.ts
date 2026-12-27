import type { SlackStatusEmoji } from "@werft-ai/contracts";
import type { SlackBotSender, SlackSendResponse } from "./slack-config-api.ts";
import { type SlackInboxLogger, slackInboundBackoffMs } from "./slack-inbox.ts";
import {
  SLACK_PERMANENT_SEND_ERRORS,
  SLACK_SEND_MAX_ATTEMPTS,
} from "./slack-send-result.ts";

/** A message that asked for work whose emoji is not what its work is at. */
export type SlackRequestMark = {
  workspaceId: string;
  agentId: string;
  slackAppId: string;
  channelId: string;
  ts: string;
  wanted: SlackStatusEmoji | "none";
  /** The message holds just the wanted one already. */
  current: boolean;
  /** The agent's emoji the message may hold. */
  placed: SlackStatusEmoji[];
  tries: number;
};

type Outcome =
  | { kind: "shown" | "refused" }
  | { kind: "again"; afterMs: number };

export type SlackRequestMarks<Mark extends SlackRequestMark> = {
  due(limit: number): Promise<Mark[]>;
  /** Takes the mark for one try; false when another pass has it. */
  hold(mark: Mark): Promise<boolean>;
  settle(mark: Mark, outcome: Outcome): Promise<void>;
};

// Beside those that end any send: the message is gone, or takes no emoji.
const REFUSED: ReadonlySet<string> = new Set([
  ...SLACK_PERMANENT_SEND_ERRORS,
  "message_not_found",
  "no_item_specified",
  "bad_timestamp",
  "not_reactable",
  "thread_locked",
  "too_many_emoji",
  "too_many_reactions",
  "external_channel_migrating",
]);

const backoff = (mark: SlackRequestMark): Outcome => ({
  kind: "again",
  afterMs: slackInboundBackoffMs(mark.tries + 1),
});

/** Null once Slack holds what was asked for; else what comes of the try. */
function outcomeOf(
  mark: SlackRequestMark,
  answer: SlackSendResponse,
  done: string,
): Outcome | null {
  const body = answer.body as { ok?: unknown; error?: unknown } | null;
  if (body?.ok === true || body?.error === done) return null;
  if (answer.httpStatus === 429 || body?.error === "ratelimited") {
    const seconds = Number(answer.retryAfterHeader ?? "");
    return {
      kind: "again",
      afterMs: (Number.isFinite(seconds) && seconds > 0 ? seconds : 1) * 1000,
    };
  }
  return typeof body?.error === "string" && REFUSED.has(body.error)
    ? { kind: "refused" }
    : backoff(mark);
}

/**
 * Has each message that asked for work hold the one emoji its work is at: the
 * new one on first, then the agent's others off. Only the agent's own are ever
 * taken off. Nothing else waits on it, and an emoji Slack does not take
 * changes no work.
 */
export async function sweepSlackRequestMarks<
  Mark extends SlackRequestMark,
>(deps: {
  marks: SlackRequestMarks<Mark>;
  slack: Pick<SlackBotSender, "addReaction" | "removeReaction">;
  botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
  logger: Pick<SlackInboxLogger, "warn">;
  limit: number;
  /** No try starts past it. */
  deadline: number;
}): Promise<{ shown: number }> {
  const { addReaction, removeReaction } = deps.slack;
  if (addReaction === undefined || removeReaction === undefined) {
    return { shown: 0 };
  }
  // A message to hold none that still holds one is told of when Slack will not
  // take it off, or has not for as many tries as a send gets; those go on.
  const leftOn = (mark: Mark, outcome: Outcome, error: string): Outcome => {
    if (
      mark.wanted === "none" &&
      (outcome.kind === "refused" || mark.tries + 1 === SLACK_SEND_MAX_ATTEMPTS)
    ) {
      deps.logger.warn("Slack emoji of a request not taken off", {
        agent_id: mark.agentId,
        channel_id: mark.channelId,
        ts: mark.ts,
        error,
        gave_up: outcome.kind === "refused",
      });
    }
    return outcome;
  };
  const attempt = async (mark: Mark): Promise<Outcome> => {
    if (mark.current) return { kind: "shown" };
    const token = await deps.botToken(mark.workspaceId, mark.slackAppId);
    if (token === null) return leftOn(mark, { kind: "refused" }, "no_token");
    const at = { channelId: mark.channelId, ts: mark.ts };
    if (mark.wanted !== "none") {
      const refused = outcomeOf(
        mark,
        await addReaction(token, { ...at, name: mark.wanted }),
        "already_reacted",
      );
      if (refused !== null) return refused;
    }
    for (const name of mark.placed) {
      if (name === mark.wanted) continue;
      const answer = await removeReaction(token, { ...at, name });
      const refused = outcomeOf(mark, answer, "no_reaction");
      if (refused === null) continue;
      const { error } = (answer.body ?? {}) as { error?: unknown };
      // The emoji went with its message.
      if (error === "message_not_found") return refused;
      return leftOn(
        mark,
        refused,
        typeof error === "string" ? error : `http_${answer.httpStatus}`,
      );
    }
    return { kind: "shown" };
  };
  let shown = 0;
  for (const mark of await deps.marks.due(deps.limit)) {
    if (Date.now() >= deps.deadline) break;
    if (!(await deps.marks.hold(mark))) continue;
    let outcome: Outcome;
    try {
      outcome = await attempt(mark);
    } catch (error) {
      outcome = backoff(mark);
      deps.logger.warn("Slack emoji of a request not set", {
        agent_id: mark.agentId,
        channel_id: mark.channelId,
        error: error instanceof Error ? error.name : "error",
      });
    }
    if (outcome.kind === "shown" && !mark.current) shown += 1;
    await deps.marks.settle(mark, outcome);
  }
  return { shown };
}
