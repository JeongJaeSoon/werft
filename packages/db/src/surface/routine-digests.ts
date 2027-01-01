import {
  DEFAULT_USER_LOCALE,
  type RoutineDigestReason,
  type RoutineSchedule,
  type RoutineSkipReason,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  NOT_DONE_LINE_STARTS,
  type RoutineDigestPlace,
  type RoutineDigestRun,
  type RoutineDigestStore,
  type RoutinePausedReason,
  type SurfaceOutboxBody,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  keptFromGuests,
  liveHome,
  proposalOfHidden,
} from "../conversations/index.ts";
import { turnCarriesRoutine } from "../github/index.ts";
import type { Database } from "../queries.ts";
import {
  leaveRoutineContinue,
  pausedReasonOf,
  routineDigestHandled,
  type StoredPause,
  takeRoutineContinue,
} from "../routines/index.ts";
import { unansweredInRun } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { noticeLocale } from "./notice-locale.ts";
import { keptFromChannel, routineContinueKey } from "./routine-digest-rows.ts";

// Everything below is over the run `rr` of the routine `r`, in the channel
// `place.channel_id` it reports to.

const nextSequence = sql`(SELECT min(later.turn_sequence)
  FROM routine_runs later WHERE later.session_id = rr.session_id
    AND later.turn_sequence > rr.turn_sequence)`;

/** The run's own turns, each with when the session's next one began. */
const runTurns = sql`(SELECT t.sequence, t.started_at,
    (SELECT min(n.started_at) FROM turns n WHERE n.session_id = t.session_id
      AND n.started_at > t.started_at) AS until
  FROM turns t
  WHERE t.session_id = rr.session_id AND t.sequence >= rr.turn_sequence
    AND t.sequence < coalesce(${nextSequence}, 'infinity'::float8)
    AND ${turnCarriesRoutine(sql`t.session_id`, sql`t.sequence`, sql`r.agent_id`)})`;

/**
 * What the run last said there, as the channel holds it: the posts of its
 * latest answered turn in order, without the lines Werft put under them.
 * Nothing once a message the session rests on was deleted.
 */
const answered = sql`(SELECT
    string_agg(CASE WHEN o.body ? 'tail'
      THEN left(o.body ->> 'text',
        length(o.body ->> 'text') - length(o.body ->> 'tail'))
      ELSE o.body ->> 'text' END, E'\n' ORDER BY o.seq) AS text,
    min(o.thread_ts) AS thread_ts
  FROM slack_outbox o
  WHERE ${sql`o.session_id = rr.session_id`} AND o.kind = 'reply'
    AND o.status = 'sent' AND o.channel_id = place.channel_id
    AND o.body ->> 'look' IS DISTINCT FROM 'notice'
    AND NOT EXISTS (SELECT 1 FROM sessions gone
      WHERE gone.id = rr.session_id AND gone.source_deleted_at IS NOT NULL)
    AND o.sources_turn = (SELECT max(said.sources_turn) FROM slack_outbox said
      JOIN ${runTurns} own ON own.sequence = said.sources_turn
      WHERE said.session_id = rr.session_id AND said.kind = 'reply'
        AND said.status = 'sent' AND said.channel_id = place.channel_id))`;

const refused = sql`${unansweredInRun({
  sessionId: sql`rr.session_id`,
  from: sql`rr.turn_sequence`,
  until: nextSequence,
  agentId: sql`r.agent_id`,
})} > 0`;

// A look-around kept from guests is of the home channel; a task, of its own.
const place = () => sql`JOIN LATERAL (SELECT kept.from_guests,
    r.workspace_id, r.installation_id,
    CASE WHEN kept.from_guests AND r.kind = 'look_around' THEN ${liveHome}
      ELSE r.channel_id END AS channel_id
  FROM (SELECT ${keptFromGuests()} AS from_guests) kept) place
  ON place.channel_id IS NOT NULL`;

const writer = sql`JOIN agents a ON a.id = r.agent_id AND a.deleted_at IS NULL
  JOIN slack_installations i ON i.id = r.installation_id
  JOIN slack_apps sa ON sa.app_id = i.app_id AND sa.agent_id = r.agent_id`;

const locale = noticeLocale(
  sql`a.active_release_id`,
  sql`(SELECT u.locale FROM users u WHERE u.id = r.created_by_user_id)`,
);

type PlaceRow = {
  workspace_id: string;
  agent_id: string;
  slack_app_id: string;
  installation_id: string;
  team_id: string;
  channel_id: string;
  locale: UserLocale | null;
};
const placeColumns = sql`r.workspace_id, r.agent_id, sa.id AS slack_app_id,
  r.installation_id, i.team_id, place.channel_id, ${locale} AS locale`;
