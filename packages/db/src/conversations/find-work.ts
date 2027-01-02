import {
  ENDED_ADMISSION_STATES,
  THREAD_POST_REQUEST_TOOL,
} from "@werft-ai/contracts";
import {
  IN_FLIGHT_STATUSES,
  isUpdateTitle,
  REQUEST_DENIED,
  type StoredWork,
  soleReaderOf,
  WORK_TEXT_CHARS,
  type WorkPlace,
  type WorkQuery,
  type WorkState,
  type WorkStore,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  conversationToldTo,
  namedPeople,
  sessionToldTo,
} from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { UNPOSTED_REASONS_SQL } from "../schema-shared.ts";
import {
  addressRequestOf,
  addressRequestsOf,
  fromSessions,
  lastTextOfTurn,
  newestEventsCursor,
  openApprovals,
  type SessionAlias,
  type StoredAddressRequest,
  sessionAlias,
  sessionCleanedUp,
  shareScopeOf,
  threadOfTalk,
  toldSession,
  turnToldOfUpdate,
  waitsForPerson,
} from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf, withoutJit } from "../statement-rows.ts";
import {
  sourcesStand,
  toldTitle,
  turnSourcesStand,
} from "./deleted-sources.ts";
import { proposalOfHidden, topicIdHidden } from "./hidden-conversations.ts";
import { POST_DELETED } from "./input-texts.ts";
import { lookAroundPlace } from "./look-around-proposals.ts";
import { conversationSessionSourceParticipation } from "./session-source-participation.ts";
import { standaloneTaskOf } from "./standalone-tasks.ts";
import { handedUnknownMemory } from "./talk-messages.ts";
import { addressesToldTo } from "./told-addresses.ts";
import { channelsOfWork } from "./work-reads.ts";

/** Read past what is shown, for a secret across its end to be masked whole. */
const READ_CHARS = WORK_TEXT_CHARS + 8_192;

type WorkRow = {
  kind: StoredWork["kind"];
  id: string;
  owner_id: string;
  title: string | null;
  agent: string | null;
  request: string | null;
  /** Null when the last answer is to the first request. */
  first_answered: {
    text: string | null;
    not_posted: boolean;
    sources: unknown;
  } | null;
  answer: string | null;
  state: WorkState;
  open: boolean;
  started_at: Date | string;
  /** As text, so a cursor keeps its microseconds. */
  at: string;
  asked_by: string | null;
  routine: boolean;
  reason: string | null;
  answer_not_posted: boolean;
  address_requests: StoredAddressRequest[] | null;
  failed_calls: { tool: string | null; times: number }[] | null;
  pull_requests: { url: string; state: string }[] | null;
  channels: string[] | null;
  stays_private: boolean;
  wordless: boolean;
  request_sources: unknown;
  answer_sources: unknown;
  /** What its last turn came from; null while those words are not told. */
  asking_sources: unknown;
  unverified: boolean;
  hits: number;
};

/** Where a list was left: after the work of this rank, time and id. */
type Cursor = { hits: number; at: string; id: string };

const encodeCursor = ({ hits, at, id }: Cursor) =>
  Buffer.from(JSON.stringify([hits, at, id])).toString("base64url");

/** Null for one no answer gave. */
function decodeCursor(text: string): Cursor | null {
  try {
    const [hits, at, id] = JSON.parse(
      Buffer.from(text, "base64url").toString(),
    ) as unknown[];
    return typeof hits === "number" &&
      Number.isInteger(hits) &&
      typeof at === "string" &&
      !Number.isNaN(Date.parse(at)) &&
      typeof id === "string" &&
      UUID.test(id)
      ? { hits, at, id }
      : null;
  } catch {
    return null;
  }
}

/**
 * Whose sessions the place may be told of: the agent's own, and where a person
 * is alone with their assistant, those of every agent, as they see them.
 */
const agentsAt = (place: WorkPlace) =>
  place.ownOnly || !alone(place)
    ? sql`(${place.agentId}::uuid)`
    : sql`(SELECT a.id FROM agents own JOIN agents a
        ON a.workspace_id = own.workspace_id
          AND (a.id = own.id OR (own.kind = 'assistant' AND a.kind = 'agent'))
        WHERE own.id = ${place.agentId}::uuid)`;

