import {
  budgetMissedSaid,
  DEFAULT_USER_LOCALE,
  routineNoticeSaid,
  routineNoticeText,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  ROUTINE_STOP_AFTER,
  type RoutinePassDeps,
  type RoutineRecord,
  type RoutineRunRecord,
  type SurfaceOutboxStatus,
  type SurfaceOutboxWriter,
} from "@werft-ai/platform";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { linkedAccounts, memberships, users } from "../schema.ts";
import { type BudgetEnd, budgetEndOfTurn } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { budgetMissedWhy } from "./budget-missed.ts";
import { noticeLocale } from "./notice-locale.ts";

/** One line per run: the run's row keys it. */
export const routineRunNoticeKey = (runId: string) => `routine-run:${runId}`;

/** One line per run that was kept from its thread's work. */
export const routineRunHeldKey = (runId: string) => `routine-run-held:${runId}`;

/** One line per run the budget did not take, of those that say so. */
export const routineBudgetShortKey = (runId: string) =>
  `routine-budget-short:${runId}`;

/** One "paused itself" line per run that paused its routine. */
export const routinePausedKey = (runId: string) => `routine-paused:${runId}`;

/** A line about a routine no guest is to know of goes up for members alone. */
export const membersOnlyLine = (routine: {
  closedToGuests: boolean;
  channelId: string;
}) =>
  routine.closedToGuests &&
  !routine.channelId.startsWith("D") && { members_only: true as const };

/**
 * Whom a routine's line calls, by Slack user id: the one who made it, while a
 * live member of the workspace with a Slack account linked, and active, in the
 * routine's Slack team. No one else is called in their place.
 */
export async function routineMaker(
  db: Database,
  routine: Pick<
    RoutineRecord,
    "workspaceId" | "installationId" | "createdByUserId"
  >,
): Promise<string | undefined> {
  const [maker] = await db
    .select({ slackUserId: linkedAccounts.externalUserId })
    .from(memberships)
    .innerJoin(
      users,
      and(eq(users.id, memberships.userId), isNull(users.disabledAt)),
    )
    .innerJoin(
      linkedAccounts,
      and(
        eq(linkedAccounts.workspaceId, memberships.workspaceId),
        eq(linkedAccounts.userId, memberships.userId),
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
        eq(memberships.workspaceId, routine.workspaceId),
        isNull(memberships.disabledAt),
        // With no maker it is null, and calls no one.
        sql`${memberships.userId} = ${routine.createdByUserId}::uuid`,
      ),
    )
    .orderBy(linkedAccounts.externalUserId)
    .limit(1);
  return maker?.slackUserId;
}

/**
 * Has the first line of a run that did no work say why, once it says that the
 * run is over: said there, no post of its own follows. False where the run has
 * no line up. Written before the run is ended, so its line is not drawn
 * without it.
 */
async function sayOnRunLine(
  db: Database,
  runId: string,
  why: (locale: UserLocale) => string,
): Promise<boolean> {
  const line = sql`dedupe_key = ${routineRunNoticeKey(runId)}
    AND status = 'sent'`;
  const [first] = rowsOf<{ locale: UserLocale | null }>(
    await db.execute(
      sql`SELECT body->>'locale' AS locale FROM slack_outbox WHERE ${line}`,
    ),
  );
  if (first === undefined) return false;
  const over = why(first.locale ?? DEFAULT_USER_LOCALE);
  await db.execute(sql`
    UPDATE slack_outbox SET body = body || ${JSON.stringify({ over })}::jsonb
    WHERE ${line}`);
  return true;
}

/** The agent and its Slack app where the routine posts, and the line's language. */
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
 * How the budget ended the last of the run's turns it refused; null where
 * none was. As `runBudgetRefused` looks for them.
 */
async function budgetEndOfRun(
  db: Database,
  run: RoutineRunRecord,
): Promise<BudgetEnd | null> {
  const [row] = rowsOf<{ budget_end: BudgetEnd | null }>(
    await db.execute(sql`
      SELECT of_turn.budget_end FROM turns t,
        LATERAL (SELECT ${budgetEndOfTurn(sql`t.session_id`, sql`t.id`)}
          AS budget_end) of_turn
      WHERE t.session_id = ${run.sessionId}::uuid
        AND t.requester_kind = 'routine'
        AND t.requester_id = ${run.routineId}::text
        AND t.sequence >= ${run.turnSequence}
        AND of_turn.budget_end IS NOT NULL
      ORDER BY t.sequence DESC LIMIT 1`),
  );
  return row?.budget_end ?? null;
}

/**
 * Whether a line in the same place already says that the agent's routines
 * rest there: none of them has got past the budget since. One did that ran,
 * or was let pass for what is only read once the budget has room.
 */
