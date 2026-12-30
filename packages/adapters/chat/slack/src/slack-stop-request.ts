import type { SlackNotice } from "@werft-ai/contracts";
import {
  type Caller,
  RETRYABLE_SESSION_CODES,
  SessionServiceError,
} from "@werft-ai/platform";
import { SlackInboundDropped, slackInboundLastTry } from "./slack-inbox.ts";
import type { SlackSessionHandlerDeps } from "./slack-session-handler-deps.ts";
import { closedNotice, stoppedNotice } from "./slack-stopped-work.ts";

type Here = Omit<
  Parameters<SlackSessionHandlerDeps["notices"]["record"]>[0],
  "slackUserId" | "reason" | "notice" | "onceKey"
>;

/** What a post that may be a stop word alone has stopped, or stops, besides. */
export function stopWordOf(
  deps: Pick<
    SlackSessionHandlerDeps,
    "stops" | "notices" | "sessionLinks" | "threadConversations"
  >,
  post: {
    /** A person's, and nothing but the word. */
    alone: boolean;
    here: Here & { threadTs: string };
    surfaceRef: string;
    ts: string;
    slackUserId: string;
    stopKey: string;
  },
) {
  const { here, surfaceRef, slackUserId } = post;
  let before: Promise<boolean> | undefined;
  return {
    /**
     * Its stop was made in work this thread has closed since: the post read
     * again, by its other event or by a retry of the pass that lost its lease
     * after the stop. It is done, whatever the thread holds now: taken on, it
     * would be held for judgment, a mention of the thread, or a stop of the
     * work opened there since. A new stop word is another post, under another
     * key.
     */
    madeBefore(): Promise<boolean> {
      before ??= post.alone
        ? deps.sessionLinks
            .closedSessions(here.installationId, surfaceRef)
            .then((sessionIds) =>
              deps.stops.stoppedBefore(sessionIds, {
                idempotencyKey: post.stopKey,
              }),
            )
        : Promise.resolve(false);
      return before;
    },
    /** Stops what the thread's conversation had others do for its writer. */
    async stopHandedOn(): Promise<boolean> {
      if (!post.alone) return false;
      return deps.threadConversations.stopHandedOn(
        {
          agentId: here.agentId,
          teamId: here.teamId,
          channelId: here.channelId,
          threadTs: here.threadTs,
        },
        slackUserId,
        await deps.notices.threadEntry({
          ...here,
          sessionId: null,
          sessionLinkId: null,
          notice: stoppedNotice({ outcome: "stopped", cancelled: 0 }),
          onceKey: `${here.installationId}:${surfaceRef}:stop:${post.ts}`,
          readerSlackUserId: slackUserId,
        }),
      );
    },
  };
}

/**
 * Stops the thread's work for the person who wrote the stop word and says so
 * in the thread, or to them alone that they may not. False when the message
 * is input after all: the work closed.
 */
export async function stopThreadWork(
  deps: Pick<
    SlackSessionHandlerDeps,
    "stops" | "notices" | "boundReplies" | "logger"
  >,
  word: {
    caller: Caller;
    session: { id: string; linkId: string };
    here: Here;
    surfaceRef: string;
    ts: string;
    slackUserId: string;
    /** The stop's: the post's two events and every retry of them are one. */
    stopKey: string;
    attempts: number;
    ids: Record<string, unknown>;
    /** The word stopped work the thread handed on, and the thread heard so. */
    handedOnStopped: boolean;
    /** Their writer has been told what became of the word. */
    told: () => void;
  },
): Promise<boolean> {
  const { here, slackUserId, surfaceRef } = word;
  const ids = { ...word.ids, session_id: word.session.id };
  const tell = (
    reason: string,
    notice: SlackNotice,
    key: "stop" | "stop_failed" = "stop",
  ) =>
    deps.notices.record({
      ...here,
      slackUserId,
      reason,
      notice,
      onceKey: `${here.installationId}:${surfaceRef}:${slackUserId}:${key}:${word.ts}`,
    });
  // Input queued until now is cancelled: the thread's earlier posts are in,
  // and its later ones wait for this event's lease.
  let stopped: Awaited<ReturnType<typeof deps.stops.stop>>;
  try {
    stopped = await deps.stops.stop(word.caller, word.session.id, {
      idempotencyKey: word.stopKey,
    });
  } catch (error) {
    const refused =
      error instanceof SessionServiceError &&
      !RETRYABLE_SESSION_CODES.has(error.code)
        ? error.code
        : null;
    // What may clear is tried again, and told only on the last try: after it
    // the row ends `failed` and the writer would hear nothing. A refusal
    // waiting cannot clear is told at once, and the thread's next post is not
    // held behind five more tries.
    if (refused === null && !slackInboundLastTry(word.attempts)) throw error;
    if (refused !== null) {
      deps.logger.info("Slack stop request refused", { ...ids, code: refused });
    }
    await tell(
      "stop_failed",
      { message: refused === null ? "stopGaveUp" : "stopFailed" },
      "stop_failed",
    );
    word.told();
    if (refused === null) throw error;
    throw new SlackInboundDropped("stop_failed");
  }
  deps.logger.info("Slack stop request", {
    ...ids,
    outcome: stopped.outcome,
    ...(stopped.outcome === "stopped"
      ? { interrupted: stopped.interrupted, cancelled: stopped.cancelled }
      : {}),
  });
  switch (stopped.outcome) {
    case "closed":
      return word.handedOnStopped;
    // Told, and the work goes on: a word meant to stop it is no input.
    case "not_permitted":
      await tell("stop_not_permitted", { message: "stopNotPermitted" });
      return true;
    case "view_only":
      await tell("stop_not_permitted", { message: "workViewOnly" });
      return true;
    case "restricted":
      await tell("stop_not_permitted", { message: "restrictedByAdmin" });
      return true;
    // Nothing to stop: the word is no input, and only whoever wrote it is
    // told, once per post.
    case "nothing_running":
      if (!word.handedOnStopped) {
        await tell("nothing_to_stop", stoppedNotice(stopped));
      }
      return true;
  }
  const say = (notice: SlackNotice) =>
    deps.notices.recordInThread({
      ...here,
      sessionId: word.session.id,
      sessionLinkId: word.session.linkId,
      onceKey: `${here.installationId}:${surfaceRef}:stop:${word.ts}`,
      // Whoever may stop it is its requester or one who may control it: the
      // line answers them, as a task's thread line does its requester.
      readerSlackUserId: slackUserId,
      notice,
    });
  if (stopped.closed) {
    try {
      await say(closedNotice(stopped.cancelled));
    } catch (error) {
      // Not retried: the closed session's link may close before a retry,
      // which then ends as a stop already made and would not write the line
      // either.
      deps.logger.warn("Slack stop line lost for a task it closed", {
        ...ids,
        code: error instanceof Error ? error.name : "error",
      });
    }
    return true;
  }
  // The progress message says who stopped it and when, and no more.
  if (
    stopped.cancelled > 0 ||
    stopped.turnAlone ||
    stopped.othersWait ||
    !(await deps.boundReplies.progressShown(word.session.linkId))
  ) {
    await say(stoppedNotice(stopped));
  }
  return true;
}
