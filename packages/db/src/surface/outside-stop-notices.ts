import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  type SlackNoticeMessage,
  slackNoticeText,
} from "@werft-ai/contracts";
import { surfaceOutboxSaid } from "@werft-ai/platform";
import { and, eq, like, ne, sql } from "drizzle-orm";
import { endFollowUpsOfClosed } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { sessionLinks, slackOutbox, turns, users } from "../schema.ts";
import type {
  OutsideStop,
  OutsideStopParticipation,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { sessionNoticeThread } from "./action-notices.ts";
import { showsProgressMessage } from "./link-posting.ts";
import { nameableThread } from "./session-slack-place.ts";

export const OUTSIDE_STOP_KEY_PREFIX = "outside_stop:";

const MESSAGES = {
  paused: ["outsidePaused", "outsidePausedBy"],
  pause_failed: ["outsidePauseFailed", "outsidePauseFailed"],
  pause_blocked: ["outsidePauseBlocked", "outsidePauseBlocked"],
  ended: ["outsideEnded", "outsideEndedBy"],
  interrupted: ["outsideInterrupted", "outsideInterruptedBy"],
  // A message already waiting starts by itself: nothing to ask for.
  interruptedNext: ["outsideInterruptedNext", "outsideInterruptedNextBy"],
  stopped: ["outsideStopped", "outsideStopped"],
  unanswered: ["startFresh", "startFresh"],
  source_deleted: ["outsideSourceDeleted", "outsideSourceDeleted"],
} as const satisfies Record<
  OutsideStop["kind"] | "interruptedNext",
  readonly [SlackNoticeMessage, SlackNoticeMessage]
>;

async function messageWaiting(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  const [queued] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.status, "queued")))
    .limit(1);
  return queued !== undefined;
}

async function toldSinceLastTurn(
  tx: Database,
  { sessionId }: OutsideStop,
  keyPrefix: string,
): Promise<boolean> {
  const [told] = await tx
    .select({ id: slackOutbox.id })
    .from(slackOutbox)
    .where(
      and(
        eq(slackOutbox.sessionId, sessionId),
        like(slackOutbox.dedupeKey, `${keyPrefix}%`),
        // A line Slack refused for good was never heard.
        ne(slackOutbox.status, "failed"),
        sql`NOT EXISTS (SELECT 1 FROM ${turns}
          WHERE ${turns.sessionId} = ${sessionId}::uuid
            AND ${turns.createdAt} > ${slackOutbox.createdAt})`,
      ),
    )
    .limit(1);
  return told !== undefined;
}

/** Whether the thread's progress message says the stop: no post beside it. */
async function progressSaysIt(
  tx: Database,
  linkId: string,
  message: keyof typeof MESSAGES,
): Promise<boolean> {
  // The end of the work is its own news, one on a deleted post says to ask
  // elsewhere, and the message cannot say that only the turn before the one it
  // now shows was stopped.
  if (["ended", "source_deleted", "interruptedNext"].includes(message)) {
    return false;
  }
  const [shown] = await tx
    .select({ id: sessionLinks.id })
    .from(sessionLinks)
    .where(
      and(
        eq(sessionLinks.id, linkId),
        showsProgressMessage(sql.raw('"session_links"')),
      ),
    );
  return shown !== undefined;
}

const slackEscaped = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

async function enqueueOutsideStopNotice(
  tx: Database,
  stop: OutsideStop,
): Promise<void> {
  const link = await sessionNoticeThread(tx, stop.sessionId, "through_mute");
  if (!link) return;
  const ofKind = `${OUTSIDE_STOP_KEY_PREFIX}${link.id}:${stop.kind}:`;
  // Ending what was already told as ended is no news until it works again.
  if (stop.kind === "ended" && (await toldSinceLastTurn(tx, stop, ofKind))) {
    return;
  }
  const message =
    stop.kind === "interrupted" && (await messageWaiting(tx, stop.sessionId))
      ? "interruptedNext"
      : stop.kind;
  // The progress message says how the turn ended, and nothing of what it left.
  if (!stop.leftWork && (await progressSaysIt(tx, link.id, message))) return;
  const [actor] =
    stop.actorUserId === null || stop.kind === "stopped"
      ? []
      : (await nameableThread(tx, link.id))
        ? await tx
            .select({ name: users.displayName })
            .from(users)
            .where(eq(users.id, stop.actorUserId))
            .limit(1)
        : [];
  const [unnamed, named] = MESSAGES[message];
  const locale = link.locale ?? DEFAULT_USER_LOCALE;
  const text = slackNoticeText(locale, { message: unnamed });
  const withName =
    actor &&
    slackNoticeText(locale, { message: named }).replace("{name}", () =>
      slackEscaped(actor.name),
    );
  const inDm = withName !== undefined && link.channelId.startsWith("D");
  const [row] = await tx
    .insert(slackOutbox)
    .values({
      id: randomUUID(),
      workspaceId: link.workspaceId,
      agentId: link.agentId,
      slackAppId: link.slackAppId,
      installationId: link.installationId,
      // A `notice` is for one person; this line is for the thread.
      ...surfaceOutboxSaid({
        kind: "failure_notice",
        body: {
          tells: unnamed,
          text: inDm ? withName : text,
          ...(withName !== undefined && !inDm ? { for_members: withName } : {}),
          locale,
          ...(stop.kind === "pause_blocked" && { opens_session: true }),
        },
      }),
      channelId: link.channelId,
      threadTs: link.threadTs,
      slackUserId: null,
      sessionId: stop.sessionId,
      sessionLinkId: link.id,
      // The key the cut turn's own failure line would take (the adapter's
      // slackTurnDedupeKey): this one stands in its place.
      dedupeKey:
        stop.cutTurn == null
          ? `${ofKind}${stop.key}`
          : `failure:${link.id}:${stop.cutTurn}`,
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey })
    .returning({ id: slackOutbox.id });
  if (row) await wakeSlack(tx, "outbox");
}

export const slackOutsideStopNotices: OutsideStopParticipation = {
  stoppedOutside: enqueueOutsideStopNotice,
  workClosed: endFollowUpsOfClosed,
};
