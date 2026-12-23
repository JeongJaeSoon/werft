// A message and the other openers of its thread: what it waits for, and when
// it is looked at again because the thread changed under it.
import { joinedSession, type SessionLinkRecord } from "@werft-ai/platform";
import {
  SLACK_TASK_REPLY_RECHECK_MS,
  SlackInboundDeferred,
} from "./slack-inbox.ts";
import type { SlackSessionHandlerDeps } from "./slack-session-handler-deps.ts";

/**
 * Past this a message no longer waits for its thread's session to open: the
 * opener gives up well before, so one still at it is at fault.
 */
const SLACK_OPENING_WAIT_MS = 10 * 60_000;

/** A thread read with no link: deferred when something has taken it since. */
export async function deferIfThreadTaken(
  deps: SlackSessionHandlerDeps,
  installationId: string,
  surfaceRef: string,
): Promise<void> {
  const now = await deps.threadSessions.route(installationId, surfaceRef);
  if (now !== "revoked" && now.link !== null) {
    throw new SlackInboundDeferred(0);
  }
}

/**
 * Claims the thread's link for the message `ts`, before any write of its own:
 * what else opens the thread decides. `sessionId` is the session the thread
 * was read with; one made since defers, so that a stop word stops it and its
 * state is read.
 */
export async function claimThread(
  deps: SlackSessionHandlerDeps,
  link: SessionLinkRecord,
  ts: string,
  sessionId: string | null,
  { receivedAt }: { receivedAt?: Date },
) {
  const claimed = await deps.threadSessions.claim(link, ts);
  if (claimed === "released") throw new SlackInboundDeferred(0);
  if (claimed === "held") {
    if (
      receivedAt !== undefined &&
      Date.now() - receivedAt.getTime() > SLACK_OPENING_WAIT_MS
    ) {
      throw new Error("The Slack thread's session is still opening");
    }
    throw new SlackInboundDeferred(SLACK_TASK_REPLY_RECHECK_MS);
  }
  const joined = joinedSession(claimed.link, ts);
  if (joined !== null && joined !== sessionId) {
    throw new SlackInboundDeferred(0);
  }
  if (claimed.reopened) {
    deps.logger.warn("Slack thread's opening message ran out; reopened", {
      link_id: claimed.link.id,
    });
  }
  return { link: claimed.link, joined };
}
