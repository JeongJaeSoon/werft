// Whether a notice in the outbox still holds: the rule of its name
// (`STANDING_RULES`), asked of what is stored now. The one reading of it for a
// row still to go and for one that is up.
import {
  SLACK_STANDING_NAMES,
  type SlackStandingName,
  slackNoticeShown,
  slackNoticeUntil,
  type TurnStatus,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import {
  routineRunOutcome,
  type StandingEnd,
  type StandingFact,
  type StandingMark,
  type SurfaceCardSettleStore,
  type SurfaceCardStanding,
  standingRule,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  agentAdminDmReaderHolds,
  approvalDmRecipientHolds,
  memberSignsIn,
} from "../access-control/index.ts";
import {
  followUpWorkPaused,
  followUpWorkStopped,
  proposalStateOfTurn,
} from "../conversations/index.ts";
import { askLapsed, connectionWaitNow } from "../extensions/index.ts";
import { UNTOLD } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import {
  addressSettled,
  answerableRequest,
  answerableTurnAt,
  type Expression,
  expression,
  firstAnswerableTurn,
  goneOnFrom,
  laterTurnAt,
  laterTurnBegan,
  requestHeldByPause,
  routineTurnStatuses,
  sessionCleanedUp,
  sessionOver,
  sessionPutAway,
  sessionSavedAfter,
  sessionSourceDeletedBy,
  sessionTakesWork,
  sessionWrapsUp,
  stillToStart,
  turnAnswered,
  turnOfEnding,
} from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  approvalRowHolds,
  approvalToldSince,
} from "./approval-wait-notices.ts";
import { connectionWaitGoesOn } from "./connection-wait-rule.ts";
import { lineMuted } from "./muted-lines.ts";
import { noWaitEnded } from "./slack-prompt-card.ts";
import { saidMark } from "./slack-shared.ts";

/** The names an outbox row goes by in the statements that read it. */
const ROWS = {
  o: expression(sql`o`),
  c: expression(sql`c`),
  '"slack_outbox"': expression(sql`"slack_outbox"`),
};
export type StandingAlias = keyof typeof ROWS;

/** What is said while a turn is parked on a request, past its expiry too. */
const PARKED = [
  "approvalWaitParked",
  "approvalWaitReminder",
  "approvalWaitLastDay",
] as const satisfies readonly SlackStandingName[];

/** Whether outbox row `row` says something that stands only for a while. */
export const standsForAWhile = (row: SQL) =>
  sql`${row}.body ->> 'tells' IN (${sqlLiterals(SLACK_STANDING_NAMES)})`;

// The request id of a card's key: whatever follows the link id, or the session
// id, neither of which holds a colon (slackPromptDedupeKey).
const promptRequestId = (row: SQL, prefix: `${string}:`) => {
  const from = prefix.length + 1;
  return sql`substr(${row}.dedupe_key, ${sql.raw(String(from))} + position(':' in substr(${row}.dedupe_key, ${sql.raw(String(from))})))`;
};

/** What the key of a request's card starts with. */
const CARD_PREFIXES = ["prompt:", "owner_prompt:", "dm:owner_prompt:"] as const;

// A capturing group would make `substring` give the group back.
const UUID_AT_END = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$";
/** The uuid the row's key ends in; null for a key that ends in none. */
export const idAtEnd = (row: SQL) =>
  sql`substring(${row}.dedupe_key FROM ${UUID_AT_END}::text)::uuid`;
/** Whether the row is of a question about a person's own account. */
const ofAsk = (row: SQL) =>
  sql`${row}.dedupe_key ~ '^((dm|everyone):)?mcp_ask(_connected)?:'`;
/** Part `n` of the row's key as a uuid; null where it is none. */
const idAt = (row: SQL, n: number) =>
  sql`substring(split_part(${row}.dedupe_key, ':', ${sql.raw(String(n))}) FROM ${`^${UUID_AT_END}`}::text)::uuid`;
