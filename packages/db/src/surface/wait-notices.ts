import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  type WaitNotice,
  waitNoticeText,
} from "@werft-ai/contracts";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { linkedAccounts, slackOutbox, turns } from "../schema.ts";
import { requesterSlackKindOf } from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import type { SessionWait, WaitNotices } from "../waits/index.ts";
import { sessionNoticeThread } from "./action-notices.ts";
import { forMemberInside, readByOutsider } from "./read-by-members.ts";

/**
 * The outbox key prefix of the lines a muted thread takes too (passesMute):
 * the wait goes no further unless someone acts, and nobody there would learn
 * of it otherwise. The rest go under `wait-line:` and only to a thread that
 * hears of its turns.
 */
export const WAIT_TOLD_KEY_PREFIX = "wait-told:";

/** One line for each time the wait is armed until a day, held, resumed or ended. */
function lineOf(wait: SessionWait, notice: WaitNotice, now: Date) {
  const line = (told: boolean, calls: boolean, what: string) => ({
    told,
    calls,
    dedupeKey: `${told ? WAIT_TOLD_KEY_PREFIX : "wait-line:"}${wait.id}:${what}`,
  });
  switch (notice.is) {
    case "armed":
      return line(false, false, `armed:${wait.expiresAt.getTime()}`);
    case "held":
      return line(
        notice.reason !== "work_stopped",
        true,
        `held:${now.getTime()}`,
      );
    case "resumed":
      return line(false, false, `resumed:${notice.heldAt.getTime()}`);
    case "expired":
    case "asker_gone":
    case "needs_person":
      return line(true, true, "ended");
  }
}

/** The asker's Slack account in the installation's team, if one is known. */
export async function slackUserOf(
  tx: Database,
  wait: { workspaceId: string; askedBy: SessionWait["askedBy"] },
  installationId: string,
): Promise<string | null> {
  if (wait.askedBy.kind === "slack_user") return wait.askedBy.id;
  const [account] = await tx
    .select({ slackUserId: linkedAccounts.externalUserId })
    .from(linkedAccounts)
    .where(
      and(
        eq(linkedAccounts.workspaceId, wait.workspaceId),
        eq(linkedAccounts.userId, wait.askedBy.id),
        eq(linkedAccounts.provider, "slack"),
        eq(linkedAccounts.status, "active"),
        eq(
          linkedAccounts.externalTenant,
          sql`(SELECT i.team_id FROM slack_installations i
            WHERE i.id = ${installationId}::uuid)`,
        ),
      ),
    );
  return account?.slackUserId ?? null;
}

/** What `judge` says of the thread and the person who asked there. */
async function readBy(
  judge: typeof readByOutsider,
  tx: Database,
  wait: SessionWait,
  link: { installationId: string; channelId: string },
  asker: string | null,
): Promise<boolean> {
  const [armedBy] = await tx
    .select({ auth: turns.requesterAuth })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, wait.place.sessionId),
        eq(turns.sequence, wait.place.armedTurnSequence),
      ),
    );
  const [row] = rowsOf<{ judged: boolean }>(
    await tx.execute(
      sql`SELECT ${judge({
        installationId: sql`${link.installationId}::uuid`,
        channelId: sql`${link.channelId}::text`,
        slackUserId: sql`${asker}::text`,
        judgedKind: sql`${requesterSlackKindOf(wait.askerRoot?.requester_auth ?? armedBy?.auth)}::text`,
      })} AS judged`,
    ),
  );
  return row?.judged === true;
}

/**
 * Slack's part in a wait: Werft's grey line in the session's thread, calling
 * the person who asked where the wait stopped or ended. A session with no
 * thread has none to tell.
 */
export const slackWaitNotices: WaitNotices = async (tx, wait, notice, now) => {
  const { told, calls, dedupeKey } = lineOf(wait, notice, now);
  const link = await sessionNoticeThread(
    tx,
    wait.place.sessionId,
    told ? "any" : "reporting",
  );
  if (!link) return;
  const locale = link.locale ?? DEFAULT_USER_LOCALE;
  const asker = calls ? await slackUserOf(tx, wait, link.installationId) : null;
  let shown = notice;
  let forMembers: WaitNotice | undefined;
  if (notice.is === "expired" && notice.while === "connection") {
    // That a model connection fails is for members alone to read: in a
    // channel, said only if they alone read it as the line is sent.
    const named = await readBy(forMemberInside, tx, wait, link, asker);
    if (!named || !link.channelId.startsWith("D")) {
      shown = { is: "expired", while: "unfinished" };
      if (named) forMembers = notice;
    }
  }
  const saysLimit =
    (notice.is === "held" && notice.cause) ||
    (notice.is === "resumed" && notice.from === "session_limit") ||
    (notice.is === "expired" && notice.while === "session_limit");
  if (saysLimit && (await readBy(readByOutsider, tx, wait, link, asker))) {
    // Going on speaks for itself: the turn's reply follows.
    if (notice.is === "resumed") return;
    shown =
      notice.is === "held"
        ? { ...notice, cause: "withheld" }
        : { is: "expired", while: "unfinished" };
  }
  const textOf = (said: WaitNotice) => {
    const text = waitNoticeText(
      locale,
      {
        kind: wait.target.kind,
        pullRequestNumber: wait.target.pullRequestNumber,
        expiresAt: wait.expiresAt,
      },
      said,
    );
    return asker === null ? text : `<@${asker}> ${text}`;
  };
  await tx
    .insert(slackOutbox)
    .values({
      id: randomUUID(),
      workspaceId: link.workspaceId,
      agentId: link.agentId,
      slackAppId: link.slackAppId,
      installationId: link.installationId,
      kind: "failure_notice",
      channelId: link.channelId,
      threadTs: link.threadTs,
      slackUserId: null,
      sessionId: wait.place.sessionId,
      sessionLinkId: link.id,
      body: {
        text: textOf(shown),
        ...(forMembers && { for_members: textOf(forMembers) }),
        locale,
        ...(asker === null ? {} : { mention_user_ids: [asker] }),
        ...(notice.is === "armed" ? { wait_id: wait.id } : {}),
      },
      dedupeKey,
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey });
  await wakeSlack(tx, "outbox");
};
