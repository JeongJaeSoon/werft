import {
  AFTER_TURN_FIELD,
  BUDGET_ACCOUNT_REFUSED_EVENT_CODE,
  BUDGET_OWNER_KIND_VALUES,
  finalReplyText,
  type McpRefusal,
  type RuntimeKind,
  SESSION_REFUSED_LIMIT_VALUES,
  type SessionRefusedLimit,
  TURN_TAKEN_ALONG_REASON,
  UNFINISHED_TURN_STATUSES,
  WERFT_MCP_SERVER,
  WERFT_PROGRESS_TOOL,
  withStoredNeutralFields,
} from "@werft-ai/contracts";
import {
  REQUESTER_REFUSALS_TOLD,
  SHARED_TOOLS_ERRORS,
  type SurfaceUnansweredTurn,
  type SurfaceUnpostedInstruction,
  WERFT_CODE_CHANNEL_TOOL,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { sessionStarter } from "../access-control/index.ts";
import { budgetMonthStartInstant } from "../limits/index.ts";
import { readEach, rowsOfEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  events,
  pendingRequests,
  sessions,
  turns,
  workspaceMcpConnections,
} from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { actionableOfTurn, sessionAwaitsApproval } from "./pending-status.ts";
import {
  type Expression,
  type SessionAlias,
  sessionAlias,
} from "./session-fragments.ts";
import {
  columnAsJoined,
  privateSession,
  type SessionRowName,
} from "./session-projections.ts";
import { leftUnknown } from "./status-sets.ts";

// What a session's turns, events, requests and launches say about its work,
// as SQL another domain puts in its own statement: one statement, one
// snapshot, its plan as it was. A fragment reads the row an alias of that
// statement names; what it says of it is this domain's to say.

/** The alias of the outer statement's turns row whose wait a fragment reads. */
export type WaitingTurnAlias = '"turns"' | "ot";
/** The alias of the outer statement's turns row a later turn passed. */
export type PassedTurnAlias = "t" | "et" | "lt";
/** The alias of the outer statement's after-turn result row. */
export type AfterTurnResultAlias = "e" | "le" | "he" | "br";

// A turn stopped before it had anything to post.
const STOPPED_TURNS = sqlLiterals(["interrupted", "cancelled"]);

/** Whether `turn` completed. */
export const turnCompleted = (turn: WaitingTurnAlias | PassedTurnAlias) =>
  sql`${sql.raw(turn)}.status = 'completed'`;

/** The columns of `turn`'s row another domain's statement compares. */
export const waitingTurnColumns = (turn: WaitingTurnAlias) => {
  const at = sql.raw(turn);
  return {
    channel: sql`${at}.channel`,
    createdAt: sql`${at}.created_at`,
    sequence: sql`${at}.sequence`,
  };
};

/**
 * What tells apart the places a session's turns are answered in, of the Slack
 * channel a turn was asked in and when.
 */
export type TurnPlace = (askedIn: SQL, askedAt: SQL) => SQL;

/**
 * `place` of the turns row `turn`. One that goes on with an earlier turn's
 * work, as it was cut off or what it handed on came back, was asked where
 * and when that one was.
 */
export const turnPlace = (turn: SQL, place: TurnPlace) => {
  const asked = (what: SQL) => sql`(SELECT ${what} FROM turns aq
    WHERE aq.session_id = ${turn}.session_id
      AND aq.sequence = coalesce(${turn}.asked_sequence, ${turn}.sequence))`;
  return place(
    asked(sql`aq.slack_message->>'channel_id'`),
    asked(sql`aq.created_at`),
  );
};

/** Whether `later` and `turn`, of one session, are answered in the same place. */
export const samePlace = (place: TurnPlace, later: SQL, turn: SQL) =>
  sql`${turnPlace(later, place)} = ${turnPlace(turn, place)}`;

/**
 * Whether a later turn of `turn`'s session answered in the same place, not
 * stopped, is still to end or ended. A later outcome_unknown does not count:
 * recovery may yet cancel it. Nor, in the place `untilApproval`, does one
 * still to end while the session waits on an approval.
 */
export const laterTurnLeft = (
  db: Database,
  turn: WaitingTurnAlias,
  place: TurnPlace,
  untilApproval: SQL,
) => {
  const at = sql.raw(turn);
  return sql`EXISTS (
    SELECT 1 FROM turns wt
    WHERE wt.session_id = ${at}.session_id
      AND wt.sequence > ${at}.sequence
      AND wt.status NOT IN (${STOPPED_TURNS}, 'outcome_unknown')
      AND ${samePlace(place, sql`wt`, at)}
      AND (wt.status IN ('completed', 'failed')
        OR ${turnPlace(at, place)} <> ${untilApproval}
        OR NOT ${sessionAwaitsApproval(db, sql`${at}.session_id`)}))`;
};

/**
 * Whether the work went on past `turn` for good: a later turn answered in the
 * same place completed or failed. Those stay ended, so this holds once true.
 */
export const laterTurnEnded = (turn: PassedTurnAlias, place: TurnPlace) => {
  const at = sql.raw(turn);
  return sql`EXISTS (
    SELECT 1 FROM turns pt
    WHERE pt.session_id = ${at}.session_id
      AND pt.sequence > ${at}.sequence
      AND pt.status IN ('completed', 'failed')
      AND ${samePlace(place, sql`pt`, at)})`;
};

/** Whether the outer statement's `sessions` row is paused. */
export const sessionPaused = sql<boolean>`${sessions.admissionState} = 'paused'`;

// Of the outer statement's `turns` row:
// The refusal recordBudgetAccountRefusal kept on a failed turn, and whether
// it is the session's first while the limit holds: no refusal told before
// it (on an earlier turn that ended with a post, so not completed, stopped
// or turnless) after the last completed turn ended, in the same budget month.
// Found by the turn's attempt, the one its refused call ran in, so the
// partial (session, attempt) index bounds the read to that attempt.
export const budgetRefusalOfTurn = sql<NonNullable<
  SurfaceUnansweredTurn["budgetRefusal"]
> | null>`(
  CASE WHEN ${turns.status} <> 'completed' THEN (
    -- An event an older image wrote keeps no reserve cost: the key is left out.
    SELECT jsonb_strip_nulls(jsonb_build_object(
      'owner', r.payload->>'budget_owner',
      'reserveCost', r.payload->>'reserve_cost_usd',
      'timeZone', r.payload->>'budget_time_zone',
      'liftsOn', r.payload->>'budget_lifts_on',
      'zero', CASE WHEN r.payload->>'budget_zero' = 'true' THEN true END,
      'held', CASE WHEN r.payload->>'budget_held' = 'true' THEN true END,
      'first', NOT EXISTS (
        SELECT 1 FROM events p
        WHERE p.session_id = r.session_id
          AND p.type = 'error'
          AND p.payload->>'code' = ${BUDGET_ACCOUNT_REFUSED_EVENT_CODE}
          AND p.payload ? 'budget_owner'
          AND p.id < r.id
          AND EXISTS (
            SELECT 1 FROM ${turns} pt
            WHERE pt.id = p.turn_id
              AND pt.sequence < ${turns.sequence}
              AND pt.status IN ('failed', 'outcome_unknown'))
          AND p.created_at >= ${budgetMonthStartInstant(sql`r.created_at`)}
          AND p.created_at > coalesce((
            SELECT max(ct.ended_at) FROM ${turns} ct
            WHERE ct.session_id = r.session_id
              AND ct.status = 'completed'
              AND ct.sequence < ${turns.sequence}), '-infinity'))))
    FROM events r
    WHERE r.session_id = ${turns.sessionId}
      AND r.attempt_id = ${turns.attemptId}
      AND r.turn_id = ${turns.id}
      AND r.type = 'error'
      AND r.payload->>'code' = ${BUDGET_ACCOUNT_REFUSED_EVENT_CODE}
      AND r.payload->>'budget_owner' IN (${sqlLiterals(BUDGET_OWNER_KIND_VALUES)})
    ORDER BY r.id
    LIMIT 1)
  END
)`;

/**
 * Whether a budget refused a call of the turn: an account's refusal or one
 * of the session's own limits, each kept as an `error` event BUDGET_EXCEEDED
 * on it. The engine reads the proxy's 403 as an authentication failure, so
 * this, not the engine's word, says the budget ended the turn.
 */
export function budgetRefusedOnTurn(sessionId: SQL, turnRowId: SQL): SQL {
  return sql`EXISTS (
    SELECT 1 FROM events e
    WHERE e.session_id = ${sessionId} AND e.turn_id = ${turnRowId}
      AND e.type = 'error'
      AND e.payload->>'code' = ${BUDGET_ACCOUNT_REFUSED_EVENT_CODE}
      AND (e.payload ? 'budget_owner' OR e.payload ? 'session_limit'))`;
}

/** How a budget ended a turn; `no_budget` where all of it was used up. */
export type BudgetEnd =
  | "budget_zero"
  | "no_budget"
  | "budget_too_small"
  | "budget_held"
  | "session_limit"
  | "unknown_price";

/**
 * Whether all the events of the turn `turn` are still here to read: a purge
 * deletes them and an archive moves them, the refusals kept among them too.
 */
export function turnEventsKept(turn: "t" | "turns"): SQL {
  const t = sql.raw(turn);
  return sql`(EXISTS (
      SELECT 1 FROM events e
      WHERE e.session_id = ${t}.session_id AND e.turn_id = ${t}.id)
    AND NOT EXISTS (
      SELECT 1 FROM session_event_archives a
      WHERE a.session_id = ${t}.session_id
        AND a.last_created_at >= ${t}.created_at))`;
}

/**
 * How a budget ended `turn`, of a turn that one did: with no refusal among
 * its events the session's own total did. Null where those are gone, and
 * nothing says which it was.
 */
export const budgetEndTold = (turn: "t" | "turns") =>
  sql<BudgetEnd | null>`coalesce(
    ${budgetEndOfTurn(sql`${sql.raw(turn)}.session_id`, sql`${sql.raw(turn)}.id`)},
    CASE WHEN ${turnEventsKept(turn)} THEN 'session_limit' END)`;

/**
 * Which of a turn's budget refusals ended it, the last one kept; null where
 * budgetRefusedOnTurn is false.
 */
export function budgetEndOfTurn(
  sessionId: SQL,
  turnRowId: SQL,
): SQL<BudgetEnd | null> {
  return sql<BudgetEnd | null>`(
    SELECT CASE
      WHEN e.payload->>'session_limit' = 'unknown_price_tokens' THEN 'unknown_price'
      WHEN NOT e.payload ? 'budget_owner' THEN 'session_limit'
      WHEN e.payload->>'budget_zero' = 'true' THEN 'budget_zero'
      WHEN e.payload->>'budget_held' = 'true' THEN 'budget_held'
      WHEN e.payload ? 'reserve_cost_usd' THEN 'budget_too_small'
      ELSE 'no_budget' END
    FROM events e
    WHERE e.session_id = ${sessionId} AND e.turn_id = ${turnRowId}
      AND e.type = 'error'
      AND e.payload->>'code' = ${BUDGET_ACCOUNT_REFUSED_EVENT_CODE}
      AND (e.payload ? 'budget_owner' OR e.payload ? 'session_limit')
    ORDER BY e.id DESC LIMIT 1)`;
}

// The session's own limit recordSessionLimitRefusal kept on a failed turn
// (one per turn), by the turn's attempt as budgetRefusalOfTurn reads its own.
// Not on one of unknown outcome: raising the limit does not decide it.
export const sessionLimitOfTurn = sql<SessionRefusedLimit | null>`(
  CASE WHEN ${turns.status} = 'failed' THEN (
    SELECT r.payload->>'session_limit'
    FROM events r
    WHERE r.session_id = ${turns.sessionId}
      AND r.attempt_id = ${turns.attemptId}
      AND r.turn_id = ${turns.id}
      AND r.type = 'error'
      AND r.payload->>'code' = ${BUDGET_ACCOUNT_REFUSED_EVENT_CODE}
      AND r.payload->>'session_limit' IN (${sqlLiterals(SESSION_REFUSED_LIMIT_VALUES)})
    ORDER BY r.id
    LIMIT 1)
  END
)`;

// The Slack kind of whoever asked for the outer statement's `turns` row.
const slackRequesterKind = sql`coalesce(
  ${turns.requesterAuth}->>'slack_user_kind',
  ${turns.requesterAuth}->'root'->'requester_auth'->>'slack_user_kind')`;

/** Whether a Slack guest or a person of another organization asked for it. */
export const turnAskedByOutsider = sql`${slackRequesterKind} IN ('guest', 'external')`;

/**
 * Why the turn left the workspace's MCP servers unused: an exchange of it the
 * egress refused for its place, looked for among the receipts of the time it
 * ran, so a long history is not read. A refusal the worker met as it started, before
 * it took the turn, names no turn: its attempt's, up to the turn's end, counts.
 * `mcp_place_external`: `requester` when a Slack guest or a person of another
 * organization asked for it, or the refusal says it was for who asked, else
 * `shared_channel`, as for a channel that keeps connected tools off. Only for
 * what Slack did not say: `unconfirmed`. Only for who asked for another turn
 * of the attempt: `earlier_requester`; of the session, for a turn no person
 * started: `agent_turn`. Null when none was refused so.
 */
export const workspaceToolsSkippedOfTurn = sql<NonNullable<
  SurfaceUnansweredTurn["workspaceToolsSkipped"]
> | null>`(
  SELECT CASE
    WHEN bool_or(mr.result->>'reason' = 'mcp_place_external')
    THEN CASE
      WHEN ${turnAskedByOutsider}
        OR bool_or(mr.result->>'reason' = 'mcp_place_external' AND mr.result->>'for_requester' = 'true')
      THEN 'requester' ELSE 'shared_channel' END
    WHEN bool_or(mr.result->>'reason' IN ('shared_tools_workspace_off', 'shared_tools_channel_off'))
    THEN 'shared_channel'
    WHEN bool_or(mr.result->>'reason' IN ('mcp_place_unconfirmed', 'shared_tools_unconfirmed'))
    THEN 'unconfirmed'
    WHEN bool_or(mr.result->>'reason' = 'attempt_outside_requester')
    THEN 'earlier_requester'
    WHEN bool_or(mr.result->>'reason' = 'session_outside_requester')
    THEN 'agent_turn'
  END
  FROM receipts mr
  WHERE mr.owner_id = ${sessions.ownerId}
    AND mr.created_at >= ${turns.createdAt}
    AND mr.created_at <= coalesce(${turns.endedAt}, now()) + interval '1 minute'
    AND mr.operation = 'call_mcp'
    AND mr.target_ref->>'session_id' = ${turns.sessionId}::text
    AND mr.result->>'reason' IN (${sqlLiterals([...REQUESTER_REFUSALS_TOLD, ...Object.keys(SHARED_TOOLS_ERRORS)])})
    AND mr.result->>'server_id' IS DISTINCT FROM 'github'
    AND (
      mr.target_ref->>'turn_id' = ${turns.sequence}::text
      OR (
        mr.target_ref->>'turn_id' IS NULL
        AND mr.result->>'attempt_id' = ${turns.attemptId}
        AND (${turns.endedAt} IS NULL OR mr.created_at <= ${turns.endedAt})
      )
    )
)`;

/**
 * The addresses off the lists that the egress refused in the turn, in any of
 * its attempts, each once, by first refusal. Null when none was. A refusal
 * with a reason is of a request to an address that is open (a method or a
 * path), or of nothing an owner opens.
 */
export const egressDeniedOfTurn = sql<NonNullable<
  SurfaceUnansweredTurn["egressDenied"]
> | null>`(
  SELECT jsonb_agg(jsonb_build_object('host', d.host, 'port', d.port)
    ORDER BY d.first, d.host, d.port)
  FROM (
    SELECT ed.host, ed.port, min(ed.created_at) AS first
    FROM egress_denials ed
    WHERE ed.session_id = ${turns.sessionId}
      AND ed.turn_id = ${turns.id}
      AND ed.reason IS NULL
      AND ed.connection_reason IS NULL
      AND NOT ed.credential_route
    GROUP BY ed.host, ed.port
  ) d
)`;

/**
 * Whether a GitHub tool was refused in the turn for who took part in its work
 * (`recordRequesterRefusal`). Null when none was.
 */
export const githubRefusedOfTurn = sql<true | null>`(
  SELECT true FROM receipts gr
  WHERE gr.owner_id = ${sessions.ownerId}
    AND gr.created_at >= ${turns.createdAt}
    AND gr.created_at <= coalesce(${turns.endedAt}, now()) + interval '1 minute'
    AND gr.operation = 'call_mcp'
    AND gr.target_ref->>'session_id' = ${turns.sessionId}::text
    AND gr.target_ref->>'turn_id' = ${turns.sequence}::text
    AND gr.result->>'server_id' = 'github'
    AND gr.result->>'reason' IN (${sqlLiterals(REQUESTER_REFUSALS_TOLD)})
  LIMIT 1
)`;

/**
 * The MCP servers the turn called on another account than the person's own,
 * each once, by name, as its receipts say to tell
 * (`ownAccountUnusedResult`), and those it had none to call on until the
 * person signs in again (`turns.sign_in_again`), while they alone read the
 * session. Null when there is neither.
 */
export const ownAccountsUnusedOfTurn = sql<NonNullable<
  SurfaceUnansweredTurn["ownAccountsUnused"]
> | null>`(
  SELECT jsonb_agg(jsonb_build_object(
      'server', u.server, 'reason', u.reason, 'used', u.used)
    ORDER BY u.server COLLATE "C")
  FROM (
    SELECT ur.result->>'server_id' AS server,
      max(ur.result->>'own_account_unused') AS reason,
      min(ur.result->>'connection_owner') AS used
    FROM receipts ur
    WHERE ur.owner_id = ${sessions.ownerId}
      AND ur.created_at >= ${turns.createdAt}
      AND ur.created_at <= coalesce(${turns.endedAt}, now()) + interval '1 minute'
      AND ur.operation = 'call_mcp'
      AND ur.status = 'accepted'
      AND ur.target_ref->>'session_id' = ${turns.sessionId}::text
      AND ur.target_ref->>'turn_id' = ${turns.sequence}::text
      AND ur.result ? 'own_account_unused'
    GROUP BY 1
    UNION ALL
    SELECT si.told->>'name', 'sign_in_again', 'none'
    FROM jsonb_array_elements(${turns.signInAgain}) AS si(told)
    WHERE NOT si.told ? 'todo' AND ${privateSession(sessionAlias("sessions"))}
      -- One its work waits for has a notice of its own.
      AND NOT EXISTS (
        SELECT 1 FROM mcp_connection_waits cw
        WHERE cw.session_id = ${turns.sessionId}
          AND cw.turn_sequence = coalesce(${turns.askedSequence}, ${turns.sequence})
          AND cw.server_id::text = si.told->>'id')
  ) u
)`;

// Receipt `mr` is a call of the turn whose person was told it was not taken.
const toldInTurn = sql`mr.owner_id = ${sessions.ownerId}
      AND mr.created_at >= ${turns.createdAt}
      AND mr.created_at <= coalesce(${turns.endedAt}, now()) + interval '1 minute'
      AND mr.operation = 'call_mcp'
      AND mr.target_ref->>'session_id' = ${turns.sessionId}::text
      AND mr.target_ref->>'turn_id' = ${turns.sequence}::text
      AND mr.result ? 'told'`;

/**
 * What the person who asked for the turn was told of the MCP servers that did
 * not take a call of it (`tellMcpRefusal`), and of those it started without
 * for want of the agent's own account, each once. Null when nothing was.
 */
export const mcpRefusalsOfTurn = sql<McpRefusal[] | null>`(
  SELECT jsonb_agg(m.told ORDER BY m.told->>'server' COLLATE "C", m.told->>'reason')
  FROM (
    SELECT jsonb_build_object('server', ao.told->>'name', 'reason', ao.told->>'todo') AS told
    FROM jsonb_array_elements(${turns.signInAgain}) AS ao(told)
    WHERE ao.told ? 'todo'
    UNION
    SELECT mr.result->'told'
    FROM receipts mr
    WHERE ${toldInTurn}
  ) m
)`;

/**
 * Whose own accounts the turn's calls could use. The agent goes on by itself
 * for whoever started the session: on nobody else's words does it leave an own
 * account unused.
 */
export const askedByOfTurn = () => sql<
  string | null
>`CASE ${turns.requesterKind}
    WHEN 'user' THEN ${turns.requesterId}
    WHEN 'agent' THEN (${sessionStarter})::text END`;

/**
 * The servers of those refusals the person has connected an account of their
 * own to since: nothing asks them to any more. Null when there is none.
 */
export const mcpConnectedSinceTurn = () => sql<string[] | null>`(
  SELECT jsonb_agg(DISTINCT mr.result->'told'->>'server')
  FROM receipts mr
  JOIN ${workspaceMcpConnections} mc
    ON mc.server_id::text = mr.result->>'workspace_server_id'
    AND mc.subject = 'user:' || ${askedByOfTurn()}
    AND mc.state = 'active' AND mc.connected_at > mr.created_at
  WHERE ${toldInTurn}
)`;

/** Whether a person's assistant sent the turn of the query's `turns` for them. */
export const sentByAssistant = sql<boolean>`EXISTS (
  SELECT 1 FROM assistant_drafts sd
  WHERE sd.to_session_id = ${turns.sessionId}
    AND sd.to_turn_sequence = ${turns.sequence})`;

/** What a thread is told the turn's input came by, one `owesInstruction` of. */
export const instructionChannel = sql<
  SurfaceUnpostedInstruction["channel"]
>`CASE
  WHEN ${sentByAssistant} THEN 'assistant' ELSE ${turns.channel} END`;

/** What the lines under a turn's answer are read from. */
export const turnNoteColumns = {
  githubRefused: githubRefusedOfTurn,
  ownAccountsUnused: ownAccountsUnusedOfTurn,
  workspaceToolsSkipped: workspaceToolsSkippedOfTurn,
  mcpRefusals: mcpRefusalsOfTurn,
  egressDenied: egressDeniedOfTurn,
};

/** `turnNoteColumns` as read: null for a note the turn has none of. */
type TurnNotes = {
  [N in
    | keyof typeof turnNoteColumns
    | "egressOffered"
    | "egressPageOpens"
    | "egressWithheld"]: Exclude<SurfaceUnansweredTurn[N], undefined>;
};

/** A row without the notes its turn has none of. */
export function withoutNullNotes<Rest>({
  githubRefused,
  ownAccountsUnused,
  workspaceToolsSkipped,
  mcpRefusals,
  egressDenied,
  egressOffered,
  egressPageOpens,
  egressWithheld,
  ...rest
}: Rest & TurnNotes) {
  return {
    ...rest,
    ...(githubRefused === null ? {} : { githubRefused }),
    ...(ownAccountsUnused === null ? {} : { ownAccountsUnused }),
    ...(workspaceToolsSkipped === null ? {} : { workspaceToolsSkipped }),
    ...(mcpRefusals === null ? {} : { mcpRefusals }),
    ...(egressDenied === null ? {} : { egressDenied }),
    ...(egressOffered === null ? {} : { egressOffered }),
    ...(egressPageOpens === null || egressDenied === null
      ? {}
      : { egressPageOpens }),
    ...(egressWithheld === null || egressDenied === null
      ? {}
      : { egressWithheld }),
  };
}

/** Who asked `session`'s first turn, if a person did. */
export const firstTurnActor = (session: Expression) =>
  sql`(SELECT st.actor_id FROM turns st
     WHERE st.session_id = ${session} AND st.sequence = 1)`;

/** When `session`'s first turn was asked, in epoch seconds. */
export const firstTurnStartedAt = (session: Expression) =>
  sql`(SELECT extract(epoch FROM st.created_at)::float8 FROM turns st
     WHERE st.session_id = ${session} AND st.sequence = 1)`;

/** The release `session` runs. */
export const releaseOfSession = (session: Expression) =>
  sql`(SELECT ws.agent_release_id FROM sessions ws WHERE ws.id = ${session})`;

/**
 * Whether the turn `t` is one of its own: not one a rest set aside, whose
 * input went to another (taken-along.ts). What a session's last turn says of
 * its work is read from these.
 */
export const ownTurn = (t: SQL) =>
  sql`${t}.terminal_reason IS DISTINCT FROM ${TURN_TAKEN_ALONG_REASON}`;

/**
 * The sequence of `session`'s last turn, 0 for none, read by alias `as`: a
 * query the caller puts in parentheses.
 */
export const lastTurnSequence = (
  session: Expression,
  as: "ct" | "mt" | "rt",
) => {
  const t = sql.raw(as);
  return sql`SELECT coalesce(max(${t}.sequence), 0) FROM turns ${t}
    WHERE ${t}.session_id = ${session} AND ${ownTurn(t)}`;
};

/**
 * `session`'s first turn asked at `since` or later: a query of one row the
 * caller puts in parentheses.
 */
export const firstTurnFrom = (session: Expression, since: Expression) =>
  sql`SELECT f.sequence FROM turns f
    WHERE f.session_id = ${session}
      AND f.created_at >= ${since}
    ORDER BY f.sequence
    LIMIT 1`;

/**
 * `session`'s first turn not ended, as queued:<turn> or running:<turn>. A
 * stored needs_input from before reads like running.
 */
export const unfinishedTurnMark = (session: Expression) =>
  sql`(SELECT CASE ot.status WHEN 'queued' THEN 'queued' ELSE 'running' END || ':' || ot.sequence
     FROM turns ot
     WHERE ot.session_id = ${session}
       AND ot.status IN (${sqlLiterals(UNFINISHED_TURN_STATUSES)})     ORDER BY ot.sequence
     LIMIT 1)`;

// A query the caller puts in parentheses.
const answerable = (db: Database, session: Expression, column: SQL) =>
  sql`SELECT ${column} FROM turns
  WHERE turns.session_id = ${session}
    AND EXISTS (${actionableOfTurn(db)})`;

/** The lowest turn of `session` with a request a person can still answer. */
export const firstAnswerableTurn = (db: Database, session: Expression) =>
  answerable(db, session, sql`min(turns.sequence)`);

/** The same, as a row of its `sequence`. */
export const firstAnswerableTurnRow = (db: Database, session: Expression) =>
  answerable(db, session, sql`min(turns.sequence) AS sequence`);

/** How many requests turn `sequence` of `session` has asked. */
export const requestsAskedIn = (session: Expression, sequence: Expression) =>
  sql`(
    SELECT count(*)::int FROM pending_requests wq
    JOIN turns wqt ON wqt.id = wq.turn_id
    WHERE wqt.session_id = ${session}
      AND wqt.sequence = ${sequence})`;

/** The turns table as a builder statement joins it, and its columns. */
export const turnsJoined = () => ({
  table: sql`${turns}`,
  id: columnAsJoined(turns.id),
  sessionId: columnAsJoined(turns.sessionId),
  sequence: columnAsJoined(turns.sequence),
  sources: columnAsJoined(turns.sources),
  channel: columnAsJoined(turns.channel),
  message: columnAsJoined(turns.message),
  actorId: columnAsJoined(turns.actorId),
  createdAt: columnAsJoined(turns.createdAt),
  status: columnAsJoined(turns.status),
  terminalReason: columnAsJoined(turns.terminalReason),
  attemptId: columnAsJoined(turns.attemptId),
});

/** The outer statement's turns rows under `as`, as its FROM names them. */
export const fromTurns = (as: "ot" | "t") => sql`FROM ${turns} ${sql.raw(as)}`;

/** The newest checkpoint the outer statement's turn `t` committed, if any. */
export const checkpointRevisionOfTurn = sql<number | null>`(
  SELECT max(cp.revision) FROM checkpoints cp
  WHERE cp.session_id = t.session_id AND cp.turn_id = t.id)`;

/** Whether the attempt's worker checks the files its agent picks to send. */
export const attemptChecksFiles = (attemptId: SQL) =>
  sql<boolean>`EXISTS (SELECT 1 FROM attempts ca
    WHERE ca.id = ${attemptId} AND ca.checks_files)`;

/**
 * Whether the platform runs the outer statement's cut-off turn `as` again by
 * itself: a `retry` turn goes on from it (cut-turn-retry.ts).
 */
const turnRunAgain = (as: '"turns"' | "ot" | "t") =>
  sql<boolean>`EXISTS (SELECT 1 FROM turns rt
    WHERE rt.session_id = ${sql.raw(as)}.session_id
      AND rt.prepended_turn = ${sql.raw(as)}.sequence
      AND rt.prepend_skip_reason = 'retry')`;

/**
 * Whether turn `as` is itself such a run of a cut-off turn's input, which
 * repeats an input its thread was already shown.
 */
export const turnIsRetry = (as: '"turns"' | "ot" | "t") =>
  sql<boolean>`(${sql.raw(as)}.prepend_skip_reason IS NOT DISTINCT FROM 'retry')`;

/**
 * A run again that failed and was itself run again: its thread hears once
 * that a request goes on by itself, and of its last run, not of this one.
 */
export const retryRunAgain = (as: "ot" | "t") =>
  sql<boolean>`(${sql.raw(as)}.status = 'failed' AND ${turnIsRetry(as)} AND ${turnRunAgain(as)})`;

/** What the thread hears of cut-off turn "turns": it runs again, or the runs ended. */
export const cutTurnRetryOf = sql<"again" | "gave_up" | null>`CASE
  WHEN ${turnRunAgain('"turns"')} THEN 'again'
  WHEN ${turnIsRetry('"turns"')} THEN 'gave_up'
END`;

/** Turn `turnId` joined to the outer statement under `as`. */
export const joinTurn = (
  kind: "JOIN" | "LEFT JOIN",
  as: "it" | "tt" | "t",
  turnId: "pi.turn_id" | "r.turn_id" | "i.turn_id",
) => {
  const at = sql.raw(as);
  return sql`${sql.raw(kind)} turns ${at} ON ${at}.id = ${sql.raw(turnId)}`;
};

/** Whether the outer statement's `session` has a turn whose unknown outcome
 * still holds it. */
export const sessionTurnUnknown = (session: '"sessions"."id"') =>
  sql<boolean>`EXISTS (SELECT 1 FROM turns t WHERE t.session_id = ${sql.raw(session)} AND t.status = 'outcome_unknown' AND NOT ${leftUnknown("t")})`;

/**
 * The turns of `place`'s workspace that name message `ts` of its channel as
 * a direct source, as `st`: a query the caller puts in EXISTS.
 */
export const turnsNamingSource = (
  place: { workspaceId: string; teamId: string; channelId: string },
  ts: "m.ts",
) =>
  sql`SELECT 1 FROM turns st JOIN sessions ss ON ss.id = st.session_id
                WHERE ss.workspace_id = ${place.workspaceId}::uuid
                  AND st.sources @> jsonb_build_object('direct', jsonb_build_array(
                    jsonb_build_object('team_id', ${place.teamId}::text,
                      'channel_id', ${place.channelId}::text, 'ts', ${sql.raw(ts)})))`;

/**
 * Every turn's sources by session, those of the turns a session carries on
 * from another included: in a FROM, under the caller's own name.
 */
const allTurnSources = sql`(SELECT t.session_id, t.sources FROM turns t
      UNION ALL SELECT c.session_id, c.sources FROM session_carried_turns c)`;

/**
 * The turns of the session `session` names that list sources, as `st`: a
 * query the caller tests further.
 */
export const sourcedTurnsOf = (session: "s.id") =>
  sql`SELECT 1 FROM ${allTurnSources} st
    WHERE st.session_id = ${sql.raw(session)} AND st.sources IS NOT NULL`;

/**
 * The first turn of the outer statement's `session` row, as `tt`, when it
 * lists sources: the FROM and WHERE of a query over it.
 */
export const fromFirstSourcedTurn = (session: SessionRowName) =>
  sql`FROM turns tt WHERE tt.session_id = ${sql.raw(session)}.id AND tt.sequence = 1
      AND tt.sources IS NOT NULL`;

/** The sources of the first turn of the outer statement's `session` row: a query. */
export const firstTurnSources = (session: "sessions") =>
  sql`SELECT tt.sources FROM turns tt
              WHERE tt.session_id = ${sql.raw(session)}.id AND tt.sequence = 1`;

/**
 * The source lists of `sessionId`'s turns, those through turn `throughTurn`
 * (every turn when null), with those of the turns it carries on from another.
 */
export async function sourcesThroughTurn(
  tx: Database,
  sessionId: string,
  throughTurn: number | null,
): Promise<{ sources: unknown }[]> {
  return rowsOf<{ sources: unknown }>(
    await tx.execute(sql`
        SELECT sources FROM turns
        WHERE session_id = ${sessionId}::uuid AND sources IS NOT NULL
          AND (${throughTurn}::int IS NULL
            OR sequence <= ${throughTurn}::int)
        UNION ALL
        SELECT sources FROM session_carried_turns
        WHERE session_id = ${sessionId}::uuid AND sources IS NOT NULL`),
  );
}

/**
 * Who asked turn `sequence` of `sessionId`, read only while the session is
 * `workspaceId`'s; none when it has no such turn.
 */
export async function turnRequester(
  tx: Database,
  turn: { sessionId: string; sequence: number; workspaceId: string },
): Promise<
  | { id: string; requester_kind: string | null; requester_id: string | null }
  | undefined
> {
  const [row] = rowsOf<{
    id: string;
    requester_kind: string | null;
    requester_id: string | null;
  }>(
    await tx.execute(sql`
      SELECT t.id, t.requester_kind, t.requester_id
      FROM turns t JOIN sessions s ON s.id = t.session_id
      WHERE t.session_id = ${turn.sessionId}::uuid
        AND t.sequence = ${turn.sequence}
        AND s.workspace_id = ${turn.workspaceId}::uuid`),
  );
  return row;
}

const UNASKED_KINDS: readonly (string | null)[] = [
  "agent",
  "routine",
  "slack_bot",
];

/** Whether a turn whose requester is of this kind is one no person asked for. */
export const nobodyAsked = (requesterKind: string | null) =>
  UNASKED_KINDS.includes(requesterKind);

/**
 * Whether no person asked for turn `sequence` of `sessionId`. A turn that
 * carries another on, as one a wait woke does, is whoever's that one was.
 */
export async function turnUnasked(
  tx: Database,
  turn: { sessionId: string; sequence: number },
): Promise<boolean> {
  const [row] = rowsOf<{ kind: string | null }>(
    await tx.execute(sql`
      SELECT coalesce(t.requester_auth #>> '{root,requester_kind}',
        t.requester_kind) AS kind
      FROM turns t
      WHERE t.session_id = ${turn.sessionId}::uuid
        AND t.sequence = ${turn.sequence}`),
  );
  return row !== undefined && nobodyAsked(row.kind);
}

/**
 * Who asked the turn outer outbox row `row` speaks of (its `session_id` and
 * `sources_turn`), if a person did: a query the caller puts in parentheses.
 */
export const actorOfTurn = (row: "o" | "st") => {
  const at = sql.raw(row);
  return sql`SELECT rt.actor_id FROM turns rt
         WHERE rt.session_id = ${at}.session_id
           AND rt.sequence = ${at}.sources_turn`;
};

/**
 * The turn outer outbox row `row` is a turn's input notice for (its session,
 * and the turn its key names third) while a person can still answer a request
 * of it: a query the caller puts in EXISTS.
 */
export const answerableTurnAt = (
  db: Database,
  row: "o" | "c" | '"slack_outbox"',
) => {
  const at = sql.raw(row);
  return sql`SELECT 1 FROM ${turns}
    WHERE ${turns.sessionId} = ${at}.session_id
      AND ${turns.sequence} = split_part(${at}.dedupe_key, ':', 3)::int
      AND EXISTS (${actionableOfTurn(db)})`;
};

/** Where request `requestId` of `sessionId` was answered, if it was. */
export async function answerSurfaceOf(
  db: Database,
  requestId: string,
  sessionId: string,
) {
  const [facts] = await db
    .select({ surface: pendingRequests.answerSurface })
    .from(pendingRequests)
    .where(
      and(
        eq(pendingRequests.requestId, requestId),
        eq(pendingRequests.sessionId, sessionId),
      ),
    )
    .limit(1);
  return facts?.surface ?? null;
}

/** The pending_requests table as a builder statement joins it, and its columns. */
export const pendingRequestsJoined = () => ({
  table: sql`${pendingRequests}`,
  requestId: columnAsJoined(pendingRequests.requestId),
  sessionId: columnAsJoined(pendingRequests.sessionId),
  attemptId: columnAsJoined(pendingRequests.attemptId),
  turnId: columnAsJoined(pendingRequests.turnId),
  payload: columnAsJoined(pendingRequests.payload),
  expiresAt: columnAsJoined(pendingRequests.expiresAt),
  createdAt: columnAsJoined(pendingRequests.createdAt),
});

/** The attempts table as a builder statement joins it, and its columns. */
export const attemptsJoined = () => ({
  table: sql`${attempts}`,
  id: columnAsJoined(attempts.id),
});

/**
 * A worker of `session` waiting for room `waitedMs` or longer, as the
 * session's wait_reason reads it: capacity_wait:<execution>:<generation>.
 */
export const capacityWaitMark = (session: Expression, waitedMs: number) =>
  sql`(SELECT 'capacity_wait:' || wl.execution_id || ':' || wl.generation
     FROM worker_launches wl
     JOIN executions e ON e.id = wl.execution_id
     WHERE wl.session_id = ${session}
       AND wl.slot_released_at IS NULL
       AND wl.claimed_attempt_id IS NULL
       AND e.desired_state = 'running'
       AND wl.capacity_wait_since <= clock_timestamp() - make_interval(secs => ${waitedMs / 1_000})
     ORDER BY wl.capacity_wait_since
     LIMIT 1)`;

/** Whether `session` is closed. */
export const sessionClosed = (session: SessionAlias) =>
  sql`${session}.admission_state = 'closed'`;

/** Whether `session` is open: not closed. */
export const sessionOpen = (session: SessionAlias) =>
  sql`${session}.admission_state <> 'closed'`;

/**
 * Whether `session` waits on a person's recovery decision; one stopped on a
 * deleted source takes none.
 */
export const sessionAwaitsRecovery = (session: SessionAlias) =>
  sql`${session}.admission_state = 'recovery_required' AND ${session}.source_deleted_at IS NULL`;

/**
 * What the completed turns `turnRowIds` said, in order: their assistant
 * text and tool calls, not a subagent's, nor what the engine said after the
 * turn ended.
 */
export async function answersSaid(db: Database, turnRowIds: number[]) {
  if (turnRowIds.length === 0) return [];
  return await db
    .select({
      turnId: events.turnId,
      type: events.type,
      payload: events.payload,
      neutral: events.neutral,
      runtimeKind: sql<RuntimeKind | null>`${sessions.runtimeSpec} -> 'runtime' ->> 'kind'`,
    })
    .from(events)
    .innerJoin(sessions, eq(sessions.id, events.sessionId))
    .innerJoin(
      turns,
      and(
        eq(turns.id, events.turnId),
        eq(turns.sessionId, events.sessionId),
        eq(turns.attemptId, events.attemptId),
      ),
    )
    .where(
      and(
        inArray(turns.id, turnRowIds),
        inArray(events.type, ["assistant", "tool_use"]),
        // Subagent output is the subagent's, not the turn's answer.
        sql`${events.payload}->>'parent_tool_use_id' IS NULL`,
        // Nor is what the engine said after the turn ended: the
        // turn's answer is what it had said by then.
        sql`${events.neutral}->>${AFTER_TURN_FIELD} IS NULL`,
      ),
    )
    .orderBy(asc(events.turnId), asc(events.sourceSequence));
}

/** What each of the turns answered last, as Slack posts it; none said nothing. */
export async function finalAnswers(
  db: Database,
  turnRowIds: number[],
): Promise<Map<number, string>> {
  const said = await answersSaid(db, turnRowIds);
  return new Map(
    turnRowIds.flatMap((id) => {
      const answer = finalReplyText(
        said
          .filter(({ turnId }) => turnId === id)
          .map(({ payload, neutral }) => ({
            payload: withStoredNeutralFields(payload, neutral),
          })),
      );
      return answer === "" ? [] : [[id, answer] as const];
    }),
  );
}

// The newest events of one after-turn answer a follow-up reads: what counts
// is the text after its last tool call, so a longer run loses only its start.
const AFTER_TURN_EVENTS_READ = 500;

// What String.prototype.trim removes, as finalReplyText trims.
export const JS_WHITESPACE = String.fromCharCode(
  9,
  10,
  11,
  12,
  13,
  32,
  160,
  5760,
  8192,
  8193,
  8194,
  8195,
  8196,
  8197,
  8198,
  8199,
  8200,
  8201,
  8202,
  8232,
  8233,
  8239,
  8287,
  12288,
  65279,
);
// Field `key` of event `x` as a reader reads it (withStoredNeutralFields):
// the payload's own when it has one, else the one stored beside it.
export const readField = (x: SQL, key: "text" | "tool_call") =>
  sql`coalesce(${x}.payload -> ${sql.raw(`'${key}'`)}, ${x}.neutral -> ${sql.raw(`'${key}'`)})`;
/**
 * The last text the agent wrote of `turn`, an alias of `turns`: the engine's
 * end of a turn holds none. What it said once background work of the turn
 * ended is the turn's too. One kept in parts (`continuesText`) is read whole.
 * Null for one whose events are archived.
 */
export const lastTextOfTurn = (turn: SQL) => {
  const textOf = (x: SQL) => sql`${readField(x, "text")} #>> '{}'`;
  const goesOn = (x: SQL) =>
    sql`coalesce(${x}.payload ->> 'continues' = 'true', false)`;
  const said = (x: SQL) => sql`${x}.session_id = ${turn}.session_id
      AND ${x}.turn_id = ${turn}.id AND ${x}.attempt_id = ${turn}.attempt_id
      AND ${x}.type = 'assistant'
      -- Not a subagent's.
      AND ${x}.payload ->> 'parent_tool_use_id' IS NULL
      AND ${textOf(x)} <> ''`;
  const [w, part, start] = [sql.raw("w"), sql.raw("part"), sql.raw("start")];
  return sql<string | null>`(
    SELECT CASE WHEN ${goesOn(w)} THEN (
      SELECT string_agg(${textOf(part)}, '' ORDER BY part.id) FROM events part
      WHERE ${said(part)} AND part.id <= w.id
        AND part.id >= coalesce((
          SELECT max(start.id) FROM events start
          WHERE ${said(start)} AND start.id <= w.id AND NOT ${goesOn(start)}), 0)
    ) ELSE ${textOf(w)} END
    FROM events w WHERE ${said(w)}
    ORDER BY w.id DESC LIMIT 1)`;
};
// Event `x` is a tool call as eventToolCall reads one.
export const isToolCall = (x: SQL) => {
  const call = readField(x, "tool_call");
  // Never NULL: a field it lacks makes it no tool call, as in TS.
  return sql`coalesce(jsonb_typeof(${x}.payload) = 'object'
    AND jsonb_typeof(${call}) = 'object'
    AND jsonb_typeof(${call} -> 'id') = 'string'
    AND ${call} ->> 'id' <> ''
    AND jsonb_typeof(${call} -> 'name') = 'string'
    AND ${call} -> 'input' IS NOT NULL, false)`;
};
// Calls that do none of a turn's work: the move itself, finding the tool for
// it, and the note of what the agent does.
const MOVE_TOOL = `mcp__${WERFT_MCP_SERVER}__${WERFT_CODE_CHANNEL_TOOL}`;
const NO_WORK_TOOLS = [
  MOVE_TOOL,
  `mcp__${WERFT_MCP_SERVER}__${WERFT_PROGRESS_TOOL}`,
  "ToolSearch",
];
/**
 * Whether the turn numbered `sequence` of `session` did no more than have the
 * work moved to a code channel, so what it said is no result.
 */
export const turnOnlyMoved = (session: SQL, sequence: SQL) => {
  const w = sql.raw("w");
  const name = sql`${readField(w, "tool_call")} ->> 'name'`;
  return sql<boolean>`coalesce((
    SELECT bool_or(${name} = ${MOVE_TOOL})
      AND bool_and(${name} IN (${sqlLiterals(NO_WORK_TOOLS)}))
    FROM turns mt JOIN events w ON w.session_id = mt.session_id
      AND w.turn_id = mt.id AND w.type = 'tool_use' AND ${isToolCall(w)}
    WHERE mt.session_id = ${session} AND mt.sequence = ${sequence}), false)`;
};

// After-turn result `e` has something to say: as finalReplyText reads its
// events, text after the last tool call since the turn's previous such
// result.
const afterTurnSays = (result: AfterTurnResultAlias) => {
  const e = sql.raw(result);
  const w = sql.raw("w");
  const z = sql.raw("z");
  const text = readField(w, "text");
  return sql`EXISTS (
    SELECT 1 FROM events w
    WHERE w.session_id = ${e}.session_id
      AND w.id < ${e}.id
      AND w.turn_id = ${e}.turn_id
      AND w.attempt_id = ${e}.attempt_id
      AND (w.neutral ->> 'after_turn') IS NOT NULL
      AND w.type IN ('assistant', 'tool_use')
      AND w.payload ->> 'parent_tool_use_id' IS NULL
      AND jsonb_typeof(w.payload) = 'object'
      AND jsonb_typeof(${text}) = 'string'
      AND btrim(${text} #>> '{}', ${JS_WHITESPACE}) <> ''
      AND NOT ${isToolCall(w)}
      -- Within the last AFTER_TURN_EVENTS_READ events, all a reply reads.
      AND (
        SELECT count(*) FROM (
          SELECT 1 FROM events c
          WHERE c.session_id = ${e}.session_id
            AND c.id > w.id
            AND c.id < ${e}.id
            AND c.turn_id = ${e}.turn_id
            AND c.attempt_id = ${e}.attempt_id
            AND (c.neutral ->> 'after_turn') IS NOT NULL
            AND c.type IN ('assistant', 'tool_use')
            AND c.payload ->> 'parent_tool_use_id' IS NULL
          LIMIT ${AFTER_TURN_EVENTS_READ}
        ) later
      ) < ${AFTER_TURN_EVENTS_READ}
      AND NOT EXISTS (
        SELECT 1 FROM events z
        WHERE z.session_id = ${e}.session_id
          AND z.id > w.id
          AND z.id < ${e}.id
          AND z.turn_id = ${e}.turn_id
          AND z.attempt_id = ${e}.attempt_id
          AND (z.neutral ->> 'after_turn') IS NOT NULL
          AND (z.type = 'result'
            OR (z.type IN ('assistant', 'tool_use')
              AND z.payload ->> 'parent_tool_use_id' IS NULL
              AND ${isToolCall(z)}))))`;
};

/**
 * A FROM clause of the after-turn results of a session, each `e` with `et`
 * its turn: the events the engine ended a run after a turn with.
 */
export const afterTurnResults = (result: AfterTurnResultAlias, turn: "et") => {
  const e = sql.raw(result);
  const et = sql.raw(turn);
  return sql`FROM events ${e}
          JOIN turns ${et} ON ${et}.id = ${e}.turn_id AND ${et}.attempt_id = ${e}.attempt_id`;
};

/** Of result `e`, its turn's previous after-turn result. */
export const previousAfterTurnResult = (result: AfterTurnResultAlias) => {
  const e = sql.raw(result);
  return sql`(
              SELECT max(p.id) FROM events p
              WHERE p.session_id = ${e}.session_id
                AND p.type = 'result'
                AND (p.neutral ->> 'after_turn') IS NOT NULL
                AND p.turn_id = ${e}.turn_id
                AND p.attempt_id = ${e}.attempt_id
                AND p.id < ${e}.id
            )`;
};

/** Whether `e` is an after-turn result of `session` past result `after`. */
export const afterTurnResultOf = (
  result: AfterTurnResultAlias,
  session: Expression,
  after: string,
) => {
  const e = sql.raw(result);
  return sql`${e}.session_id = ${session}
            AND ${e}.type = 'result'
            AND (${e}.neutral ->> 'after_turn') IS NOT NULL
            AND ${e}.source_sequence IS NOT NULL
            AND ${e}.id > ${after}::bigint`;
};

/** Whether after-turn result `e` has something to say (afterTurnSays). */
export const afterTurnResultSays = (result: AfterTurnResultAlias) =>
  afterTurnSays(result);

/**
 * What the engine said after a turn, since its previous such result and
 * before `result`: its assistant text and tool calls, newest first, the
 * last AFTER_TURN_EVENTS_READ of them.
 */
export const afterTurnEvents = readEach(
  (
    db,
    calls: [
      of: {
        sessionId: string;
        resultId: number | string;
        previousId: number | string | null;
        turnRowId: number;
        attemptId: string;
      },
    ][],
  ) =>
    rowsOfEach<{
      type: string;
      payload: unknown;
      neutral: Record<string, unknown> | null;
    }>(
      db,
      {
        session_id: ["uuid", calls.map(([of]) => of.sessionId)],
        result_id: ["bigint", calls.map(([of]) => of.resultId)],
        previous_id: ["bigint", calls.map(([of]) => of.previousId ?? 0)],
        turn_row_id: ["bigint", calls.map(([of]) => of.turnRowId)],
        attempt_id: ["text", calls.map(([of]) => of.attemptId)],
      },
      sql`
            SELECT e.type, e.payload, e.neutral FROM events e
            WHERE e.session_id = asked.session_id
              AND e.id < asked.result_id
              AND e.id > asked.previous_id
              AND e.turn_id = asked.turn_row_id
              AND e.attempt_id = asked.attempt_id
              AND (e.neutral ->> 'after_turn') IS NOT NULL
              AND e.type IN ('assistant', 'tool_use')
              -- Subagent output is the subagent's, not the engine's answer.
              AND e.payload ->> 'parent_tool_use_id' IS NULL
            ORDER BY e.id DESC
            LIMIT ${AFTER_TURN_EVENTS_READ}`,
    ),
);