/** The third part of the row's key as a number; null where it is none. */
const numberOf = (row: Expression) =>
  expression(
    sql`substring(split_part(${row}.dedupe_key, ':', 3) FROM '^[0-9]{1,9}$')::int`,
  );
/** The same of outbox row `alias`. */
export const turnNumberOf = (alias: StandingAlias) => numberOf(ROWS[alias]);
/** The turn a line says has yet to start: a line about its save names it later. */
const turnToStart = (row: Expression) =>
  expression(sql`CASE WHEN ${row}.dedupe_key LIKE 'checkpoint-turn-%'
    THEN substring(split_part(${row}.dedupe_key, ':', 4) FROM '^[0-9]{1,9}$')::int
    ELSE ${numberOf(row)} END`);

/** The ending a line about its session's last save is keyed by. */
const endingOf = (row: Expression) =>
  expression(
    sql`substring(split_part(${row}.dedupe_key, ':', 2) FROM ${`^${UUID_AT_END}`}::text)::uuid`,
  );

// A row that names no turn in a column names it in its key, or none.
const turnOf = (row: Expression) =>
  expression(sql`coalesce(${row}.sources_turn, CASE
    WHEN ${row}.dedupe_key LIKE 'failure:%' THEN ${numberOf(row)}
    WHEN ${row}.dedupe_key LIKE 'checkpoint-waits:%'
      THEN ${turnOfEnding(endingOf(row))} END)`);

/** The routine a routine's row is about: its own, or its run's. */
const routineOf = (row: SQL) => sql`coalesce(
  (${row}.body ->> 'resume_routine_id')::uuid,
  (SELECT rr.routine_id FROM routine_runs rr WHERE rr.id = ${idAt(row, 2)}))`;

/** The row's session: a line about work a run left undone names its run alone. */
const sessionOf = (row: Expression) =>
  expression(sql`coalesce(${row}.session_id, (
    SELECT cr.session_id FROM routine_runs cr
    WHERE cr.id = (${row}.body ->> 'continue_run_id')::uuid))`);

/** Whether the work, or with no session the thread's talk, went on after it. */
const laterTurn = (
  row: Expression,
) => sql`CASE WHEN ${sessionOf(row)} IS NOT NULL THEN
    ${laterTurnBegan(
      sessionOf(row),
      turnOf(row),
      expression(sql`${row}.created_at`),
    )}
    ELSE EXISTS (
      SELECT 1 FROM session_links tl
      WHERE tl.installation_id = ${row}.installation_id
        AND tl.channel_id = ${row}.channel_id AND tl.thread_id = ${row}.thread_ts
        AND ${laterTurnBegan(
          expression(sql`tl.session_id`),
          expression(sql`NULL::int`),
          expression(sql`${row}.created_at`),
        )}
    ) OR EXISTS (
      SELECT 1 FROM conversation_topics tp
      JOIN conversation_turns tt ON tt.topic_id = tp.id
      WHERE tp.agent_id = ${row}.agent_id
        AND tp.slack_channel_id = ${row}.channel_id
        AND (tp.slack_thread_ts = ${row}.thread_ts
          OR (tp.floor AND ${row}.thread_ts = ''))
        AND tt.created_at > ${row}.created_at) END`;

// Whether what row `row` says was said: it is up, or, for a direct message's
// copy still to go, the line it copies went.
const saidBefore = (row: Expression) =>
  row === ROWS.o
    ? sql`true`
    : sql`EXISTS (
    SELECT 1 FROM slack_outbox said
    WHERE said.dedupe_key = substr(${row}.dedupe_key, 4)
      AND said.status IN ('sent', 'uncertain'))`;