/**
 * With its spaces out: a name is written with and without them. One kind of
 * space after the other takes a quarter of what a pattern does.
 */
const squeezed = (text: SQL) =>
  [" ", "\n", "\t", "\r", "\u00a0", "\u3000"].reduce(
    (left, space) => sql`replace(${left}, ${space}, '')`,
    sql`lower(${text})`,
  );

/** How many of `words` a row's shown texts hold, whichever of them. */
function hitsOf(words: readonly string[], texts: readonly SQL[]): SQL {
  const looked = words
    .map((word) => word.normalize("NFC").toLowerCase().replace(/\s+/g, ""))
    .filter((word) => word !== "");
  if (looked.length === 0) return sql`0`;
  // Parted by a character no word holds, so none is found across two texts.
  const all = squeezed(
    sql`concat_ws(chr(1), ${sql.join(
      texts.map((text) => sql`left(${text}, ${WORK_TEXT_CHARS}::int)`),
      sql`, `,
    )})`,
  );
  return sql`(SELECT count(*)::int FROM (SELECT ${all} AS text OFFSET 0) shown,
    unnest(${sql.param([...new Set(looked)])}::text[]) AS word
    WHERE strpos(shown.text, word) > 0)`;
}

/** The text's start, while the messages it came from `stand`. */
const shownText = (text: SQL, stand: SQL) =>
  sql`CASE WHEN ${stand} THEN left(${text}, ${READ_CHARS}::int) END`;

/** A person alone reads all they see of a work; others less of some. */
const alone = ({ audiences }: WorkPlace) =>
  audiences.every((audience) => soleReaderOf(audience) !== null);

/**
 * Asked of one row after the other. Left to the planner, the rules are turned
 * into joins it takes to leave almost nothing, and it then reads and sorts all
 * the agent's work for the newest twenty.
 */
const eachRow = (rule: SQL) => sql`CASE WHEN ${rule} THEN true ELSE false END`;

/** Whether a message there can be handed on to the session `s`. */
const handedOnFrom = (
  s: SessionAlias,
  { workspaceId, agentId, handsOnFrom: from }: WorkPlace,
) => {
  if (from === null) return sql`false`;
  const own = sql`(${s}.parent_conversation_id IS NOT DISTINCT FROM ${from.conversationId}::uuid
    OR ${threadOfTalk(s, sql`${from.conversationId}::uuid`)})`;
  return from.personUserId === null
    ? own
    : sql`(${own} OR ${standaloneTaskOf(s, {
        workspaceId,
        agentId,
        personUserId: from.personUserId,
      })})`;
};

/**
 * The call a person denied, which stopped `turn` there. Of a personal session
 * it may be the post of its answer: its person was shown that, and kept it.
 */
const deniedIn = (turn: SQL) => sql`(SELECT dr.payload ->> 'tool' AS tool,
    dr.payload #>> '{input,text}' AS text
  FROM pending_requests dr
  WHERE dr.session_id = ${turn}.session_id AND dr.turn_id = ${turn}.id
    AND ${turn}.status = 'interrupted'
    AND dr.settled_reason = ${REQUEST_DENIED} LIMIT 1)`;

/** Whether the post of the session's answer in `turn` was deleted. */
const answerGone = (s: SessionAlias, turn: SQL) => sql`EXISTS (
  SELECT 1 FROM slack_outbox o
  WHERE o.session_id = ${s}.id AND o.kind = 'reply'
    AND o.sources_turn = ${turn}.sequence AND ${POST_DELETED})`;

/**
 * The tools whose calls failed in the session, the last to fail first; null
 * for none. Of a turn whose sources no longer stand or whose answer was
 * deleted, nothing; of a call whose event was archived, whose turn is then not
 * known, that it failed alone. Each turn is judged once, however many it made.
 */
