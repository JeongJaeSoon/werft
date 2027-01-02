import {
  TERMINAL_TURN_STATUS_VALUES,
  TURN_AGENT_DELETED_REASON,
  TURN_BUDGET_EXCEEDED_REASON,
  TURN_CODE_CHANNEL_ARCHIVED_REASON,
  TURN_CONVERSATION_HIDDEN_REASON,
  TURN_EMERGENCY_STOPPED_REASON,
  TURN_PERMISSION_REVOKED_REASON,
  TURN_REQUESTER_DISABLED_REASON,
  TURN_SOURCE_DELETED_REASON,
  TURN_TOOL_CALL_LIMIT_REASON,
  TURN_WORKSPACE_QUOTA_EXCEEDED_REASON,
} from "@werft-ai/contracts";
import {
  OUTSIDERS_PRESENT_CODE,
  OWN_WORK_SHOWN,
  OWN_WORK_STANDS,
  type OwnWorkStand,
  POST_UNREVIEWED_CODE,
  REQUEST_CANCELLED_BY_LOST_PLACE,
  REQUEST_CANCELLED_BY_SHARING,
  THREAD_POST_REQUEST_TOOL,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { askLapsed } from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import { answerableRequest, askedPost } from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import {
  closedByOlderImage,
  mayBeInSlack,
  POSTED_AGAIN,
} from "./attached-outbox-rows.ts";

// Where work a person allowed their own account for stands in their own session:
// one reading for the thread's line, the person's own and the web.

/** The receipt's word for a post held back over its person's place. */
export const POST_HELD_BACK = {
  not_in_channel: "post_not_in_channel",
  channel_unconfirmed: "post_member_unconfirmed",
} as const;

/** What a refused post's receipt says, as where the work came to. */
const REFUSED: Readonly<Record<string, OwnWorkStand>> = {
  thread_place_external: "outsiders",
  thread_place_unconfirmed: "post_failed",
  [POST_HELD_BACK.not_in_channel]: "not_in_channel",
  [POST_HELD_BACK.channel_unconfirmed]: "not_checked",
  post_unreviewed: "unshown",
  post_masked: "unshown",
  post_unseen: "unshown",
  post_unapproved: "unshown",
};
/** And what the post's own row says, of one that was to go to the thread. */
const LOST: Readonly<Record<string, OwnWorkStand>> = {
  [OUTSIDERS_PRESENT_CODE]: "outsiders",
  [POST_UNREVIEWED_CODE]: "unshown",
  not_member: "not_in_channel",
  member_unconfirmed: "not_checked",
  attachment_closed: "place_gone",
  [TURN_EMERGENCY_STOPPED_REASON]: "stopped",
};
/** Ends a person, or the platform for one, brought about. */
const STOPPED_FOR = [
  TURN_EMERGENCY_STOPPED_REASON,
  TURN_CONVERSATION_HIDDEN_REASON,
  TURN_AGENT_DELETED_REASON,
  TURN_PERMISSION_REVOKED_REASON,
  TURN_SOURCE_DELETED_REASON,
  TURN_REQUESTER_DISABLED_REASON,
  TURN_CODE_CHANNEL_ARCHIVED_REASON,
];
const HALTED_FOR = [
  TURN_BUDGET_EXCEEDED_REASON,
  TURN_WORKSPACE_QUOTA_EXCEEDED_REASON,
  TURN_TOOL_CALL_LIMIT_REASON,
];
/** Refusals of a call for want of its person's account. */
const DISCONNECTED_FOR = [
  "oauth_needs_reauth",
  "mcp_server_unauthorized",
  "credential_unavailable",
];

const caseOf = (value: SQL, of: Readonly<Record<string, string>>) =>
  sql`CASE ${value} ${sql.join(
    Object.entries(of).map(
      ([when, then]) => sql`WHEN ${when}::text THEN ${then}::text`,
    ),
    sql` `,
  )} END`;

/** Where the thread post `post` that Slack does not show came to. */
export const lostPostStand = (post: SQL) => sql`CASE
  WHEN ${mayBeInSlack(post)} THEN 'unconfirmed'
  ELSE coalesce(${caseOf(sql`${post}.error_code`, LOST)}, 'post_failed') END`;

const begun = (t: SQL) => sql`coalesce(${t}.asked_sequence, ${t}.sequence)`;

/**
 * Whether turn `wt` of `session` is of the work begun in turn `first`: that
 * one, each that carries it on, and those of work that took its input along.
 */
const ofWork = (session: SQL, first: SQL) => sql`(wt.session_id = ${session}
  AND ${begun(sql`wt`)} IN (
    SELECT ${first} UNION SELECT ${begun(sql`nt`)} FROM turns nt
    JOIN turns gt ON gt.session_id = nt.session_id
      AND gt.sequence = nt.prepended_turn
    WHERE nt.session_id = ${session} AND ${begun(sql`gt`)} = ${first}))`;

/** The last turn of that work; null before it began. */
export const lastTurnOfWork = (session: SQL, first: SQL) =>
  sql`(SELECT max(wt.sequence) FROM turns wt WHERE ${ofWork(session, first)})`;

/**
 * Where work with the person's own account of server `serverId` stands
 * (`OwnWorkStand`), begun in turn `first` of `session`. Null for work that
 * never began. One that failed is given a minute to be taken up again.
 * `posted`: whether its answer is up elsewhere than in the thread.
 */
export const ownWorkStand = (
  db: Database,
  {
    session,
    first,
    serverId,
    posted = sql`false`,
  }: { session: SQL; first: SQL; serverId: SQL; posted?: SQL },
) => sql`(
  WITH w AS MATERIALIZED (
    SELECT wt.id, wt.sequence, wt.status, wt.ended_at, wt.terminal_reason,
      wt.sign_in_again
    FROM turns wt WHERE ${ofWork(session, first)}
  ), post AS MATERIALIZED (
    SELECT tp.* FROM slack_outbox tp
    WHERE tp.session_id = ${session} AND tp.kind = 'thread_post'
      AND tp.sources_turn IN (SELECT w.sequence FROM w)
      AND tp.error_code IS DISTINCT FROM ${POSTED_AGAIN}
  ), request AS MATERIALIZED (
    SELECT q.* FROM pending_requests q
    WHERE q.turn_id IN (SELECT w.id FROM w)
  ), call AS MATERIALIZED (
    SELECT r.status, r.created_at, r.result ->> 'reason' AS reason,
      r.result ->> 'workspace_server_id' AS server_id
    FROM receipts r
    WHERE r.target_ref ->> 'session_id' = ${session}::text
      AND r.operation = 'call_mcp'
      AND r.target_ref ->> 'turn_id' IN (SELECT w.sequence::text FROM w)
  )
  SELECT CASE
    WHEN ${posted}
      OR EXISTS (SELECT 1 FROM post WHERE post.status = 'sent') THEN 'posted'
    WHEN EXISTS (SELECT 1 FROM post WHERE ${mayBeInSlack(sql.raw("post"))})
      THEN 'unconfirmed'
    WHEN EXISTS (SELECT 1 FROM post WHERE post.status IN ('pending', 'sending')
      OR ${closedByOlderImage(sql.raw("post"))}) THEN 'working'
    -- Held where it is until a person has it go on.
    WHEN held.admission_state = 'paused' AND w.status <> 'completed'
      AND held.pause_reason IS DISTINCT FROM 'awaiting_input'
      THEN CASE held.pause_reason WHEN 'heavy_token_use' THEN 'halted'
        ELSE 'stopped' END
    WHEN EXISTS (SELECT 1 FROM request
      WHERE EXISTS (${answerableRequest(
        db,
        sql`request.request_id`,
        sql`request.session_id`,
      )})) THEN 'asked'
    WHEN EXISTS (SELECT 1 FROM w going
      WHERE going.status NOT IN (${sqlLiterals(TERMINAL_TURN_STATUS_VALUES)})
        OR (going.status = 'interrupted' AND EXISTS (SELECT 1 FROM request
          WHERE request.turn_id = going.id AND request.parked_at IS NOT NULL
            AND request.settled_at IS NULL)))
      THEN 'working'
    WHEN w.status IN ('failed', 'outcome_unknown')
      AND coalesce(w.terminal_reason, '') NOT IN (${sqlLiterals([...STOPPED_FOR, ...HALTED_FOR])})
      AND w.ended_at > clock_timestamp() - interval '1 minute' THEN 'working'
    WHEN EXISTS (SELECT 1 FROM post) THEN (
      SELECT ${lostPostStand(sql`post`)} FROM post ORDER BY post.seq DESC LIMIT 1)
    WHEN EXISTS (SELECT 1 FROM request
      WHERE request.payload ->> 'tool' = ${THREAD_POST_REQUEST_TOOL}
        AND request.answer ->> 'decision' = 'deny') THEN 'kept_private'
    WHEN EXISTS (SELECT 1 FROM request
      WHERE request.settled_reason = ${REQUEST_CANCELLED_BY_SHARING})
      THEN 'outsiders'
    WHEN EXISTS (SELECT 1 FROM request
      WHERE request.settled_reason = ${REQUEST_CANCELLED_BY_LOST_PLACE})
      THEN 'place_gone'
    WHEN w.status = 'completed' AND EXISTS (SELECT 1 FROM call
      WHERE call.reason IN (${sqlLiterals(Object.keys(REFUSED))})) THEN (
      SELECT ${caseOf(sql`call.reason`, REFUSED)} FROM call
      WHERE call.reason IN (${sqlLiterals(Object.keys(REFUSED))})
      ORDER BY call.created_at DESC LIMIT 1)
    WHEN w.status IN ('interrupted', 'cancelled')
      OR w.terminal_reason IN (${sqlLiterals(STOPPED_FOR)}) THEN 'stopped'
    WHEN w.terminal_reason IN (${sqlLiterals(HALTED_FOR)}) THEN 'halted'
    -- As its turns were told then: an account connected since changes nothing.
    WHEN EXISTS (SELECT 1 FROM w told,
          jsonb_array_elements(told.sign_in_again) AS of(server)
        WHERE of.server ->> 'id' = ${serverId}::text
          AND NOT of.server ? 'todo')
      OR (SELECT call.reason IN (${sqlLiterals(DISCONNECTED_FOR)}) FROM call
        WHERE call.server_id = ${serverId}::text
        ORDER BY call.created_at DESC LIMIT 1) THEN 'disconnected'
    WHEN w.status <> 'completed' THEN 'failed'
    ELSE 'silent' END
  FROM w JOIN sessions held ON held.id = ${session}
  ORDER BY w.sequence DESC LIMIT 1)`;

/** Where all there is of question `a` stands, from when it is needed on. */
export const askStand = (work: SQL, askedAgain: SQL) => sql`CASE
  WHEN a.state = 'needed' THEN 'asked'
  WHEN a.state = 'dropped' OR a.chosen = 'decline' THEN 'not_started'
  WHEN a.state = 'open' THEN CASE
    -- The later question tells of it.
    WHEN ${askedAgain} THEN 'posted'
    WHEN ${askLapsed} THEN 'not_started'
    ELSE 'asked' END
  WHEN a.carried_out_at IS NULL THEN 'working'
  ELSE coalesce(${work}, 'not_started') END`;

/** What all are told (`OWN_WORK_SHOWN`) of the first said of several stands. */
export const shownOf = (stand: SQL) =>
  caseOf(
    sql`(array_agg(${stand} ORDER BY array_position(
      ARRAY[${sqlLiterals(OWN_WORK_STANDS)}]::text[], ${stand})))[1]`,
    OWN_WORK_SHOWN,
  );

/**
 * The turn question `a` began in `own`, the person's own session: one given
 * the post it came up over, or for the web's, what was sent as it was done.
 */
export const begunInThread = (own: SQL) => sql`(
  SELECT max(given.sequence) FROM turns askt
  JOIN turns given ON given.session_id = ${own}
    AND given.slack_message ->> 'ts' = ${askedPost(sql`askt`)} ->> 'ts'
  WHERE askt.session_id = a.session_id AND askt.sequence = a.turn_sequence)`;
export const begunOnWeb = (own: SQL) => sql`(
  SELECT max(given.sequence) FROM turns given WHERE given.session_id = ${own}
    AND given.asked_sequence IS NULL
    AND given.created_at BETWEEN a.chosen_at AND a.carried_out_at)`;
