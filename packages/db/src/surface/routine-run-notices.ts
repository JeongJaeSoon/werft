import {
  DEFAULT_USER_LOCALE,
  routineNoticeText,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  RoutinePassDeps,
  RoutineRecord,
  SurfaceOutboxStatus,
  SurfaceOutboxWriter,
} from "@werft-ai/platform";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { administers } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { linkedAccounts, memberships, users } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { noticeLocale } from "./notice-locale.ts";

/** One line per run: the run's row keys it. */
export const routineRunNoticeKey = (runId: string) => `routine-run:${runId}`;

/** One "server was down" line per run, under its first line. */
export const routineRunDownKey = (runId: string) => `routine-run-down:${runId}`;

/** One "paused itself" line per run that paused its routine. */
export const routinePausedKey = (runId: string) => `routine-paused:${runId}`;

const pauseMember = alias(memberships, "pause_member");
const pauseUser = alias(users, "pause_user");

/**
 * Whom a routine's pause calls, by Slack user id: the one who made it and
 * every admin of its agent, its managing team's members among them, once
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
          administers(
            db,
            routine.workspaceId,
            pauseMember.userId,
            routine.agentId,
          ),
        ),
      ),
    )
    .orderBy(linkedAccounts.externalUserId);
  return rows.map((row) => row.slackUserId);
}

/**
 * The line a routine that paused itself for misses in a row leaves where its
 * runs go: the top of its channel, or its thread for one made in a thread.
 * A run that paused it because its thread could not be reached leaves it at
 * the top: Slack takes a line into a thread it no longer has without a
 * refusal, and no one would read it. In the language of a run's first line;
 * once per run that paused it.
 */
export function createPostgresRoutinePausedLines(
  db: Database,
  outbox: Pick<SurfaceOutboxWriter, "enqueue">,
): RoutinePassDeps["pausedMissed"] {
  return async (routine, run, threadGone = false) => {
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
      throw new Error("routine paused line: the agent has no Slack app there");
    }
    const locale = where.locale ?? DEFAULT_USER_LOCALE;
    const mentionUserIds = await routinePauseMentions(db, routine);
    await outbox.enqueue({
      workspaceId: routine.workspaceId,
      agentId: routine.agentId.toLowerCase(),
      appId: where.app_id,
      installationId: routine.installationId,
      kind: "routine_notice",
      channelId: routine.channelId,
      threadTs:
        threadGone || run.reason === "place_unreachable"
          ? ""
          : (routine.threadTs ?? ""),
      surfaceUserId: null,
      sessionLinkId: null,
      sessionId: null,
      body: {
        text: routineNoticeText(locale, {
          kind: "paused_itself",
          name: routine.name,
          cause: threadGone ? "thread_gone" : "missed",
          count: routine.consecutiveMisses,
          mentionUserIds,
        }),
        locale,
        ...(mentionUserIds.length === 0
          ? {}
          : { mention_user_ids: mentionUserIds }),
      },
      dedupeKey: routinePausedKey(run.id),
    });
  };
}

/**
 * The grey line a run the server let pass leaves in its thread, in the
 * language of its first line, once, with no [Pause] of its own.
 */
export function createPostgresRoutineRunDownLines(
  db: Database,
  outbox: Pick<SurfaceOutboxWriter, "enqueue">,
): RoutinePassDeps["serverDown"] {
  return async ({ routine, run }, place, ts) => {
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
        text: routineNoticeText(locale, {
          kind: "server_down",
          name: routine.name,
          count: 1,
        }),
        locale,
      },
      dedupeKey: routineRunDownKey(run.id),
    });
  };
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
          text: routineNoticeText(locale, {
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