/** Each fact, of outbox row `row`. One a row cannot say of holds for none. */
const factsOf = (db: Database, row: Expression): Record<StandingFact, SQL> => {
  const requestSettled = sql`(${row}.session_id IS NOT NULL AND (${firstAnswerableTurn(
    db,
    expression(sql`${row}.session_id`),
  )}) IS NULL)`;
  return {
    session_over: sessionOver(sessionOf(row)),
    session_hidden: sessionPutAway(sessionOf(row)),
    // A line that a person is needed names the turn's row in its key.
    turn_answered: sql`(${requestSettled} AND ${turnAnswered(
      expression(
        sql`substring(split_part(${row}.dedupe_key, ':', 4) FROM '^[0-9]{1,18}$')::bigint`,
      ),
    )})`,
    wrapped_up: sql`NOT ${sessionWrapsUp(expression(sql`${row}.session_id`))}`,
    later_turn: laterTurn(row),
    later_turn_open: laterTurnAt(
      expression(sql`${row}.session_id`),
      turnOf(row),
      UNFINISHED_TURN_STATUSES,
    ),
    later_turn_done: laterTurnAt(
      expression(sql`${row}.session_id`),
      turnOf(row),
      ["completed"],
    ),
    gone_on: goneOnFrom(expression(sql`${row}.session_id`), turnOf(row)),
    session_goes_on: sessionTakesWork(expression(sql`${row}.session_id`)),
    request_settled: sql`(${requestSettled} OR ${approvalToldSince(row, true)})`,
    wait_over: sql`NOT EXISTS (
    SELECT 1 FROM agent_waits hw
    WHERE hw.id = ${idAt(row, 2)} AND hw.state <> 'ended')`,
    wait_goes_on: sql`EXISTS (
    SELECT 1 FROM agent_waits hw
    WHERE hw.id = ${idAt(row, 2)} AND hw.state NOT IN ('held', 'ended'))`,
    // Until its last try is dealt with, answer and all: one between tries still
    // waits, though none of them is queued.
    mention_over: sql`NOT EXISTS (
    SELECT 1 FROM conversation_turn_queue mq
    JOIN conversation_turns mt ON mt.id = mq.turn_id
    WHERE mq.input_id = ${idAtEnd(row)}
      AND (mq.state IN ('queued', 'leased')
        OR mt.slack_status_reset_at IS NULL))`,
    thread_muted: lineMuted(row),
    start_over: sql`NOT ${stillToStart(
      expression(sql`${row}.session_id`),
      turnToStart(row),
    )}`,
    saved: sessionSavedAfter(
      expression(sql`${row}.session_id`),
      expression(sql`${row}.created_at`),
    ),
    run_over: sql`NOT EXISTS (
    SELECT 1 FROM routine_runs rr
    WHERE rr.id = ${idAt(row, 2)} AND rr.state = 'open')`,
    run_continued: sql`EXISTS (
    SELECT 1 FROM routine_runs rr
    WHERE rr.id = ${idAt(row, 2)} AND rr.continued_at IS NOT NULL)`,
    routine_on: sql`EXISTS (
    SELECT 1 FROM routines r WHERE r.id = ${routineOf(row)} AND r.state = 'on')`,
    routine_over: sql`EXISTS (
    SELECT 1 FROM routines r
    WHERE r.id = ${routineOf(row)} AND r.state IN ('ended', 'deleted'))`,
    look_back_over: sql`NOT EXISTS (
    SELECT 1 FROM conversation_follow_ups lb
    WHERE lb.id = (${row}.body ->> 'stop_follow_up_id')::uuid
      AND lb.ended_at IS NULL)`,
    look_back_paused: sql`EXISTS (
    SELECT 1 FROM conversation_follow_ups f
    WHERE f.id = (${row}.body ->> 'stop_follow_up_id')::uuid
      AND ${followUpWorkPaused()})`,
    look_back_held: sql`EXISTS (
    SELECT 1 FROM conversation_follow_ups f
    WHERE f.id = (${row}.body ->> 'stop_follow_up_id')::uuid
      AND ${followUpWorkStopped(db)})`,
    listen_changed: sql`NOT EXISTS (
    SELECT 1 FROM surface_bindings lb
    WHERE lb.id = (${row}.body ->> 'binding_id')::uuid
      AND lb.listen = 'mention')`,
    // The card to connect an account is done with once the account is there,
    // which asks its question anew.
    ask_taken: sql`CASE WHEN ${ofAsk(row)} THEN EXISTS (
      SELECT 1 FROM mcp_account_asks a
      WHERE a.id = ${idAtEnd(row)} AND ((a.state = 'chosen' AND a.chosen <> 'decline')
        OR (${row}.body ->> 'tells' = 'account.connect' AND a.state = 'open'
          AND a.offered <> ARRAY['decline']::text[])))
    ELSE ${connectionWaitNow(idAtEnd(row))} = 'went_on' END`,
    // A refusal's line goes by the wait its key ends in, whose own message is
    // a later turn too: up while its work would go on. That the work was
    // refused is said once all the same, with no promise (`asTheyGoOut`). One
    // that no work waits by stands as long.
    ask_lapsed: sql`CASE WHEN ${ofAsk(row)} THEN EXISTS (
      SELECT 1 FROM mcp_account_asks a
      WHERE a.id = ${idAtEnd(row)} AND ${askLapsed})
    WHEN ${idAtEnd(row)} IS NOT NULL THEN
      CASE ${connectionWaitNow(idAtEnd(row))} WHEN 'going_on' THEN false
      WHEN 'waiting' THEN NOT ${connectionWaitGoesOn(db, idAtEnd(row))}
        AND (${saidBefore(row)} OR ${sessionCleanedUp(sql`${row}.session_id`)})
      ELSE true END
    ELSE (${sessionOver(expression(sql`${row}.session_id`))}
        OR ${sessionCleanedUp(sql`${row}.session_id`)}
        OR ${laterTurn(row)}
        OR ${row}.created_at <= now() - interval '1 day') END`,
    // An account's question by its own id, gone from an owner's hide on; an
    // emoji's by the pick, kept as the chosen agent's event
    // (`pick:<agent>:<post>:<ask>:<ts>`); one that a turn left as it ended by
    // the next turn.
    ask_over: sql`CASE
    WHEN ${ofAsk(row)} THEN NOT EXISTS (
      SELECT 1 FROM mcp_account_asks a
      WHERE a.id = ${idAtEnd(row)} AND a.state IN ('needed', 'open')
        AND NOT ${askLapsed})
      OR ${sessionCleanedUp(sql`${row}.session_id`)}
    WHEN ${row}.dedupe_key LIKE 'dm:emoji_pick:%' THEN EXISTS (
      SELECT 1 FROM slack_apps pa
      JOIN slack_inbound_events pk ON pk.app_id = pa.app_id
        AND pk.event_id = 'pick:' || pa.agent_id || ':'
          || split_part(${row}.dedupe_key, ':', 6) || ':'
          || split_part(${row}.dedupe_key, ':', 7) || ':'
          || split_part(${row}.dedupe_key, ':', 8)
      WHERE pa.workspace_id = ${row}.workspace_id)
    -- Work that waits for an account stands by the two above alone: a later
    -- turn may be the same work, carried on.
    WHEN ${connectionWaitNow(idAtEnd(row))} IS NOT NULL THEN false
    ELSE ${sessionOver(expression(sql`${row}.session_id`))}
      OR ${laterTurn(row)} END`,
    guest_pause_over: sql`NOT EXISTS (
    SELECT 1 FROM surface_bindings gb
    WHERE gb.id = CASE WHEN ${row}.kind = 'agent_admin_dm'
        THEN ${idAt(row, 4)} ELSE ${idAt(row, 3)} END
      AND gb.agent_account_guest_paused_at <= ${row}.created_at)`,
    channel_unshared: sql`NOT EXISTS (
    SELECT 1 FROM surface_bindings gb
    WHERE gb.id = ${idAt(row, 4)} AND gb.external_shared)`,
    docker_settled: sql`NOT EXISTS (
    SELECT 1 FROM agents da
    JOIN repository_docker_notices dn ON dn.agent_id = da.id
    WHERE da.id = ${row}.agent_id AND da.status <> 'archived'
      AND da.docker_policy = 'repository' AND dn.cleared_at IS NULL
      AND ${row}.dedupe_key LIKE '%:' || dn.repository_id)`,
    cleanup_over: sql`NOT EXISTS (
    SELECT 1 FROM session_cleanups sc
    WHERE sc.session_id = ${row}.session_id
      AND sc.notice_id = ${idAt(row, 2)} AND sc.state = 'deleted')`,
    // The line's own reader keeps it as its work stands (handoff-lines.ts).
    handed_work_over: sql`false`,
    // Its key ends in the turn: a session's by its number, a thread's by its id.
    returns_told: sql`NOT EXISTS (
    SELECT 1 FROM agent_handoffs u
    WHERE (u.giver_turn_id = ${idAtEnd(row)}
      OR (u.giver_session_id = ${row}.session_id
        AND u.giver_turn_sequence = ${numberOf(row)}))
      AND ${UNTOLD})`,
    address_settled: addressSettled({
      agent: expression(sql`${row}.agent_id`),
      host: expression(sql`(${row}.body #>> '{address_ask,host}')`),
      port: expression(sql`(${row}.body #>> '{address_ask,port}')::int`),
      at: expression(sql`${row}.created_at`),
    }),
    reader_out: sql`NOT EXISTS (
    SELECT 1 FROM slack_installations ri
    JOIN linked_accounts la ON la.workspace_id = ${row}.workspace_id
      AND la.provider = 'slack' AND la.external_tenant = ri.team_id
      AND la.external_user_id = ${row}.slack_user_id AND la.status = 'active'
    WHERE ri.id = ${row}.installation_id
      AND ${memberSignsIn(sql`la.workspace_id`, sql`la.user_id`)})`,
  };
};