async function restToldOf(
  db: Database,
  routine: RoutineRecord,
  run: RoutineRunRecord,
): Promise<boolean> {
  // A routine of the agent in the routine's channel.
  const there = (name: "told" | "past") => {
    const r = sql.raw(name);
    return sql`${r}.agent_id = ${routine.agentId}::uuid
      AND ${r}.installation_id = ${routine.installationId}::uuid
      AND ${r}.channel_id = ${routine.channelId}`;
  };
  const rows = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM routine_runs b
      JOIN routines told ON told.id = b.routine_id
      JOIN slack_outbox o
        ON o.dedupe_key = ${routineBudgetShortKey("")}::text || b.id
        OR (o.dedupe_key = ${routineRunNoticeKey("")}::text || b.id
          AND o.body ? 'over' AND b.reason IN ('budget_refused', 'budget_zero'))
      WHERE ${there("told")}
        AND told.thread_ts IS NOT DISTINCT FROM ${routine.threadTs}::text
        AND told.schedule ->> 'kind' <> 'once' AND b.id <> ${run.id}::uuid
        AND NOT EXISTS (
          SELECT 1 FROM routine_runs g
          JOIN routines past ON past.id = g.routine_id
          WHERE ${there("past")} AND g.created_at > b.created_at
            AND (g.state = 'ended'
              OR (g.state = 'failed' AND coalesce(
                g.reason NOT IN ('budget_refused', 'budget_zero'), true))
              OR (g.state = 'skipped' AND g.reason IN (
                'provider_refused', 'source_unreadable', 'unchanged'))))
      LIMIT 1`),
  );
  return rows.length > 0;
}

/**
 * The line of a run the budget did not take: the run's own where it has one
 * up, or one where the routine's runs go. That one calls the maker of a routine
 * that runs once, as it does not come again; of one that runs again it says for
 * all the agent's routines there that they rest, and is silent while an earlier
 * line says so.
 */
export function createPostgresRoutineBudgetLines(
  db: Database,
  outbox: Pick<SurfaceOutboxWriter, "enqueue">,
): RoutinePassDeps["budgetShort"] {
  return async (routine, run) => {
    const end = run.sessionId === null ? null : await budgetEndOfRun(db, run);
    // What its own session may spend, a price not known and what other calls
    // hold are none of the month's budget running out.
    if (
      run.sessionId !== null &&
      end !== "no_budget" &&
      end !== "budget_too_small" &&
      end !== "budget_zero"
    ) {
      return;
    }
    const once = routine.schedule.kind === "once";
    const missed = {
      work: once ? "once" : "routine",
      name: routine.name,
      why: await budgetMissedWhy(
        db,
        routine,
        end === null ? undefined : end === "no_budget" ? "spent" : "short",
      ),
    } as const;
    const onItsLine = await sayOnRunLine(
      db,
      run.id,
      (locale) => budgetMissedSaid(locale, missed).text,
    );
    if (onItsLine) return;
    if (!once && (await restToldOf(db, routine, run))) return;
    const { appId, locale } = await lineWriter(db, routine);
    const maker = once ? await routineMaker(db, routine) : undefined;
    const said = budgetMissedSaid(locale, missed);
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
        ...said,
        locale,
        ...(maker !== undefined && {
          text: `<@${maker}> ${said.text}`,
          mention_user_ids: [maker],
        }),
        ...membersOnlyLine(routine),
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
    const maker = await routineMaker(db, routine);
    const mentionUserIds = maker === undefined ? [] : [maker];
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
        ...membersOnlyLine(routine),
      },
      dedupeKey: routinePausedKey(run.id),
    });
  };
}

/**
 * What a run that did no work says, in the language of its first line: on that
 * line where the server let it pass; in its thread, once and with no [Pause],
 * where it was kept from its thread's work, for what is said of that work goes
 * when the work does.
 */
export function createPostgresRoutineRunLines(
  db: Database,
  outbox: Pick<SurfaceOutboxWriter, "enqueue">,
): Pick<RoutinePassDeps, "serverDown" | "codeChannelHeld"> {
  return {
    serverDown: async ({ routine, run }) => {
      await sayOnRunLine(db, run.id, (locale) =>
        routineNoticeText(locale, {
          kind: "server_down",
          once: routine.schedule.kind === "once",
        }),
      );
    },
    codeChannelHeld: async (
      { routine, run },
      place,
      ts,
      { sessionId, again },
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
          ...routineNoticeSaid(locale, {
            kind: "code_channel_held",
            name: routine.name,
            again,
          }),
          locale,
          work_session_id: sessionId,
          ...membersOnlyLine(routine),
        },
        dedupeKey: routineRunHeldKey(run.id),
      });
    },
  };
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
          ...membersOnlyLine(routine),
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