const placeOf = (row: PlaceRow): RoutineDigestPlace => ({
  workspaceId: row.workspace_id,
  agentId: row.agent_id,
  slackAppId: row.slack_app_id,
  installationId: row.installation_id,
  teamId: row.team_id,
  channelId: row.channel_id,
  locale: row.locale ?? DEFAULT_USER_LOCALE,
});

type RunRow = PlaceRow &
  StoredPause & {
    id: string;
    routine_id: string;
    name: string;
    kind: RoutineDigestRun["kind"];
    schedule: RoutineSchedule;
    routine_state: string;
    scheduled_at: Date | string;
    state: RoutineDigestRun["state"];
    reason: RoutineSkipReason | null;
    /** Whether the routine keeps a repository's packages updated. */
    updates: boolean;
    source_deleted: boolean;
    created_at: Date | string;
    ended_at: Date | string | null;
    own_ts: string | null;
    thread_ts: string | null;
    proposals: number;
    proposals_ts: string | null;
    tokens: string | null;
    cost_usd: string | null;
    unpriced: boolean | null;
    answer: string | null;
    refused: boolean;
    continued: boolean;
    pull_requests: { number: number; url: string }[];
  };

const PAUSED = {
  person: null,
  managing_team_changed: "paused.managing_team_changed",
  channel_shared: "paused.channel_shared",
  misses: "paused.misses",
  ignored: "paused.ignored",
} as const satisfies Record<RoutinePausedReason, RoutineDigestReason | null>;

/** An updates routine's skip is stored by the name every release knows. */
function reasonOf(row: RunRow): RoutineDigestRun["reason"] {
  if (row.state === "failed" && row.reason === null && row.source_deleted) {
    return "source_deleted";
  }
  if (row.updates && row.reason === "sharing_unconfirmed") {
    return "channel_guests";
  }
  return row.updates && row.reason === "source_unreadable"
    ? "packages_unread"
    : row.reason;
}

function runOf(row: RunRow): RoutineDigestRun {
  const paused = row.routine_state === "paused" ? pausedReasonOf(row) : null;
  return {
    runId: row.id,
    routineId: row.routine_id,
    name: row.name,
    kind: row.kind,
    schedule: row.schedule,
    scheduledAt: new Date(row.scheduled_at),
    state: row.state,
    reason: reasonOf(row),
    pausedReason: paused === null ? null : PAUSED[paused],
    startedAt: new Date(row.created_at),
    endedAt: row.ended_at === null ? null : new Date(row.ended_at),
    post:
      row.proposals_ts !== null
        ? { ts: row.proposals_ts }
        : row.own_ts === null
          ? null
          : {
              ts: row.own_ts,
              ...(row.thread_ts !== null && { threadTs: row.thread_ts }),
            },
    tokens: row.tokens === null ? null : Number(row.tokens),
    costUsd:
      row.cost_usd === null || row.unpriced ? null : Number(row.cost_usd),
    answer: row.answer,
    refused: row.refused,
    continued: row.continued,
    pullRequests: row.pull_requests,
    proposals: row.proposals,
  };
}

