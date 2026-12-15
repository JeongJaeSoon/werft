import {
  DEFAULT_USER_LOCALE,
  routineNoticeText,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  RoutinePassDeps,
  SurfaceOutboxStatus,
  SurfaceOutboxWriter,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { noticeLocale } from "./notice-locale.ts";

/** One line per run: the run's row keys it. */
export const routineRunNoticeKey = (runId: string) => `routine-run:${runId}`;

/** One "server was down" line per run, under its first line. */
export const routineRunDownKey = (runId: string) => `routine-run-down:${runId}`;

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
