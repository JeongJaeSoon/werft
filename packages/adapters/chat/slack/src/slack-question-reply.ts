import {
  type BoundReplyStore,
  type Caller,
  type PendingRequestService,
  REPLY_ANSWER_KEY,
  RETRYABLE_SESSION_CODES,
  SessionServiceError,
  type SourcePlace,
} from "@werft-ai/platform";
import type { SlackInboxLogger } from "./slack-inbox.ts";

export type QuestionReplyDeps = {
  boundReplies: Pick<BoundReplyStore, "repliedQuestion">;
  /** Takes a reply as the answer to what the work asked. */
  pending: Pick<PendingRequestService, "answer">;
  logger: SlackInboxLogger;
};

/**
 * Takes what a person wrote to the agent as the answer to the question its
 * work waits on, in their own words; true once it is. False when nothing is
 * asked, or this person may not answer it there: the reply is the work's next
 * input then. An approval is never given in words.
 */
export async function answersQuestion(
  deps: QuestionReplyDeps,
  reply: {
    caller: Caller;
    sessionId: string;
    text: string;
    channel: Pick<SourcePlace, "teamId" | "channelId">;
    ts: string;
    /** The posts whose words go with it. */
    beside: readonly string[];
  },
): Promise<boolean> {
  const { teamId, channelId } = reply.channel;
  // One post answers once, however often its event is looked at.
  const answerKey = `${REPLY_ANSWER_KEY}${teamId}:${channelId}:${reply.ts}`;
  const asked = await deps.boundReplies.repliedQuestion(
    reply.sessionId,
    answerKey,
  );
  if (asked === null) return false;
  const ids = {
    session_id: reply.sessionId,
    request_id: asked.requestId,
    channel_id: channelId,
    ts: reply.ts,
  };
  try {
    await deps.pending.answer(reply.caller, reply.sessionId, {
      idempotencyKey: answerKey,
      body: {
        request_id: asked.requestId,
        kind: "question",
        answers: asked.questionIds.map((question_id) => ({
          question_id,
          selected_option_ids: [],
          free_text: reply.text,
        })),
      },
      channelId,
      posts: [...new Set([reply.ts, ...reply.beside])].map((ts) => ({
        teamId,
        channelId,
        ts,
      })),
    });
  } catch (error) {
    if (
      !(error instanceof SessionServiceError) ||
      RETRYABLE_SESSION_CODES.has(error.code)
    ) {
      throw error;
    }
    // The same post answered before, read with other words beside it then.
    if (error.code === "IDEMPOTENCY_CONFLICT") return true;
    deps.logger.info("Slack reply is no answer; taken as input", {
      ...ids,
      code: error.code,
    });
    return false;
  }
  deps.logger.info("Slack reply answers the work's question", ids);
  return true;
}