export function createPostgresRoutineDigestStore(
  db: Database,
): RoutineDigestStore {
  const kept = keptFromChannel(
    db,
    sql.raw("s"),
    sql.raw("r"),
    sql.raw("place"),
  );
  return {
    async on() {
      return rowsOf<{
        agent_id: string;
        workspace_id: string;
        starts_at: string;
        ends_at: string;
        time_zone: string;
        handled_at: Date | string;
      }>(
        await db.execute(sql`
          SELECT d.* FROM agent_routine_digests d
          JOIN agents a ON a.id = d.agent_id AND a.deleted_at IS NULL
          WHERE d.enabled ORDER BY d.agent_id`),
      ).map((row) => ({
        workspaceId: row.workspace_id,
        agentId: row.agent_id,
        startsAt: row.starts_at,
        endsAt: row.ends_at,
        timeZone: row.time_zone,
        handledAt: new Date(row.handled_at),
      }));
    },

    async runsIn(agent, { start, end }) {
      const within = (run: SQL) =>
        sql`(${run}.scheduled_at >= ${start.toISOString()}::timestamptz
          AND ${run}.scheduled_at < ${end.toISOString()}::timestamptz)`;
      const rows = rowsOf<RunRow>(
        await db.execute(sql`
          SELECT ${placeColumns}, rr.id, rr.routine_id, r.name, r.kind,
            r.schedule, r.state AS routine_state, r.paused_reason,
            r.channel_shared_at, r.resumed_at, rr.scheduled_at, rr.state,
            rr.reason, rr.created_at, rr.ended_at, r.thread_ts,
            r.updates_repository_id IS NOT NULL AS updates,
            EXISTS (SELECT 1 FROM sessions s WHERE s.id = rr.session_id
              AND s.source_deleted_at <= rr.ended_at) AS source_deleted,
            CASE WHEN place.channel_id = r.channel_id
              THEN rr.notice_ts END AS own_ts,
            offered.proposals, offered.ts AS proposals_ts,
            used.tokens, used.cost_usd, used.unpriced,
            answer.text AS answer, ${refused} AS refused,
            rr.continued_at IS NOT NULL AS continued,
            (SELECT coalesce(json_agg(json_build_object(
                'number', p.external_id::int, 'url', p.url)
                ORDER BY p.created_at), '[]')
              FROM session_outcomes p
              WHERE p.session_id = rr.session_id AND p.external_id IS NOT NULL
                AND p.type = 'github_pull_request'
                AND p.created_at >= rr.created_at
                AND p.created_at <= coalesce(rr.ended_at, now()))
              AS pull_requests
          FROM routines r JOIN routine_runs rr ON rr.routine_id = r.id
          ${writer} ${place()}
          JOIN LATERAL (SELECT count(*)::int AS proposals,
              coalesce(min(post.slack_ts), min(card.slack_ts)) AS ts
            FROM task_proposals p
            JOIN slack_outbox card
              ON card.dedupe_key = 'look_around_proposal:' || p.id::text
              AND card.status = 'sent' AND card.channel_id = place.channel_id
            LEFT JOIN slack_outbox post
              ON post.dedupe_key = 'look_around_post:' || rr.id::text
              AND post.status = 'sent'
            WHERE p.routine_run_id = rr.id AND NOT ${proposalOfHidden()})
            offered ON true
          -- A call is of the turn that ran when it was recorded, or had last.
          JOIN LATERAL (SELECT
              sum(u.input_tokens + u.output_tokens
                + u.cache_creation_input_tokens + u.cache_read_input_tokens)
                ::text AS tokens,
              sum(u.cost_usd)::text AS cost_usd,
              bool_or(u.priced_by = 'unknown') AS unpriced
            FROM provider_usage u
            JOIN ${runTurns} own ON u.recorded_at >= own.started_at
              AND u.recorded_at < coalesce(own.until, 'infinity')
            WHERE u.session_id = rr.session_id) used ON true
          LEFT JOIN LATERAL ${answered} answer ON true
          WHERE r.workspace_id = ${agent.workspaceId}::uuid
            AND r.agent_id = ${agent.agentId}::uuid AND r.state <> 'deleted'
            AND ${within(sql`rr`)}
            AND NOT EXISTS (SELECT 1 FROM routine_runs x
              LEFT JOIN sessions s ON s.id = x.session_id
              WHERE x.routine_id = r.id
                AND (${within(sql`x`)} OR r.thread_ts IS NOT NULL)
                AND ${kept})
          ORDER BY rr.scheduled_at, rr.id`),
      );
      const channels = new Map<string, RunRow[]>();
      for (const row of rows) {
        const key = `${row.installation_id}:${row.channel_id}`;
        channels.set(key, [...(channels.get(key) ?? []), row]);
      }
      // Its language is the latest run's, as that run's own first line.
      return [...channels.values()].map((of) => ({
        place: placeOf(of.at(-1) as RunRow),
        runs: of.map(runOf),
      }));
    },

    async namesOf({ workspaceId, installationId }, slackUserIds) {
      if (slackUserIds.length === 0) return new Map();
      const rows = rowsOf<{ id: string; name: string }>(
        await db.execute(sql`
          SELECT la.external_user_id AS id, u.display_name AS name
          FROM linked_accounts la JOIN users u ON u.id = la.user_id
          WHERE la.provider = 'slack' AND la.status <> 'revoked'
            AND la.workspace_id = ${workspaceId}::uuid
            AND la.external_tenant = (SELECT i.team_id
              FROM slack_installations i WHERE i.id = ${installationId}::uuid)
            AND la.external_user_id = ANY(${`{${slackUserIds.join(",")}}`}::text[])`),
      );
      return new Map(rows.map(({ id, name }) => [id, name]));
    },

    handled: (agentId, end) => routineDigestHandled(db, agentId, end),

    async leftUndone(limit) {
      const starts = Object.values(NOT_DONE_LINE_STARTS);
      const rows = rowsOf<
        PlaceRow & {
          run_id: string;
          thread_ts: string;
          answer: string;
          from_guests: boolean;
        }
      >(
        await db.execute(sql`
          -- Materialized: few runs a day were refused a call, which the
          -- planner does not know.
          WITH rr AS MATERIALIZED (
            SELECT run.* FROM routine_runs run
            WHERE run.ended_at > now() - interval '1 day'
              AND run.session_id IS NOT NULL AND run.continued_at IS NULL
              AND EXISTS (SELECT 1 FROM no_approver_notices refusal
                WHERE refusal.session_id = run.session_id)
              AND NOT EXISTS (SELECT 1 FROM slack_outbox told
                WHERE told.dedupe_key = ${routineContinueKey("")}::text || run.id))
          SELECT ${placeColumns}, rr.id AS run_id,
            answer.thread_ts, answer.text AS answer, place.from_guests
          FROM rr JOIN routines r ON r.id = rr.routine_id
            AND r.state <> 'deleted'
          JOIN sessions s ON s.id = rr.session_id
          ${writer} ${place()}
          JOIN LATERAL ${answered} answer ON answer.thread_ts <> ''
          WHERE ${refused} AND NOT ${kept}
            -- As workLeftUndone: any other row would come back all day.
            AND regexp_replace(substring(
                rtrim(answer.text, E' \n\r\t') from '[^\n]*$'), '[*_\`]', '', 'g')
              ~ ${`^\\s*(${starts.join("|")})\\s*\\S`}
          ORDER BY rr.ended_at, rr.id LIMIT ${limit}`),
      );
      return rows.map((row) => ({
        runId: row.run_id,
        place: placeOf(row),
        threadTs: row.thread_ts,
        answer: row.answer,
        membersOnly: row.from_guests && !row.channel_id.startsWith("D"),
      }));
    },
  };
}

