// A message and the other openers of its thread: what it waits for, and when
// it is looked at again because the thread changed under it.
import { DEFAULT_USER_LOCALE, replyUndeliveredText } from "@werft-ai/contracts";
import {
  isStopRequest,
  joinedSession,
  type SessionLinkRecord,
  type SurfaceInboundClaim,
  surfaceEveryoneRow,
} from "@werft-ai/platform";
import { unescapeSlackText } from "./slack-entities.ts";
import {
  SLACK_TASK_REPLY_RECHECK_MS,
  SlackInboundDeferred,
  SlackInboundExpired,
} from "./slack-inbox.ts";
import { withoutBotMention } from "./slack-mention.ts";
import type { SlackThreadNoticeRecord } from "./slack-notice-sink.ts";
import { mention } from "./slack-prompts.ts";
import type { SlackSessionHandlerDeps } from "./slack-session-handler-deps.ts";

/**
 * Past this a message no longer waits for its thread's session to open: the
 * opener gives up well before, so one still at it is at fault.
 */
const SLACK_OPENING_WAIT_MS = 10 * 60_000;

/** A waiting message, and where the line for one that waited too long goes. */
export type SlackOpeningWaiter = Omit<
  SlackThreadNoticeRecord,
  "notice" | "sessionId" | "sessionLinkId" | "onceKey"
> & { claim: SurfaceInboundClaim };

/**
 * Gives the message back to wait, or past the wait ends it, with the others
 * of its thread that waited as long, each writer asked alone to send again
 * and the thread told that some were not delivered.
 */
async function waitForOpening(
  deps: Pick<SlackSessionHandlerDeps, "notices">,
  { claim, ...at }: SlackOpeningWaiter,
): Promise<never> {
  const receivedAt: Date | undefined = claim.receivedAt;
  if (
    receivedAt === undefined ||
    Date.now() - receivedAt.getTime() <= SLACK_OPENING_WAIT_MS
  ) {
    throw new SlackInboundDeferred(SLACK_TASK_REPLY_RECHECK_MS);
  }
  const entry = await deps.notices.threadEntry({
    ...at,
    sessionId: null,
    sessionLinkId: null,
    notice: { message: "replyUndelivered" },
    onceKey: `undelivered:${claim.id}`,
  });
  const locale = entry.body.locale ?? DEFAULT_USER_LOCALE;
  throw new SlackInboundExpired({
    olderThanMs: SLACK_OPENING_WAIT_MS,
    lines: (writers) => {
      const said = (people: string[]) => ({
        ...entry.body,
        text: replyUndeliveredText(locale, people.map(mention)),
      });
      const everyone = surfaceEveryoneRow({
        ...entry,
        body: { ...entry.body, locale },
      });
      // A direct message: no one else reads the thread.
      if (everyone === null) {
        return [
          {
            ...entry,
            body: { ...said(writers), mention_user_ids: writers },
          },
        ];
      }
      return [
        everyone,
        ...writers.map((writer) => ({
          ...entry,
          kind: "notice" as const,
          surfaceUserId: writer,
          body: said([writer]),
          dedupeKey: `${entry.dedupeKey}:${writer}`,
        })),
      ];
    },
  });
}

/**
 * A reply to a thread whose link is reserved and still being opened waits
 * before anything is asked of Slack for it. A stop word goes the whole way,
 * judged as one that found its work, and waits at the claim.
 */
export async function holdForOpening(
  deps: SlackSessionHandlerDeps,
  link: SessionLinkRecord,
  { ts, text }: { ts: string; text: string },
  botUserId: string,
  waiter: SlackOpeningWaiter,
): Promise<void> {
  if (link.openedByTs === ts) return;
  if (isStopRequest(unescapeSlackText(withoutBotMention(text, botUserId)))) {
    return;
  }
  const hold = await deps.threadSessions.openingHold(link);
  if (hold === "released") throw new SlackInboundDeferred(0);
  if (hold === "held") await waitForOpening(deps, waiter);
}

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
  waiter: SlackOpeningWaiter,
) {
  const claimed = await deps.threadSessions.claim(link, ts);
  if (claimed === "released") throw new SlackInboundDeferred(0);
  if (claimed === "held") return waitForOpening(deps, waiter);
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