const failedCallsOf = (s: SessionAlias, stands: (turn: SQL) => SQL) =>
  sql`(WITH calls AS MATERIALIZED (SELECT ct.id AS turn_id, c.name,
        count(*) AS times, max(c.use_event_id) AS last
      FROM tool_calls c
      LEFT JOIN events e ON e.id = c.use_event_id
      LEFT JOIN turns ct ON ct.id = e.turn_id
      WHERE c.session_id = ${s}.id AND c.outcome = 'failed'
      GROUP BY ct.id, c.name),
    told AS MATERIALIZED (SELECT ct.id FROM turns ct
      WHERE ct.id IN (SELECT turn_id FROM calls)
        AND NOT ${answerGone(s, sql`ct`)} AND ${stands(sql`ct`)})
    SELECT jsonb_agg(jsonb_build_object('tool', failed.tool,
        'times', failed.times) ORDER BY failed.last DESC)
    FROM (SELECT CASE WHEN turn_id IS NOT NULL THEN name END AS tool,
        sum(times)::int AS times, max(last) AS last
      FROM calls
      WHERE turn_id IS NULL OR turn_id IN (SELECT id FROM told)
      GROUP BY 1) failed)`;

const unfinished = (s: SessionAlias) =>
  sql`${s}.status IN (${sqlLiterals([...IN_FLIGHT_STATUSES, "queued"])})`;
const atWork = (s: SessionAlias) => sql`(${unfinished(s)}
  AND ${s}.admission_state NOT IN ('recovery_required', 'paused'))`;

/** Whether the session `sessions` runs, waits to, or waits for a person. */
export const taskGoesOn = (db: Database) =>
  sql`(${waitsForPerson(db)} OR ${atWork(sessionAlias("sessions"))})`;