/** The line about work a run left undone, as it went up, and its run. */
export type RoutineContinueLine = {
  workspaceId: string;
  agentId: string;
  sessionId: string;
  installationId: string;
  channelId: string;
  threadTs: string;
  ts: string;
  body: SurfaceOutboxBody;
};

/** Null for a run with no such line in Slack. */
export async function routineContinueLine(
  db: Database,
  runId: string,
): Promise<RoutineContinueLine | null> {
  const [row] = rowsOf<{
    workspace_id: string;
    agent_id: string;
    session_id: string;
    installation_id: string;
    channel_id: string;
    thread_ts: string;
    slack_ts: string;
    body: SurfaceOutboxBody;
  }>(
    await db.execute(sql`
      SELECT o.workspace_id, o.agent_id, rr.session_id, o.installation_id,
        o.channel_id, o.thread_ts, o.slack_ts, o.body
      FROM slack_outbox o JOIN routine_runs rr ON rr.id = ${runId}::uuid
      WHERE o.dedupe_key = ${routineContinueKey(runId)}
        AND o.slack_ts IS NOT NULL AND rr.session_id IS NOT NULL`),
  );
  return row === undefined
    ? null
    : {
        workspaceId: row.workspace_id,
        agentId: row.agent_id,
        sessionId: row.session_id,
        installationId: row.installation_id,
        channelId: row.channel_id,
        threadTs: row.thread_ts,
        ts: row.slack_ts,
        body: row.body,
      };
}

/**
 * Takes the run's continuation (`takeRoutineContinue`) and has its line say
 * so: `over`, which may mention the presser.
 */
export const askRoutineContinue = (
  db: Database,
  runId: string,
  by: { userId: string; slackUserId: string; over: string },
): Promise<boolean> =>
  db.transaction(async (tx) => {
    if (!(await takeRoutineContinue(tx, runId, by.userId))) return false;
    const said: Partial<SurfaceOutboxBody> = {
      over: by.over,
      mention_user_ids: [by.slackUserId],
    };
    await tx.execute(sql`
      UPDATE slack_outbox SET body = body || ${JSON.stringify(said)}::jsonb
      WHERE dedupe_key = ${routineContinueKey(runId)}`);
    return true;
  });

/** Gives back what the person took: the session took no message of theirs. */
export const unaskRoutineContinue = (
  db: Database,
  runId: string,
  userId: string,
): Promise<void> =>
  db.transaction(async (tx) => {
    await leaveRoutineContinue(tx, runId, userId);
    await tx.execute(sql`
      UPDATE slack_outbox SET body = body - 'over' - 'mention_user_ids'
      WHERE dedupe_key = ${routineContinueKey(runId)}`);
  });
