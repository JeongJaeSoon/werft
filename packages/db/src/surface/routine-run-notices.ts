import {
  DEFAULT_USER_LOCALE,
  type RoutineNotice,
  routineNoticeSaid,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  ROUTINE_STOP_AFTER,
  type RoutinePassDeps,
  type RoutineRecord,
  type SurfaceOutboxStatus,
  type SurfaceOutboxWriter,
} from "@werft-ai/platform";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { hasAgentRelation } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { linkedAccounts, memberships, users } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { noticeLocale } from "./notice-locale.ts";

/** One line per run: the run's row keys it. */
export const routineRunNoticeKey = (runId: string) => `routine-run:${runId}`;

/** One "server was down" line per run, under its first line. */
export const routineRunDownKey = (runId: string) => `routine-run-down:${runId}`;

/** One line per run that was kept from its thread's work. */
export const routineRunHeldKey = (runId: string) => `routine-run-held:${runId}`;

/** One line per run that began a stretch the budget took none of. */
export const routineBudgetShortKey = (runId: string) =>
  `routine-budget-short:${runId}`;

/** One "paused itself" line per run that paused its routine. */
export const routinePausedKey = (runId: string) => `routine-paused:${runId}`;

const pauseMember = alias(memberships, "pause_member");
const pauseUser = alias(users, "pause_user");

/**
 * Whom a routine's pause calls, by Slack user id: the one who made it and
 * every manager of its agent, its managing team's members among them, once
 * each. Only live members of the workspace with a Slack account linked, and
 * active, in the routine's Slack team; anyone else is left out.
 */
export async function routinePauseMentions(
  db: Database,
  routine: Pick<
    RoutineRecord,
    "workspaceId" | "agentId" | "installationId" | "createdByUserId"
  >,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ slackUserId: linkedAccounts.externalUserId })
    .from(pauseMember)
    .innerJoin(
      pauseUser,
      and(eq(pauseUser.id, pauseMember.userId), isNull(pauseUser.disabledAt)),
    )
    .innerJoin(
      linkedAccounts,
      and(
        eq(linkedAccounts.workspaceId, pauseMember.workspaceId),
        eq(linkedAccounts.userId, pauseMember.userId),
        eq(linkedAccounts.provider, "slack"),
        eq(linkedAccounts.status, "active"),
        eq(
          linkedAccounts.externalTenant,
          sql`(SELECT i.team_id FROM slack_installations i
            WHERE i.id = ${routine.installationId}::uuid)`,
        ),
      ),
    )
    .where(
      and(
        eq(pauseMember.workspaceId, routine.workspaceId),
        isNull(pauseMember.disabledAt),
        or(
          routine.createdByUserId === null
            ? undefined
            : eq(pauseMember.userId, routine.createdByUserId),
          hasAgentRelation(
            db,
            routine.workspaceId,
            pauseMember.userId,
            routine.agentId,
            "manager",
          ),
        ),
      ),
    )
    .orderBy(linkedAccounts.externalUserId);
  return rows.map((row) => row.slackUserId);
}

/** The agent's Slack app where the routine posts, and the line's language. */
async function lineWriter(
  db: Database,
  routine: RoutineRecord,
): Promise<{ appId: string; locale: UserLocale }> {
  const [where] = rowsOf<{ app_id: string; locale: UserLocale | null }>(
    await db.execute(sql`
      SELECT sa.id AS app_id, ${noticeLocale(
        sql`a.active_release_id`,
        sql`(SELECT u.locale FROM users u
          WHERE u.id = ${routine.createdByUserId}::uuid)`,
      )} AS locale
      FROM slack_installations i
      JOIN slack_apps sa ON sa.app_id = i.app_id
      JOIN agents a ON a.id = sa.agent_id
      WHERE i.id = ${routine.installationId}::uuid
        AND sa.agent_id = ${routine.agentId}::uuid`),
  );
  if (where === undefined) {
    throw new Error("routine line: the agent has no Slack app there");
  }
  return { appId: where.app_id, locale: where.locale ?? DEFAULT_USER_LOCALE };
}

/**
 * The line of a run the budget did not take, where the routine's runs go. The
 * runs after it say nothing until one gets past the budget: it did work, or
 * was let pass for what is only read once the budget has room.
 */