// The names under each rule, so a rule is written out once in a statement.
const BY_RULE = [...new Set(SLACK_STANDING_NAMES.map(slackNoticeUntil))].map(
  (rule) =>
    SLACK_STANDING_NAMES.filter((name) => slackNoticeUntil(name) === rule),
);

/**
 * How the thing outbox row `row` tells of stands (`StandingMark`): `up` for a
 * row that says nothing that ends.
 */
const standingOfRow = (db: Database, row: Expression) => {
  const up: StandingMark = "up";
  const held: StandingMark = "now:held";
  const facts = factsOf(db, row);
  return sql`CASE ${sql.join(
    CARD_PREFIXES.map(
      (prefix) =>
        sql`WHEN ${row}.dedupe_key LIKE ${sql.raw(`'${prefix.replace("_", "\\_")}%'`)}
        AND EXISTS (${requestHeldByPause(db, promptRequestId(row, prefix), sql`${row}.session_id`)})
        THEN ${sqlLiterals([held])}`,
    ),
    sql` `,
  )} ${sql.join(
    BY_RULE.map((names) => {
      const [first] = names as [SlackStandingName, ...SlackStandingName[]];
      return sql`WHEN ${row}.body ->> 'tells' IN (${sqlLiterals(names)}) THEN
        CASE ${sql.join(
          standingRule(first).map(
            ([fact, end, forNow]) =>
              sql`WHEN ${facts[fact]} THEN ${sqlLiterals([
                (forNow === undefined
                  ? end
                  : `now:${end}`) satisfies StandingMark,
              ])}`,
          ),
          sql` `,
        )} ELSE ${sqlLiterals([up])} END`;
    }),
    sql` `,
  )} ELSE ${sqlLiterals([up])} END`;
};