/** The task sessions of the agent the place may be told of, as `WorkRow`s. */
function tasksOf(db: Database, place: WorkPlace, words: readonly string[]) {
  const s = sessionAlias("sessions");
  const wordless = alone(place) ? sql`false` : sql`(${toldSession(s)})`;
  const stands = (turn: SQL) => turnSourcesStand(turn, sql`${s}.workspace_id`);
  /** Its words are left out, and its list of sources was cut. */
  const cutOff = (turn: SQL) =>
    sql`(coalesce(${turn}.sources ? 'overflow', false) AND NOT ${stands(turn)})`;
  const title = sql`CASE WHEN NOT ${wordless}
    THEN ${toldTitle("sessions", stands(sql`first`), db, place.viewers)} END`;
  // The person's own words, where the task was opened from them.
  const request = sql`CASE WHEN NOT ${wordless} THEN ${shownText(
    sql`coalesce(${s}.task_request ->> 'text', first.message)`,
    stands(sql`first`),
  )} END`;
  const notPosted = sql`coalesce(denied.tool = ${THREAD_POST_REQUEST_TOOL}, false)`;
  const answerOf = (turn: SQL) => sql`CASE WHEN NOT ${answerGone(s, turn)}
    THEN ${shownText(lastTextOfTurn(turn), stands(turn))} END`;
  const answer = sql`CASE WHEN ${wordless} THEN NULL
    WHEN ${notPosted}
      THEN ${shownText(sql`denied.text`, stands(sql`ended`))}
    ELSE ${answerOf(sql`done`)} END`;
  // The last answer may be to something asked later. The first request is
  // answered by the last turn at work on it, which may not be the first.
  const firstAnswered = sql`(SELECT jsonb_build_object(
      'text', CASE WHEN begun.kept IS NULL THEN ${answerOf(sql`begun`)}
        ELSE ${shownText(sql`begun.kept`, stands(sql`begun`))} END,
      'not_posted', begun.kept IS NOT NULL, 'sources', begun.sources)
    FROM (SELECT bt.id, bt.session_id, bt.attempt_id, bt.sequence, bt.sources,
        bt.ended_at, kept.text AS kept
      FROM turns bt
      LEFT JOIN LATERAL ${deniedIn(sql`bt`)} kept
        ON kept.tool = ${THREAD_POST_REQUEST_TOOL}
      WHERE bt.session_id = ${s}.id
        AND coalesce(bt.asked_sequence, bt.sequence) = 1
        AND (bt.status = 'completed' OR kept.text IS NOT NULL)
      ORDER BY bt.sequence DESC LIMIT 1) begun
    WHERE NOT ${wordless}
      AND begun.id IS DISTINCT FROM
        CASE WHEN ${notPosted} THEN ended.id ELSE done.id END)`;
  const failed = sql`(${s}.admission_state = 'recovery_required'
    OR ${s}.status = 'failed' OR ended.status IN ('failed', 'outcome_unknown'))`;
  // An answer given stays given, whatever held the session after it.
  const state = sql`CASE
    WHEN ${waitsForPerson(db)} THEN 'waits_for_a_person'
    WHEN ${atWork(s)} THEN 'in_progress'
    WHEN NOT ${unfinished(s)} AND (ended.status = 'completed' OR ${notPosted})
      THEN 'finished'
    WHEN ${failed} THEN 'failed'
    ELSE 'stopped' END`;
  return {
    state,
    at: sql`coalesce(${s}.last_turn_at, ${s}.created_at)`,
    id: sql`${s}.id`,
    routine: sql`EXISTS (SELECT 1 FROM routine_runs rr WHERE rr.session_id = ${s}.id)`,
    hits: hitsOf(words, [title, request, answer]),
    columns: (hits: SQL) => sql`
      'task' AS kind, ${s}.id, ${s}.owner_id, ${title} AS title,
      (SELECT a.name FROM agent_releases wr JOIN agents a ON a.id = wr.agent_id
        WHERE wr.id = ${s}.agent_release_id
          AND a.id <> ${place.agentId}::uuid) AS agent,
      ${request} AS request, ${firstAnswered} AS first_answered,
      ${answer} AS answer, ${state} AS state,
      ${s}.admission_state NOT IN (${sqlLiterals(ENDED_ADMISSION_STATES)})
        AND ${handedOnFrom(s, place)} AS open,
      ${s}.created_at AS started_at,
      coalesce(${s}.last_turn_at, ${s}.created_at) AS at,
      ${s}.created_by_user_id::text AS asked_by,
      EXISTS (SELECT 1 FROM routine_runs rr
        WHERE rr.session_id = ${s}.id) AS routine,
      CASE ${state}
        WHEN 'failed' THEN coalesce(lower(ended.error_code), 'unknown')
        WHEN 'stopped' THEN coalesce(nullif(${s}.pause_reason, 'awaiting_input'),
          ${s}.task_closed_reason,
          -- Not the stored code, which reads as if a server refused it.
          CASE WHEN denied.tool IS NOT NULL
            THEN 'a_person_denied_a_tool_call' END)
        END AS reason,
      ${answer} IS NOT NULL AND ${notPosted} AS answer_not_posted,
      CASE WHEN NOT ${wordless}
        THEN ${addressRequestsOf(sql`${s}.id`, place)} END AS address_requests,
      CASE WHEN NOT ${wordless}
        THEN ${failedCallsOf(s, stands)} END AS failed_calls,
      (SELECT jsonb_agg(jsonb_build_object('url', pr.url, 'state', pr.state)
          ORDER BY pr.created_at)
        FROM session_outcomes pr
        WHERE pr.session_id = ${s}.id AND pr.type = 'github_pull_request')
        AS pull_requests,
      ${channelsOfWork(s)} AS channels,
      (${s}.stays_private OR (${shareScopeOf("sessions")} = 'private'
        AND ${handedUnknownMemory(sql`${s}.id`)})) AS stays_private,
      ${wordless} AS wordless,
      CASE WHEN NOT ${wordless}
          AND ${stands(sql`first`)}
        THEN first.sources END AS request_sources,
      CASE WHEN ${notPosted} THEN ended.sources ELSE done.sources END
        AS answer_sources,
      CASE WHEN ${stands(sql`ended`)}
        THEN coalesce(ended.sources, '{}'::jsonb) END AS asking_sources,
      NOT ${wordless} AND (${cutOff(sql`first`)} OR ${cutOff(sql`done`)}
        OR ${cutOff(sql`ended`)}) AS unverified,
      ${hits} AS hits`,
    from: sql`${fromSessions("sessions")}
      LEFT JOIN LATERAL (SELECT ft.session_id, ft.sequence, ft.message,
          ft.sources, ft.ended_at
        FROM turns ft
        WHERE ft.session_id = ${s}.id AND ft.sequence = 1 LIMIT 1) first ON true
      LEFT JOIN LATERAL (SELECT dt.id, dt.session_id, dt.attempt_id,
          dt.sequence, dt.sources, dt.ended_at
        FROM turns dt
        WHERE dt.session_id = ${s}.id AND dt.status = 'completed'
        ORDER BY dt.sequence DESC LIMIT 1) done ON true
      LEFT JOIN LATERAL (SELECT et.id, et.session_id, et.sequence, et.status,
          et.error_code, et.sources, et.ended_at
        FROM turns et
        WHERE et.session_id = ${s}.id AND et.status <> 'cancelled'
        ORDER BY et.sequence DESC LIMIT 1) ended ON true
      LEFT JOIN LATERAL ${deniedIn(sql`ended`)} denied ON true`,
    where: sql`${s}.workspace_id = ${place.workspaceId}::uuid
      AND ${place.except === null ? sql`true` : sql`${s}.id <> ${place.except}::uuid`}
      AND ${eachRow(sql`${sessionToldTo(db, place, place.audiences, place.viewers)}
        AND NOT ${sessionCleanedUp(sql`${s}.id`)}`)}`,
  };
}

