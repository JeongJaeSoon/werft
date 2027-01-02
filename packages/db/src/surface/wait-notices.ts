import { randomUUID } from "node:crypto";
import {
  type ConversationTurnId,
  DEFAULT_USER_LOCALE,
  type UserLocale,
  type WaitNotice,
  waitNoticeSaid,
} from "@werft-ai/contracts";
import { surfaceOutboxSaid, type WaitAskerOfAgent } from "@werft-ai/platform";
import { and, desc, eq, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  linkedAccounts,
  slackApps,
  slackInstallations,
  slackOutbox,
  turns,
} from "../schema.ts";
import { requesterSlackKindOf } from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  isSessionWait,
  pullRequestOf,
  type SessionWait,
  type WaitNotices,
} from "../waits/index.ts";
import { sessionNoticeThread } from "./action-notices.ts";
import { noticeLocale } from "./notice-locale.ts";
import { MENTION_RETRY_NOTICE_KEY_PREFIX } from "./ports/mentions-waiting.ts";
import { forMemberInside, readByOutsider } from "./read-by-members.ts";

type PlacedWait = Parameters<WaitNotices>[1];

/**
 * The outbox key prefix of the lines a muted thread takes too (passesMute):
 * the wait goes no further unless someone acts, and nobody there would learn
 * of it otherwise. The rest go under `wait-line:` and only to a thread that
 * hears of its turns.
 */
export const WAIT_TOLD_KEY_PREFIX = "wait-told:";

/** One line for each time the wait is armed until a day, held or ended. */
function lineOf(wait: PlacedWait, notice: WaitNotice, now: Date) {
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
    case "ci_stopped":
      return line(true, true, `ci-stopped:${now.getTime()}`);
    case "expired":
    case "asker_gone":
    case "channel_shared":
    case "repository_gone":
    case "needs_person":
    case "checks_over":
      return line(true, true, "ended");
  }
}

/** Where the wait's lines go, and in which language; undefined for nowhere. */
async function threadOf(tx: Database, wait: PlacedWait, told: boolean) {
  if (isSessionWait(wait)) {
    const { sessionId } = wait.place;
    return sessionNoticeThread(tx, sessionId, told ? "any" : "reporting");
  }
  return topicNoticeThread(tx, wait.place.topicId, wait.askedBy.id, told);
}

/**
 * Where a line on a conversation's topic goes, in the language of `personId`:
 * undefined with no Slack thread, or one muted unless `throughMute`. An
 * agent's DMs are one binding, which names no channel.
 */
export async function topicNoticeThread(
  tx: Database,
  topicId: string,
  personId: string,
  throughMute: boolean,
) {
  const [thread] = rowsOf<{
    id: null;
    workspaceId: string;
    agentId: string;
    slackAppId: string;
    installationId: string;
    channelId: string;
    threadTs: string;
    locale: UserLocale | null;
  }>(
    await tx.execute(sql`
      SELECT NULL AS id, tp.workspace_id AS "workspaceId",
        tp.agent_id AS "agentId", sa.id AS "slackAppId",
        b.installation_id AS "installationId",
        tp.slack_channel_id AS "channelId", tp.slack_thread_ts AS "threadTs",
        ${noticeLocale(
          sql`a.active_release_id`,
          sql`(SELECT u.locale FROM users u WHERE u.id::text = ${personId})`,
        )} AS locale
      FROM conversation_topics tp
      JOIN agents a ON a.id = tp.agent_id
      JOIN surface_bindings b ON (CASE tp.conversation_kind
          WHEN 'dm' THEN b.surface_kind = 'dm'
          WHEN 'channel' THEN b.external_surface_id = tp.slack_channel_id
          ELSE false END)
        AND b.agent_id = tp.agent_id
        AND b.surface = 'slack' AND b.revoked_at IS NULL
      JOIN slack_installations i ON i.id = b.installation_id
        AND i.team_id = tp.slack_team_id
      JOIN slack_apps sa ON sa.app_id = i.app_id AND sa.agent_id = tp.agent_id
      WHERE tp.id = ${topicId}::uuid AND tp.slack_thread_ts IS NOT NULL
        AND (${throughMute} OR tp.muted_at IS NULL)`),
  );
  return thread;
}

/** The kind of Slack user the turn that armed the wait was judged on. */
async function askerKindOf(tx: Database, wait: PlacedWait): Promise<SQL> {
  if (!isSessionWait(wait)) {
    return sql`(SELECT t.slack_subject #>> '{subject,surface,slack_user_kind}'
      FROM conversation_turns t
      WHERE t.id = ${wait.place.armedTurnId}::uuid)`;
  }
  const [armedBy] = await tx
    .select({ auth: turns.requesterAuth })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, wait.place.sessionId),
        eq(turns.sequence, wait.place.armedTurnSequence),
      ),
    );
  return sql`${requesterSlackKindOf(wait.askerRoot?.requester_auth ?? armedBy?.auth)}::text`;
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