/**
 * Whether outbox row `alias` still holds. A card's own request, or, for a
 * turn's notice from before the cards, any of its turn's, waits on a person:
 * the same rule the card's buttons stay up under. The card of a push an
 * earlier version asked about waits on no one. A task or routine proposal's
 * [Start] stays up until it expired; a started one's post is marked by the
 * start itself, once it opened its work. Anything else holds by its rule,
 * written out once: PostgreSQL plans all of it for every statement that asks.
 * One held for now is still to be said; a post of it is drawn so.
 */
export const rowStands = (db: Database, alias: StandingAlias) => {
  const row = ROWS[alias];
  const sent = alias === "o";
  return sql`(
  CASE WHEN ${row}.kind = 'input_notice' AND ${row}.dedupe_key LIKE 'prompt:%' THEN EXISTS (
    ${answerableRequest(db, promptRequestId(row, "prompt:"), sql`${row}.session_id`)}
  ) WHEN ${row}.dedupe_key LIKE 'push:%' THEN false
  WHEN ${row}.kind = 'input_notice' THEN EXISTS (
    ${answerableTurnAt(db, alias)}
  ) WHEN ${row}.kind = 'notice' AND ${row}.dedupe_key LIKE 'owner\\_prompt:%' THEN EXISTS (
    ${answerableRequest(db, promptRequestId(row, "owner_prompt:"), sql`${row}.session_id`)}
  ) WHEN ${row}.kind = 'notice' AND ${row}.dedupe_key LIKE 'dm:owner\\_prompt:%' THEN EXISTS (
    ${answerableRequest(db, promptRequestId(row, "dm:owner_prompt:"), sql`${row}.session_id`)}
  ) WHEN ${row}.dedupe_key LIKE 'approval_wait:%'
    AND (${sql.raw(String(!sent))} OR ${row}.body ->> 'called' IS NOT NULL
      OR ${row}.body ->> 'tells' IN (${sqlLiterals(PARKED)}))
    THEN ${approvalRowHolds(db, row, sent)}
  WHEN ${row}.dedupe_key LIKE 'session_ending:%'
    AND (${approvalDmRecipientHolds(db, row)}) IS NOT TRUE THEN false
  WHEN ${row}.kind IN ('task_proposal', 'routine_proposal') THEN ${proposalStateOfTurn(
    sql`${row}.conversation_turn_id`,
  )} IS DISTINCT FROM 'expired'
  WHEN ${row}.body ->> 'wait_id' IS NOT NULL THEN ${noWaitEnded(row)}
  ELSE ${standingOfRow(db, row)} IN (${sqlLiterals(
    (sent ? ["up"] : ["up", "now:held", "now:paused"]) satisfies StandingMark[],
  )}) END
)`;
};