/** The agent's proposals nobody started, likewise. A started one is its task. */
function proposalsOf(db: Database, place: WorkPlace, words: readonly string[]) {
  const title = shownText(
    sql`p.draft ->> 'goal'`,
    sourcesStand(sql`said.sources`, sql`p.workspace_id`),
  );
  const state = sql`CASE WHEN p.state = 'open' AND p.expires_at > now()
    THEN 'proposed' ELSE 'not_taken_up' END`;
  // One made from what other channels said is told on only where its card is.
  const here = place.audiences.map((audience) => {
    if (soleReaderOf(audience) !== null) return sql`true`;
    return "channelId" in audience && audience.channelId !== undefined
      ? sql`(c.team_id = ${audience.slackTeamId} AND c.channel_id = ${audience.channelId})`
      : sql`false`;
  });
  return {
    state,
    at: sql`p.opened_at`,
    id: sql`p.id`,
    routine: sql`(p.source_kind = 'look_around')`,
    hits: hitsOf(words, [title]),
    columns: (hits: SQL) => sql`
      'proposal' AS kind, p.id, p.workspace_id::text AS owner_id,
      ${title} AS title, NULL::text AS agent, NULL::text AS request, NULL::jsonb AS first_answered,
      NULL::text AS answer,
      ${state} AS state, false AS open, p.opened_at AS started_at,
      p.opened_at AS at, NULL::text AS asked_by,
      p.source_kind = 'look_around' AS routine,
      p.withdrawn_reason AS reason, false AS answer_not_posted,
      NULL::jsonb AS address_requests, NULL::jsonb AS failed_calls,
      NULL::jsonb AS pull_requests,
      -- Its card said it there, wherever it was read.
      CASE WHEN c.kind = 'channel' THEN ARRAY[c.channel_id]
        ELSE '{}'::text[] END AS channels,
      -- A turn of a DM wrote it, which may have held the agent's notes.
      c.kind = 'dm' AS stays_private,
      false AS wordless,
      CASE WHEN ${title} IS NOT NULL THEN said.sources END AS request_sources,
      NULL::jsonb AS answer_sources, NULL::jsonb AS asking_sources,
      false AS unverified, ${hits} AS hits`,
    from: sql`FROM task_proposals p
      CROSS JOIN LATERAL (SELECT jsonb_build_object(
          'direct', coalesce(jsonb_agg(jsonb_build_object('team_id', ps.team_id,
            'channel_id', ps.channel_id, 'ts', ps.ts)), '[]'::jsonb),
          'inherited', '[]'::jsonb) AS sources
        FROM task_proposal_sources ps WHERE ps.proposal_id = p.id) said
      LEFT JOIN LATERAL ${lookAroundPlace()} l ON true
      JOIN conversations c
        ON c.id = coalesce(p.conversation_id, l.conversation_id)`,
    where: sql`p.workspace_id = ${place.workspaceId}::uuid
      AND p.agent_id = ${place.agentId}::uuid AND p.state <> 'started'
      -- One withdrawn before the reason was kept was so for a deleted source.
      AND (p.state <> 'withdrawn' OR p.withdrawn_reason
        NOT IN ('source_deleted', ${UNPOSTED_REASONS_SQL}))
      AND NOT ${topicIdHidden(sql`p.topic_id`)} AND NOT ${proposalOfHidden()}
      AND ${conversationToldTo(db, place, sql`c`, place.audiences, place.viewers)}
      AND (NOT (coalesce(l.closed_to_guests, false)
          OR ${turnToldOfUpdate(sql`p.turn_id`)})
        OR (${sql.join(here, sql` AND `)}))`,
  };
}

type Part = ReturnType<typeof tasksOf | typeof proposalsOf>;