/** The same in the team the agent's own app is installed in. */
export async function slackIdOfWaitAsker(
  db: Database,
  asker: WaitAskerOfAgent,
): Promise<string | null> {
  const [install] = await db
    .select({ id: slackInstallations.id })
    .from(slackInstallations)
    .innerJoin(slackApps, eq(slackApps.appId, slackInstallations.appId))
    .where(
      and(
        eq(slackApps.agentId, asker.agentId),
        eq(slackInstallations.workspaceId, asker.workspaceId),
        eq(slackInstallations.status, "verified"),
      ),
    )
    .limit(1);
  return install === undefined ? null : slackUserOf(db, asker, install.id);
}

/** What `judge` says of the thread and the person who asked there. */
async function readBy(
  judge: typeof readByOutsider,
  tx: Database,
  wait: PlacedWait,
  link: { installationId: string; channelId: string },
  asker: string | null,
): Promise<boolean> {
  const [row] = rowsOf<{ judged: boolean }>(
    await tx.execute(
      sql`SELECT ${judge({
        installationId: sql`${link.installationId}::uuid`,
        channelId: sql`${link.channelId}::text`,
        slackUserId: sql`${asker}::text`,
        judgedKind: await askerKindOf(tx, wait),
      })} AS judged`,
    ),
  );
  return row?.judged === true;
}

/**
 * Tells the DM of a turn that tried to wait there, once, where it can be
 * asked for. Under the retry line's prefix, so it is not read as the turn's
 * own answer, which follows.
 */
export async function tellNoWaitInDm(
  db: Database,
  turnId: ConversationTurnId,
): Promise<void> {
  // Loaded when used, as in `tellDmTurnedOff`.
  const { tellTurnThreads } = await import("./conversation-rollout.ts");
  await tellTurnThreads(db, [turnId], {
    line: "waitNotInDm",
    keyPrefix: `${MENTION_RETRY_NOTICE_KEY_PREFIX}wait-not-in-dm:`,
  });
}

/** Why a turn's own line never went: its wait's line says how it ended. */
const TOLD_BY_WAIT = "told_by_wait";

/** The turn `wait` woke last, when it failed. */
async function lastWokenFailure(
  tx: Database,
  wait: SessionWait,
): Promise<number | undefined> {
  const [last] = await tx
    .select({ sequence: turns.sequence, status: turns.status })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, wait.place.sessionId),
        sql`${turns.requesterAuth} ->> 'wait_id' = ${wait.id}`,
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  return last?.status === "failed" ? last.sequence : undefined;
}

/**
 * Slack's part in a wait: Werft's grey line in the thread it was armed in,
 * calling the person who asked where the wait stopped or ended. A session
 * with no thread has none to tell, nor has an agent out of the channel.
 */
export const slackWaitNotices: WaitNotices = async (tx, wait, notice, now) => {
  const { told, calls, dedupeKey } = lineOf(wait, notice, now);
  const link = await threadOf(tx, wait, told);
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
    (notice.is === "expired" && notice.while === "session_limit");
  if (saysLimit && (await readBy(readByOutsider, tx, wait, link, asker))) {
    shown =
      notice.is === "held"
        ? { ...notice, cause: "withheld" }
        : { is: "expired", while: "unfinished" };
  }
  const pullRequest = pullRequestOf(wait.target);
  const saidOf = (said: WaitNotice) => {
    const { tells, text } = waitNoticeSaid(
      locale,
      {
        kind: wait.target.kind,
        pullRequestNumber: pullRequest?.pullRequestNumber ?? null,
        commitSha: pullRequest?.commitSha,
        ...(wait.target.kind === "time" && { dueAt: wait.target.dueAt }),
        expiresAt: wait.expiresAt,
      },
      said,
    );
    return { tells, text: asker === null ? text : `<@${asker}> ${text}` };
  };
  const place = {
    workspaceId: link.workspaceId,
    agentId: link.agentId,
    slackAppId: link.slackAppId,
    installationId: link.installationId,
    channelId: link.channelId,
    threadTs: link.threadTs,
    sessionId: isSessionWait(wait) ? wait.place.sessionId : null,
    sessionLinkId: link.id,
  };
  // Held for what the woken turn was refused: this line is that turn's too, so
  // the row the turn's own would take is there, given up (answerWaits).
  const refused =
    notice.is === "held" &&
    notice.cause !== null &&
    notice.cause !== "mixed" &&
    isSessionWait(wait)
      ? await lastWokenFailure(tx, wait)
      : undefined;
  if (refused !== undefined) {
    await tx
      .insert(slackOutbox)
      .values({
        ...place,
        id: randomUUID(),
        kind: "failure_notice",
        body: { text: "" },
        dedupeKey: `failure:${link.id}:${refused}`,
        status: "failed",
        errorCode: TOLD_BY_WAIT,
      })
      .onConflictDoNothing({ target: slackOutbox.dedupeKey });
  }
  await tx
    .insert(slackOutbox)
    .values({
      ...place,
      id: randomUUID(),
      ...surfaceOutboxSaid({
        kind: "failure_notice",
        body: {
          ...saidOf(shown),
          ...(forMembers && { for_members: saidOf(forMembers).text }),
          locale,
          ...(asker === null ? {} : { mention_user_ids: [asker] }),
          ...(notice.is === "armed" ? { wait_id: wait.id } : {}),
        },
      }),
      slackUserId: null,
      dedupeKey,
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey });
  await wakeSlack(tx, "outbox");
};