/** The notices whose posts go with their thing: taken down, none comes back. */
const TAKEN_DOWN = SLACK_STANDING_NAMES.filter(
  (name) => slackNoticeShown(name).later === "gone",
);

/**
 * Whether sent row `o`'s post is owed a redraw by how its thing stands. One
 * whose end may be taken back is owed another once that changes, and one that
 * would be taken down stays up until then. A direct message to an agent's
 * manager is changed only while its reader is still one.
 */
export const standsOtherwise = (db: Database) => {
  const { o } = ROWS;
  return sql`(EXISTS (
    SELECT 1 FROM (SELECT CASE WHEN ${rowStands(db, "o")} THEN NULL
      ELSE ${standingOfRow(db, o)} END AS ended OFFSET 0) now
    WHERE CASE
      WHEN o.settle_rendered LIKE 'now:%'
        THEN coalesce(now.ended, 'up') <> o.settle_rendered
      WHEN o.body ->> 'tells' IN (${sqlLiterals(TAKEN_DOWN)})
        THEN now.ended NOT LIKE 'now:%'
      ELSE now.ended IS NOT NULL END)
    AND (o.kind <> 'agent_admin_dm' OR ${agentAdminDmReaderHolds(db, o)}))`;
};

// What a run's first line says, by its run's own turns. One stopped on a
// deleted source is stored as failed with no reason (routine-store.ts), and one
// a person stopped before it began says so on its line.
const runOfRow = (row: Expression) => sql`(
  SELECT json_build_object('state', rr.state,
    'stopped', ${row}.body ? 'run_stopped'
      OR rr.state = 'failed' AND rr.reason IS NULL
        AND ${sessionSourceDeletedBy(
          expression(sql`rr.session_id`),
          expression(sql`rr.ended_at`),
        )},
    'turns', ${routineTurnStatuses(
      sql`rr.session_id`,
      sql`rr.routine_id`,
      sql`rr.turn_sequence`,
    )})
  FROM routine_runs rr
  WHERE ${row}.dedupe_key LIKE 'routine-run:%' AND rr.id = ${idAt(row, 2)}
    AND rr.state <> 'open')`;