/** What `query` leaves of a part, past what its words must match. */
function filterOf(part: Part, query: WorkQuery): SQL {
  return sql.join(
    [
      sql`true`,
      ...(query.from === null
        ? []
        : [sql`${part.at} >= ${query.from.toISOString()}::timestamptz`]),
      ...(query.to === null
        ? []
        : [sql`${part.at} < ${query.to.toISOString()}::timestamptz`]),
      ...(query.states === null
        ? []
        : [sql`${part.state} = ANY(${sql.param([...query.states])}::text[])`]),
      ...(query.routine === null
        ? []
        : [sql`${part.routine} = ${query.routine}`]),
    ],
    sql` AND `,
  );
}

/** `WorkStore` over the agent's sessions and the tasks it proposed. */
export function createPostgresWorkStore(db: Database): WorkStore {
  async function worksOf(place: WorkPlace, rows: WorkRow[]) {
    const people = new Map(
      (
        await namedPeople(
          db,
          place.workspaceId,
          rows.map((row) => row.asked_by),
        )
      ).map(({ user_id, display_name }) => [user_id, display_name]),
    );
    const addresses = await addressesToldTo(
      db,
      place.workspaceId,
      rows.flatMap((row) => (row.address_requests === null ? [] : [row.id])),
      place.addressReader,
    );
    const asked = new Map(
      await Promise.all(
        rows
          .filter((row) => row.state === "waits_for_a_person" && !row.wordless)
          .map(async (row) => {
            const open = await openApprovals(
              db,
              conversationSessionSourceParticipation,
              row.id,
            );
            // A question's words come from what its turn read; a tool's name
            // does not.
            const told = open.map(({ what, ...one }) => ({
              ...one,
              what:
                one.kind === "question" && row.asking_sources === null
                  ? null
                  : what,
            }));
            return [row.id, told] as const;
          }),
      ),
    );
    return rows.map((row): StoredWork => {
      const first = row.first_answered;
      const told = addresses.get(row.id);
      const waitsFor = asked.get(row.id) ?? [];
      const requests = (row.address_requests ?? []).map(addressRequestOf);
      return {
        id: row.id,
        cursor: encodeCursor(row),
        kind: row.kind,
        title: row.title,
        agent: row.agent,
        state: row.state,
        open: row.open,
        startedAt: new Date(row.started_at),
        lastActiveAt: new Date(row.at),
        askedBy:
          row.asked_by === null ? null : (people.get(row.asked_by) ?? null),
        routine: row.routine,
        reason: row.reason,
        waitsFor,
        unverified: row.unverified,
        request: row.request,
        firstAnswer: first?.text ?? null,
        firstAnswerNotPosted: first?.text != null && first.not_posted,
        answer: row.answer,
        answerNotPosted: row.answer_not_posted,
        addressRequests: requests.map((request) =>
          told?.has(request.address) ? request : { ...request, address: null },
        ),
        failedCalls: row.failed_calls ?? [],
        pullRequests: row.pull_requests ?? [],
        link: null,
        sources: [
          row.request_sources,
          ...(first?.text == null ? [] : [first.sources]),
          ...(row.answer === null ? [] : [row.answer_sources]),
          ...(waitsFor.length === 0 ? [] : [row.asking_sources]),
          ...requests.map(({ address }) => told?.get(address) ?? null),
        ].filter((sources) => sources !== null),
        channels: row.channels,
        staysPrivate: row.stays_private,
        ...((row.title === null || isUpdateTitle(row.title)) &&
          !row.request &&
          !first?.text &&
          !row.answer &&
          // A question is in its own words; a tool's name is not.
          !waitsFor.some(
            ({ kind, what }) => kind === "question" && what !== null,
          ) &&
          requests.length === 0 &&
          row.failed_calls === null &&
          row.pull_requests === null && { statusOnly: true as const }),
      };
    });
  }

  return {
    async search(place, query) {
      const after = query.after === null ? null : decodeCursor(query.after);
      if (query.after !== null && after === null) {
        return { works: [], more: false };
      }
      const ranked = query.words.length > 0;
      const limit = query.limit + 1;
      const order = ranked
        ? sql`hits DESC, at DESC, id DESC`
        : sql`at DESC, id DESC`;
      const past =
        after === null
          ? sql`true`
          : ranked
            ? sql`(hits, at, id) < (${after.hits}::int, ${after.at}::timestamptz, ${after.id}::uuid)`
            : sql`(at, id) < (${after.at}::timestamptz, ${after.id}::uuid)`;
      const page = (part: Part, scope: SQL) =>
        ranked
          ? // Counted in all of them, and only the page's read whole.
            sql`(SELECT work.* FROM (SELECT * FROM (
                SELECT ${part.id} AS id, ${part.at} AS at, ${part.hits} AS hits
                ${part.from}
                WHERE ${scope} AND ${part.where} AND ${filterOf(part, query)}
                OFFSET 0) looked
              WHERE hits > 0 AND ${past} ORDER BY ${order} LIMIT ${limit}) page
            CROSS JOIN LATERAL (SELECT ${part.columns(sql`page.hits`)}
              ${part.from} WHERE ${part.id} = page.id) work)`
          : sql`(SELECT ${part.columns(sql`0`)} ${part.from}
            WHERE ${scope} AND ${part.where} AND ${filterOf(part, query)}
              AND ${
                after === null
                  ? sql`true`
                  : sql`(${part.at}, ${part.id}) < (${after.at}::timestamptz, ${after.id}::uuid)`
              }
            ORDER BY ${part.at} DESC, ${part.id} DESC LIMIT ${limit})`;
      const tasks = page(
        tasksOf(db, place, query.words),
        sql`sessions.agent_release_id = ar.id`,
      );
      const proposals = page(proposalsOf(db, place, query.words), sql`true`);
      // Release by release, each one's sessions read from the newest on: the
      // agent's others are never read for a page of the latest.
      const rows = rowsOf<WorkRow>(
        await withoutJit(db, (tx) =>
          tx.execute(sql`
          SELECT found.*, found.at::text AS at FROM (
            SELECT task.* FROM agent_releases ar
            CROSS JOIN LATERAL ${tasks} task
            WHERE ar.agent_id IN ${agentsAt(place)}
            UNION ALL ${proposals}
          ) found
          ORDER BY ${ranked ? sql`found.hits DESC, ` : sql``}found.at DESC, found.id DESC
          LIMIT ${limit}`),
        ),
      );
      return {
        works: await worksOf(place, rows.slice(0, query.limit)),
        more: rows.length > query.limit,
      };
    },

    async read(place, id, events) {
      const task = tasksOf(db, place, []);
      const proposal = proposalsOf(db, place, []);
      const [row] = rowsOf<WorkRow>(
        await withoutJit(db, (tx) =>
          tx.execute(sql`
          SELECT found.*, found.at::text AS at FROM (
            (SELECT ${task.columns(sql`0`)} ${task.from}
              WHERE sessions.id = ${id}::uuid
                AND sessions.agent_release_id IN (SELECT ar.id
                  FROM agent_releases ar
                  WHERE ar.agent_id IN ${agentsAt(place)})
                AND ${task.where})
            UNION ALL
            (SELECT ${proposal.columns(sql`0`)} ${proposal.from}
              WHERE p.id = ${id}::uuid AND ${proposal.where})
          ) found`),
        ),
      );
      if (row === undefined) return null;
      const [work] = await worksOf(place, [row]);
      return {
        ...(work as StoredWork),
        wordless: row.wordless,
        events:
          row.kind === "proposal"
            ? null
            : {
                ownerId: row.owner_id,
                after: await newestEventsCursor(db, row.id, events),
              },
      };
    },

    async turnSources({ workspaceId, sessionId, turnIds }) {
      if (turnIds.length === 0) return new Map();
      const rows = rowsOf<{ turn_id: string; sources: unknown }>(
        await db.execute(sql`
          SELECT t.sequence::text AS turn_id, t.sources
          FROM turns t
          WHERE t.session_id = ${sessionId}::uuid
            AND t.sequence::text = ANY(${sql.param([...turnIds])}::text[])
            AND ${turnSourcesStand(sql`t`, sql`${workspaceId}::uuid`)}
            AND NOT EXISTS (SELECT 1 FROM slack_outbox o
              WHERE o.session_id = t.session_id
                AND o.kind IN ('reply', 'failure_notice')
                AND o.sources_turn = t.sequence AND ${POST_DELETED})`),
      );
      return new Map(rows.map((row) => [row.turn_id, row.sources]));
    },
  };
}