export function createPostgresRoutineBudgetLines(
  db: Database,
  outbox: Pick<SurfaceOutboxWriter, "enqueue">,
): RoutinePassDeps["budgetShort"] {
  return async (routine, run) => {
    const [before] = rowsOf<{ short: boolean }>(
      await db.execute(sql`
        SELECT coalesce(b.reason IN ('budget_refused', 'budget_zero'), false)
          AS short
        FROM routine_runs b, routine_runs r
        WHERE r.id = ${run.id}::uuid AND b.routine_id = r.routine_id
          AND b.id <> r.id AND b.created_at <= r.created_at
          AND (b.state IN ('ended', 'failed') OR b.reason IN (
            'budget_refused', 'budget_zero', 'provider_refused',
            'source_unreadable', 'unchanged'))
        ORDER BY b.created_at DESC, b.scheduled_at DESC LIMIT 1`),
    );
    if (before?.short) return;
    const { appId, locale } = await lineWriter(db, routine);
    await outbox.enqueue({
      workspaceId: routine.workspaceId,
      agentId: routine.agentId.toLowerCase(),
      appId,
      installationId: routine.installationId,
      kind: "routine_notice",
      channelId: routine.channelId,
      threadTs: routine.threadTs ?? "",
      surfaceUserId: null,
      sessionLinkId: null,
      sessionId: null,
      body: {
        ...routineNoticeSaid(locale, {
          kind: "budget_short",
          name: routine.name,
          once: routine.schedule.kind === "once",
        }),
        locale,
      },
      dedupeKey: routineBudgetShortKey(run.id),
    });
  };
}

/**
 * The line a routine that paused itself leaves where its runs go: the top of
 * its channel, or its thread for one made in a thread. One paused for its
 * maker, or because its place could not be reached, leaves it at the top:
 * Slack takes a line into a thread it no longer has without a refusal, and no
 * one would read it. In the language of a run's first line; once per run that
 * paused it.
 */
export function createPostgresRoutinePausedLines(
  db: Database,
  outbox: Pick<SurfaceOutboxWriter, "enqueue">,
): RoutinePassDeps["pausedMissed"] {
  return async (routine, run, cause) => {
    const { appId, locale } = await lineWriter(db, routine);
    const mentionUserIds = await routinePauseMentions(db, routine);
    await outbox.enqueue({
      workspaceId: routine.workspaceId,
      agentId: routine.agentId.toLowerCase(),
      appId,
      installationId: routine.installationId,
      kind: "routine_notice",
      channelId: routine.channelId,
      threadTs:
        cause !== undefined || run.reason === "place_unreachable"
          ? ""
          : (routine.threadTs ?? ""),
      surfaceUserId: null,
      sessionLinkId: null,
      sessionId: null,
      body: {
        ...routineNoticeSaid(locale, {
          kind: "paused_itself",
          name: routine.name,
          cause:
            cause === "maker_unseen" && routine.state === "ended"
              ? "once_maker_unseen"
              : (cause ?? "missed"),
          count:
            cause === "ignored"
              ? ROUTINE_STOP_AFTER
              : routine.consecutiveMisses,
          mentionUserIds,
        }),
        locale,
        ...(mentionUserIds.length === 0
          ? {}
          : { mention_user_ids: mentionUserIds }),
        // Its people may turn it back on from Slack: nothing failed.
        ...(cause === "ignored" ? { resume_routine_id: routine.id } : {}),
      },
      dedupeKey: routinePausedKey(run.id),
    });
  };
}

/**
 * The lines a run that did no work leaves in its thread, in the language of
 * its first line, each once, with no [Pause] of their own: the server let it
 * pass, or it was kept from its thread's work.
 */
export function createPostgresRoutineRunLines(
  db: Database,
  outbox: Pick<SurfaceOutboxWriter, "enqueue">,
): Pick<RoutinePassDeps, "serverDown" | "codeChannelHeld"> {
  const post = async (
    { routine, run }: Parameters<RoutinePassDeps["serverDown"]>[0],
    place: Parameters<RoutinePassDeps["serverDown"]>[1],
    ts: string,
    notice: RoutineNotice,
    dedupeKey: string,
    work?: { work_session_id: string },
  ) => {
    const [first] = rowsOf<{ locale: UserLocale | null }>(
      await db.execute(sql`
        SELECT body->>'locale' AS locale FROM slack_outbox
        WHERE dedupe_key = ${routineRunNoticeKey(run.id)}`),
    );
    const locale = first?.locale ?? DEFAULT_USER_LOCALE;
    await outbox.enqueue({
      workspaceId: routine.workspaceId,
      agentId: routine.agentId.toLowerCase(),
      appId: place.slackAppId,
      installationId: routine.installationId,
      kind: "routine_notice",
      channelId: routine.channelId,
      threadTs: ts,
      surfaceUserId: null,
      sessionLinkId: null,
      sessionId: null,
      body: {
        ...routineNoticeSaid(locale, notice),
        locale,
        ...work,
      },
      dedupeKey,
    });
  };
  return {
    serverDown: (open, place, ts) =>
      post(
        open,
        place,
        ts,
        { kind: "server_down", name: open.routine.name, count: 1 },
        routineRunDownKey(open.run.id),
      ),
    codeChannelHeld: (open, place, ts, { sessionId, again }) =>
      post(
        open,
        place,
        ts,
        { kind: "code_channel_held", name: open.routine.name, again },
        routineRunHeldKey(open.run.id),
        { work_session_id: sessionId },
      ),
  };
}