/** Whether sent row `o` was written again since its post was last drawn. */
export const saysAnew = sql`(o.settle_rendered LIKE 'said:%'
  AND o.settle_rendered <> ${saidMark(sql.raw("o"))})`;

/** Whether sent row `o`'s post says what nothing ends: it is never redrawn. */
export const saysForGood = sql`(o.kind NOT IN ('input_notice', 'task_proposal',
    'routine_proposal', 'channel_introduction', 'look_around_proposal')
  AND o.body ->> 'wait_id' IS NULL AND o.body ->> 'called' IS NULL
  AND NOT ${standsForAWhile(sql.raw("o"))} AND NOT ${saysAnew})`;

export const standingReadsOf = (
  db: Database,
): Pick<SurfaceCardSettleStore, "turnWaits" | "standing"> => ({
  turnWaits: async (claim) =>
    (await standingNow(db, claim.id)).standing === "up",
  standing: (claim) => standingNow(db, claim.id),
});

/** How the run came out whose first line row `id` is; null while it goes on. */
export const runOutcomeOfRow = async (db: Database, id: string) =>
  (await standingNow(db, id)).run ?? null;

/**
 * How outbox row `id`'s thing stands, for its post's redraw: up exactly while
 * `rowStands` says so. Of a row that is gone nothing waits.
 */
async function standingNow(
  db: Database,
  id: string,
): Promise<SurfaceCardStanding> {
  const { o } = ROWS;
  const [row] = rowsOf<{
    stands: boolean;
    reads: boolean;
    standing: StandingMark;
    resumed_at: number | null;
    run: {
      state: Parameters<typeof routineRunOutcome>[0];
      stopped: boolean;
      turns: TurnStatus[];
    } | null;
  }>(
    await db.execute(sql`
      SELECT ${rowStands(db, "o")} AS stands,
        (o.kind <> 'agent_admin_dm' OR ${agentAdminDmReaderHolds(db, o)}) AS reads,
        ${standingOfRow(db, o)} AS standing, ${runOfRow(o)} AS run,
        (SELECT extract(epoch FROM r.resumed_at)::float8 FROM routines r
          WHERE r.id = ${routineOf(o)} AND r.state = 'on') AS resumed_at
      FROM slack_outbox o WHERE o.id = ${id}::uuid`),
  );
  if (row === undefined) return { standing: "over" };
  if (row.stands || !row.reads) return { standing: "up" };
  if (row.standing.startsWith("now:")) {
    const standing = row.standing.slice("now:".length) as StandingEnd;
    return { standing, forNow: true };
  }
  const standing =
    row.standing === "up" ? "over" : (row.standing as StandingEnd);
  if (row.run === null) {
    return {
      standing,
      ...(row.resumed_at !== null && { resumedAt: row.resumed_at }),
    };
  }
  const { state, stopped, turns } = row.run;
  return {
    standing,
    run: stopped ? "stopped" : routineRunOutcome(state, turns.at(-1)),
  };
}