export type RoutineRunLine = {
  workspaceId: string;
  /** The agent's Slack app as Werft keeps it. */
  slackAppId: string;
  channelId: string;
  ts: string;
  body: { text: string; locale?: UserLocale };
};

type LineRow = {
  workspace_id: string;
  slack_app_id: string;
  channel_id: string;
  slack_ts: string;
  body: RoutineRunLine["body"];
};
const lineOf = (row: LineRow): RoutineRunLine => ({
  workspaceId: row.workspace_id,
  slackAppId: row.slack_app_id,
  channelId: row.channel_id,
  ts: row.slack_ts,
  body: row.body,
});

/** A run's first line as it went up; null for one Slack never confirmed. */
export async function routineRunLine(
  db: Database,
  runId: string,
): Promise<RoutineRunLine | null> {
  const [row] = rowsOf<LineRow>(
    await db.execute(sql`
      SELECT workspace_id, slack_app_id, channel_id, slack_ts, body
      FROM slack_outbox
      WHERE dedupe_key = ${routineRunNoticeKey(runId)}
        AND slack_ts IS NOT NULL`),
  );
  return row === undefined ? null : lineOf(row);
}

/**
 * The lines about a routine that is on now that still have [Turn back on], as
 * they went up; none for a routine that is not on.
 */
export async function resumedRoutineLines(
  db: Database,
  routineId: string,
): Promise<(RoutineRunLine & { id: string })[]> {
  const rows = rowsOf<LineRow & { id: string }>(
    await db.execute(sql`
      SELECT o.id, o.workspace_id, o.slack_app_id, o.channel_id, o.slack_ts,
        o.body
      FROM routines r
      JOIN slack_outbox o ON o.installation_id = r.installation_id
        AND o.agent_id = r.agent_id AND o.kind = 'routine_notice'
        AND o.body->>'resume_routine_id' = r.id::text
      WHERE r.id = ${routineId}::uuid AND r.state = 'on'
        AND o.slack_ts IS NOT NULL
      ORDER BY o.seq`),
  );
  return rows.map((row) => ({ id: row.id, ...lineOf(row) }));
}

/** The line's post has no [Turn back on] any more. */
export async function closeResumedLine(
  db: Database,
  id: string,
): Promise<void> {
  await db.execute(sql`
    UPDATE slack_outbox SET body = body - 'resume_routine_id'
    WHERE id = ${id}::uuid`);
}

/** Whether `ts` is the first line of a run of the routine that is over. */
export async function routineRunOverAt(
  db: Database,
  routineId: string,
  ts: string,
): Promise<boolean> {
  const rows = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM routine_runs r
      JOIN slack_outbox o
        ON o.dedupe_key = ${routineRunNoticeKey("")}::text || r.id
      WHERE r.routine_id = ${routineId}::uuid AND r.state <> 'open'
        AND o.slack_ts = ${ts}`),
  );
  return rows.length > 0;
}

/**
 * A routine run's first line, with its [Pause], at the top of its channel or
 * in the thread the routine was made in:
 * written to the outbox once, then read for where Slack put it. A line whose
 * send failed, or may or may not have arrived, is `lost`: it is never sent
 * again, so its run opens no session.
 */
export function createPostgresRoutineRunNotices(
  db: Database,
  outbox: Pick<SurfaceOutboxWriter, "enqueue">,
): RoutinePassDeps["notice"] {
  return async ({ routine, run, createdByName }, place) => {
    const dedupeKey = routineRunNoticeKey(run.id);
    const [post] = rowsOf<{
      status: SurfaceOutboxStatus;
      slack_ts: string | null;
    }>(
      await db.execute(sql`
        SELECT status, slack_ts FROM slack_outbox
        WHERE dedupe_key = ${dedupeKey}`),
    );
    if (post === undefined) {
      const [said] = rowsOf<{ locale: UserLocale | null }>(
        await db.execute(sql`
          SELECT ${noticeLocale(
            sql`${place.releaseId}`,
            sql`(SELECT u.locale FROM users u
              WHERE u.id = ${routine.createdByUserId}::uuid)`,
          )} AS locale`),
      );
      const locale = said?.locale ?? DEFAULT_USER_LOCALE;
      await outbox.enqueue({
        workspaceId: routine.workspaceId,
        agentId: routine.agentId.toLowerCase(),
        appId: place.slackAppId,
        installationId: routine.installationId,
        kind: "routine_notice",
        channelId: routine.channelId,
        threadTs: routine.threadTs ?? "",
        surfaceUserId: null,
        sessionLinkId: null,
        sessionId: null,
        body: {
          ...routineNoticeSaid(locale, {
            kind: "run_started",
            name: routine.name,
            createdBy: createdByName,
          }),
          locale,
          routine_id: routine.id,
        },
        dedupeKey,
      });
      return "pending";
    }
    if (post.status === "pending" || post.status === "sending") {
      return "pending";
    }
    return post.status === "sent" && post.slack_ts !== null
      ? { ts: post.slack_ts }
      : "lost";
  };
}
