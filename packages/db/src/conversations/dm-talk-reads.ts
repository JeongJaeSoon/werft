import {
  type ConversationInputId,
  type ConversationTopicId,
  type ConversationTurnId,
  DM_THREAD_GROUP_VALUES,
  type DmMessage,
  type DmTalkItem,
  type DmThread,
  finalReplyText,
  type MessageThreadPlacer,
  type SessionId,
  type SessionStatus,
  sessionStateOf,
  type TERMINAL_TURN_STATUS_VALUES,
  withStoredNeutralFields,
} from "@werft-ai/contracts";
import {
  type DmTalkMessage,
  type DmTalkReadStore,
  IN_FLIGHT_STATUSES,
  type SessionViewer,
  type TeamTalkRun,
  type TurnRecord,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { sessionVisibleTo } from "../access-control/index.ts";
import {
  decodeMicrosCursor,
  decodeRankedCursor,
  encodeMicrosCursor,
  encodeRankedCursor,
} from "../cursors.ts";
import { oneRead } from "../one-read.ts";
import type { Database } from "../queries.ts";
import {
  type NamedPersonRun,
  namedPersonRuns,
  openedByPersonRoutine,
  openedByTalkRun,
  sessionlessTalkRuns,
  talkRunsTold,
  toldByTalkRun,
} from "../routines/index.ts";
import {
  actionableOfSession,
  afterTurnResultOf,
  afterTurnResults,
  afterTurnTelling,
  awaitingOfSession,
  backgroundWork,
  expression,
  finalAnswers,
  fromSessions,
  handedFilesOf,
  heldWith,
  LAST_TURN_CUT_OFF,
  previousAfterTurnResult,
  saidAfterTurn,
  sessionAlias,
  sessionCleanedUp,
  sessionNeedsInput,
  sessionStanding,
  type ToldIn,
  takesAnswers,
  waitsAtSave,
  worksInBackground,
} from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  afterTurnAnswerLate,
  sessionAnswerLate,
  withoutWithheldFiles,
} from "../surface/index.ts";
import { directSourceDeletedAt, servedTitle } from "./deleted-sources.ts";
import {
  dmPerson,
  ENGAGED,
  firstMessageOf,
  hiddenTopics,
  iso,
  microsOf,
  notWebTurn,
  placedMessages,
  placeOf,
  SLACK_ROOT_ONLY,
  shownSlackMessage,
  shownTopic,
  shownWebMessage,
  slackThreadOf,
  TURN_FROM,
  topicHeads,
  turnOpen,
  withBodies,
} from "./direct-message-reads.ts";
import { inputTexts } from "./input-texts.ts";
import { answersTalk, talkMessageVersion } from "./message-threads.ts";
import { threadWorkSession } from "./session-work.ts";
import { WORDS_GONE } from "./topic-contents.ts";
import { openedOnWebIn } from "./turn-sessions.ts";

type Input = Parameters<DmTalkReadStore["talk"]>[0];

/** What a row that is no message of its own goes by in a page: one uuid. */
const idOf = (name: SQL) => sql`overlay(overlay(md5(${name})
  placing '4' from 13) placing '8' from 17)::uuid`;

/** A DM's person, who alone reads it; null for a conversation that is none. */
const personViewer = (person: string | null): SessionViewer | null =>
  person === null ? null : { userId: person, apiKeyId: null, agentIds: [] };

/**
 * The talk's threads whose work `viewer` sees: a `topic_id` and its
 * `session_id` each.
 */
export const visibleWork = (
  db: Database,
  input: Omit<Input, "cursor" | "limit">,
  viewer: SessionViewer | null,
) => {
  const s = sessionAlias("sessions");
  return sql`SELECT th.topic_id, ${s}.id AS session_id
    ${fromSessions("sessions")}
    JOIN (
      SELECT tp.id AS topic_id, COALESCE(tp.session_id,
        ${threadWorkSession(sql`tp.agent_id`, sql`tp.id`)},
        ${openedOnWebIn(sql`tp.id`)}) AS session_id
      FROM conversation_topics tp
      WHERE ${shownTopic(input)} AND NOT tp.floor
      OFFSET 0) th ON th.session_id = ${s}.id
    WHERE ${viewer === null ? sql`false` : sessionVisibleTo(db, viewer)}
      AND NOT ${sessionCleanedUp(sql`${s}.id`)}`;
};

// Turn `t` is the last word on what it was asked: one the work ran again
// after it failed is not.
const NOT_RUN_AGAIN = sql`(t.status = 'completed' OR NOT EXISTS (
  SELECT 1 FROM turns later WHERE later.session_id = t.session_id
    AND later.sequence > t.sequence
    AND later.asked_sequence = coalesce(t.asked_sequence, t.sequence)))`;

type SessionWork = NonNullable<DmThread["session"]>;

/** The work a page of threads reads beside each; nulls for a thread without. */
export type ThreadWork = Pick<
  SessionWork,
  "title" | "admission_state" | "pause_reason" | "awaiting" | "background_work"
> & {
  session_id: string | null;
  status: SessionStatus | null;
  closed_unfinished: boolean | null;
  admin_stop: object | null;
  revoked: boolean;
  cut_off: boolean;
  at_save: boolean;
  holds_worker: boolean;
};

/** How the work of the `sessions` row read stands; its id, title and status are the caller's. */
export const workStands = (db: Database) => {
  const s = sessionAlias("sessions");
  return sql`${s}.admission_state, ${s}.pause_reason,
    ${s}.closed_unfinished, ${s}.admin_stop,
    ${s}.execution_revoked_at IS NOT NULL AS revoked,
    ${LAST_TURN_CUT_OFF} AS cut_off, ${waitsAtSave(s)} AS at_save,
    ${s}.execution_id IS NOT NULL AS holds_worker,
    ${backgroundWork(db, s)} AS background_work,
    ${awaitingOfSession(db)} AS awaiting`;
};

export function threadSession(row: ThreadWork): DmThread["session"] {
  if (row.session_id === null || row.status === null) return null;
  const stands = {
    admission_state: row.admission_state,
    ...sessionStanding(
      { status: row.status, pauseReason: row.pause_reason },
      row.awaiting,
    ),
    last_turn_cut_off: row.cut_off,
    background_work: row.background_work,
  };
  return {
    id: row.session_id,
    title: row.title,
    ...stands,
    state: sessionStateOf({
      ...stands,
      termination: row.admin_stop,
      execution_revocation: row.revoked ? {} : null,
      waits_at_save: row.at_save,
      ending: row.holds_worker,
    }),
    closed_unfinished:
      row.admission_state === "closed" && row.closed_unfinished === true,
  };
}

/** The talk answers, or a routine's run puts up in it, turn `t`'s words. */
const toldInTalk = (t: SQL, asking?: { asking: true }) => {
  const of = { session: sql`${t}.session_id`, turn: sql`${t}.sequence` };
  return sql`(${answersTalk(of)} OR ${toldByTalkRun(of, asking)})`;
};

/** The talk has each answer to a message of its own as it is given. */
const TOLD_IN_TALK: ToldIn = {
  answers: toldInTalk,
  gives: () => sql`true`,
};

/** What a thread's work told the DM, as the page's query gives it. */
type TurnWork = { session_id: string; sequence: number; at: string } & (
  | { kind: "answer"; status: (typeof TERMINAL_TURN_STATUS_VALUES)[number] }
  | { kind: "after_turn"; result: number }
  | {
      kind: "request";
      request_id: string;
      asks: "permission" | "question";
      open: boolean;
    }
);
type RunWork = { kind: "routine_run"; session_id: string | null; at: string };
type Work =
  | TurnWork
  | { session_id: string; at: string; kind: "routine" }
  | RunWork;
type TalkRow = {
  key: string;
  us: string;
  /** Null for a run that opened no thread. */
  topic_id: ConversationTopicId | null;
  work: Work | null;
};

const turnName = (turn: { session_id: string; sequence: number }) =>
  `${turn.session_id}:${turn.sequence}`;

function workItem(
  row: { key: string; topic_id: ConversationTopicId },
  work: Exclude<Work, RunWork>,
  answers: Answers,
  runs: readonly NamedPersonRun[],
): DmTalkItem {
  const place = {
    id: row.key,
    topic_id: row.topic_id,
    session_id: work.session_id,
    sent_at: iso(work.at),
  };
  if (work.kind === "routine") {
    const run = runs.find(({ sessionId }) => sessionId === work.session_id);
    const name = run === undefined || run.deleted ? null : run.name;
    return { ...place, kind: "routine", name };
  }
  const at = { ...place, turn_id: String(work.sequence) };
  return work.kind === "request"
    ? {
        ...at,
        kind: "request",
        request_id: work.request_id,
        asks: work.asks,
        open: work.open,
      }
    : {
        ...at,
        kind: "answer",
        status: work.kind === "answer" ? work.status : "completed",
        ...(answers.get(
          work.kind === "answer" ? turnName(work) : String(work.result),
        ) ?? { text: null }),
      };
}

/** By `turnName`; one said after its turn, by its result's id. */
type Answers = Map<
  string,
  Pick<
    Extract<DmTalkItem, { kind: "answer" }>,
    "text" | "sent_files" | "files_withheld" | "slack_late"
  > & { status?: "interrupted" }
>;

/** What each turn answered, and the files with it that people are given; no word of either for one whose own source Slack deleted. */
async function answersOf(
  db: Database,
  workspaceId: string,
  turns: readonly TurnWork[],
): Promise<Answers> {
  if (turns.length === 0) return new Map();
  const rows = rowsOf<{
    id: string;
    session_id: string;
    sequence: number;
    completed: boolean;
    deleted: boolean;
    late: boolean;
  }>(
    await db.execute(sql`
      SELECT t.id, t.session_id, t.sequence, t.status = 'completed' AS completed,
        ${sessionAnswerLate({ session: sql`t.session_id`, sequence: sql`t.sequence` })} AS late,
        ${directSourceDeletedAt(sql`t.sources`, sql`${workspaceId}::uuid`)}
          IS NOT NULL AS deleted
      FROM turns t WHERE (t.session_id, t.sequence) IN (${sql.join(
        turns.map(
          (turn) => sql`(${turn.session_id}::uuid, ${turn.sequence}::int)`,
        ),
        sql`, `,
      )})`),
  );
  const sessionIds = [...new Set(rows.map((row) => row.session_id))];
  const filesOfTurn = await handedFilesOf(db, sessionIds);
  const files = new Map<
    string,
    Pick<TurnRecord, "sent_files" | "files_withheld">
  >();
  const together = oneRead(db);
  await Promise.all(
    sessionIds.map(async (sessionId) => {
      const handed = rows.flatMap((row) => {
        const sent_files = filesOfTurn(row.session_id, row.sequence);
        return row.session_id !== sessionId ||
          row.deleted ||
          sent_files.length === 0
          ? []
          : [{ turn_id: String(row.sequence), sent_files }];
      });
      for (const { turn_id, ...given } of await withoutWithheldFiles<
        Pick<TurnRecord, "turn_id" | "sent_files" | "files_withheld">
      >(together, sessionId, handed)) {
        const sequence = Number(turn_id);
        files.set(turnName({ session_id: sessionId, sequence }), given);
      }
    }),
  );
  const said = await finalAnswers(
    db,
    rows.flatMap((row) =>
      row.completed && !row.deleted ? [Number(row.id)] : [],
    ),
  );
  return new Map(
    rows.map((row) => {
      if (row.deleted) return [turnName(row), { text: null }];
      return [
        turnName(row),
        {
          text: said.get(Number(row.id)) ?? null,
          ...files.get(turnName(row)),
          ...(row.late && { slack_late: true as const }),
        },
      ];
    }),
  );
}

/** What the engine said by each after-turn result: none for one with nothing to say, or whose turn's own source Slack deleted. */
async function saidAfterTurns(
  db: Database,
  workspaceId: string,
  results: readonly number[],
): Promise<Answers> {
  if (results.length === 0) return new Map();
  const rows = rowsOf<{
    id: string;
    previous_id: string | null;
    session_id: string;
    turn_id: number;
    attempt_id: string;
    late: boolean;
    held: { id: number; previous: number | null }[] | null;
  }>(
    await db.execute(sql`
      SELECT e.id, ${previousAfterTurnResult("e")} AS previous_id,
        e.session_id, et.id AS turn_id, e.attempt_id,
        ${afterTurnAnswerLate()} AS late,
        CASE WHEN ${afterTurnTelling("e", TOLD_IN_TALK)} = 'stopped'
          THEN ${heldWith("e")} END AS held
      ${afterTurnResults("e", "et")}
      WHERE e.id = ANY(${`{${results.join(",")}}`}::bigint[])
        AND ${directSourceDeletedAt(sql`et.sources`, sql`${workspaceId}::uuid`)}
          IS NULL`),
  );
  const together = oneRead(db);
  const said = await Promise.all(
    rows.map((row) =>
      saidAfterTurn(together, {
        sessionId: row.session_id,
        resultId: row.id,
        previousId: row.previous_id,
        turnRowId: row.turn_id,
        attemptId: row.attempt_id,
        held: row.held,
      }),
    ),
  );
  const answers: Answers = new Map();
  for (const [index, row] of rows.entries()) {
    const text = (said[index] ?? [])
      .map((events) =>
        finalReplyText(
          events.map(({ payload, neutral }) => ({
            payload: withStoredNeutralFields(payload, neutral),
          })),
        ),
      )
      .filter((words) => words !== "")
      .join("\n\n");
    if (text === "") continue;
    answers.set(String(row.id), {
      text,
      ...(row.late && { slack_late: true }),
      ...(row.held !== null && { status: "interrupted" }),
    });
  }
  return answers;
}

/** The threads each message went to and is still in, the first first. */
async function threadsOfMessages(
  db: Database,
  input: Input,
  messages: readonly DmMessage[],
): Promise<
  Map<
    DmMessage,
    { topic_id: ConversationTopicId; placed_by: MessageThreadPlacer | null }[]
  >
> {
  if (messages.length === 0) return new Map();
  const list = (values: (string | undefined | null)[]) =>
    `{${values.filter(Boolean).join(",")}}`;
  const rows = rowsOf<{
    message_id: string | null;
    ts: string | null;
    topic_id: ConversationTopicId;
    placed_by: MessageThreadPlacer | null;
  }>(
    await db.execute(sql`
      SELECT mt.message_id, NULL AS ts, mt.topic_id, mt.placed_by, mt.placed_at AS at
      FROM conversation_message_threads mt
      JOIN conversation_topics tp ON tp.id = mt.topic_id
      WHERE mt.message_id = ANY(${list(messages.map(({ id }) => id))}::uuid[])
        AND mt.moved_at IS NULL AND ${shownTopic(input)}
      UNION ALL
      -- One a reply under the message made in Slack.
      SELECT NULL, tp.slack_thread_ts, tp.id, NULL, tp.created_at
      FROM conversation_topics tp
      WHERE ${shownTopic(input)} AND NOT tp.floor AND tp.slack_thread_ts
          = ANY(${list(messages.map(({ slack }) => slack?.ts))}::text[])
        AND NOT EXISTS (SELECT 1 FROM conversation_message_threads mt
          WHERE mt.topic_id = tp.id)
      ORDER BY at`),
  );
  return new Map(
    messages.map((message) => [
      message,
      rows.flatMap((row) =>
        (row.message_id !== null && row.message_id === message.id) ||
        (row.ts !== null && row.ts === message.slack?.ts)
          ? [{ topic_id: row.topic_id, placed_by: row.placed_by }]
          : [],
      ),
    ]),
  );
}

/** A page of what stands in a talk, a person's own or a team's. */
export async function readTalk(db: Database, input: Input) {
  const cursor = input.cursor ? decodeMicrosCursor(input.cursor) : null;
  const person = await dmPerson(db, input.workspaceId, input.conversationId);
  const [floor] = rowsOf<{
    id: ConversationTopicId;
    slack_channel_id: string | null;
  }>(
    await db.execute(sql`
          SELECT tp.id, tp.slack_channel_id FROM conversation_topics tp
          WHERE ${shownTopic(input)} AND tp.floor`),
  );
  // A thread that began in the talk is shown under the message it began
  // with; one from before there was a talk, by its own first message.
  const rows = rowsOf<TalkRow>(
    await db.execute(sql`
          WITH own_topics AS (
            SELECT tp.* FROM conversation_topics tp
            WHERE ${shownTopic(input)}
          ), said AS (
            -- OFFSET 0 has each topic's messages looked up by its index, which
            -- a planner that expects few topics does not.
            SELECT tp.id AS topic_id, written.*
            FROM own_topics tp CROSS JOIN LATERAL (
              SELECT i.id AS key, ${microsOf(sql`i.received_at`)} AS us,
                i.slack_ts AS ts
              FROM conversation_inputs i
              WHERE i.topic_id = tp.id AND i.client_message_id IS NOT NULL
                AND ${shownWebMessage}
              OFFSET 0) written
            UNION ALL
            SELECT ct.topic_id, COALESCE(q.input_id, ct.id),
              min(${microsOf(sql`ct.created_at`)}), min(engaged.ts)
            FROM ${TURN_FROM}
            JOIN own_topics tp ON tp.id = ct.topic_id
            ${ENGAGED}
            WHERE ct.origin = 'm2' AND ${notWebTurn(sql`q.input_id`)}
              AND ${shownSlackMessage}
            GROUP BY 1, 2
            UNION ALL
            SELECT tp.id, tp.id, ${microsOf(sql`tp.created_at`)}, tp.slack_thread_ts
            FROM own_topics tp WHERE ${SLACK_ROOT_ONLY}
          ), in_talk AS (
            SELECT said.* FROM said JOIN own_topics o ON o.id = said.topic_id
            WHERE o.floor
          ), began AS (
            SELECT DISTINCT ON (said.topic_id) said.*
            FROM said JOIN own_topics o ON o.id = said.topic_id
            WHERE NOT o.floor
              AND NOT ${openedByPersonRoutine(sql`o.session_id`)}
              AND NOT ${openedByTalkRun(sql`o`)}
              AND NOT EXISTS (SELECT 1 FROM conversation_message_threads mt
                WHERE mt.topic_id = o.id)
              AND NOT EXISTS (SELECT 1 FROM in_talk
                WHERE in_talk.ts = o.slack_thread_ts)
            ORDER BY said.topic_id, said.us, said.key
          ), work AS (${visibleWork(db, input, input.viewer ?? personViewer(person))}),
          items AS (
            SELECT topic_id, key, us, NULL::jsonb AS work FROM in_talk
            UNION ALL
            SELECT topic_id, key, us, NULL FROM began
            UNION ALL
            SELECT work.topic_id, ${idOf(sql`'routine:' || work.session_id`)},
              ${microsOf(sql`o.created_at`)}, jsonb_build_object(
                'kind', 'routine', 'session_id', work.session_id,
                'at', o.created_at)
            FROM work JOIN own_topics o ON o.id = work.topic_id
            WHERE ${openedByPersonRoutine(sql`work.session_id`)}
            UNION ALL
            SELECT work.topic_id, rr.id, ${microsOf(sql`rr.created_at`)},
              jsonb_build_object('kind', 'routine_run',
                'session_id', work.session_id, 'at', rr.created_at)
            FROM work JOIN own_topics o ON o.id = work.topic_id
            JOIN routine_runs rr ON rr.session_id = work.session_id
            WHERE ${openedByTalkRun(sql`o`)}
            UNION ALL
            SELECT NULL, run.id, ${microsOf(sql`run.created_at`)},
              jsonb_build_object('kind', 'routine_run', 'session_id', NULL,
                'at', run.created_at)
            FROM (${sessionlessTalkRuns(input.conversationId)}) run
            UNION ALL
            SELECT work.topic_id, ${idOf(sql`'answer:' || t.id`)},
              ${microsOf(sql`t.ended_at`)}, jsonb_build_object('kind', 'answer',
                'session_id', t.session_id, 'sequence', t.sequence,
                'at', t.ended_at, 'status', t.status)
            FROM work JOIN turns t ON t.session_id = work.session_id
            WHERE t.ended_at IS NOT NULL AND ${NOT_RUN_AGAIN}
              AND ${toldInTalk(sql`t`)}
            UNION ALL
            SELECT work.topic_id, ${idOf(sql`'after_turn:' || after_turn.id`)},
              ${microsOf(sql`after_turn.at`)}, jsonb_build_object('kind',
                'after_turn', 'session_id', work.session_id, 'sequence',
                after_turn.sequence, 'at', after_turn.at, 'result',
                after_turn.id)
            FROM work CROSS JOIN LATERAL (
              SELECT e.id, e.created_at AS at, et.sequence
              ${afterTurnResults("e", "et")}
              WHERE ${afterTurnResultOf("e", expression(sql`work.session_id`), "0")}
                AND ${afterTurnTelling("e", TOLD_IN_TALK)} IS NOT NULL
                AND ${toldInTalk(sql`et`)}
            ) after_turn
            UNION ALL
            SELECT work.topic_id, ${idOf(sql`'request:' || p.request_id`)},
              ${microsOf(sql`p.created_at`)}, jsonb_build_object('kind', 'request',
                'session_id', t.session_id, 'sequence', t.sequence,
                'at', p.created_at, 'request_id', p.request_id, 'asks', p.kind,
                'open', ${takesAnswers()}
                  AND EXISTS ${actionableOfSession(db, undefined, sql`pending_requests.request_id = p.request_id`)})
            ${fromSessions("sessions")}
            JOIN work ON work.session_id = ${sessionAlias("sessions")}.id
            JOIN turns t ON t.session_id = work.session_id
            JOIN pending_requests p ON p.turn_id = t.id
            WHERE p.kind IN ('permission', 'question')
              AND ${toldInTalk(sql`t`, { asking: true })}
          )
          SELECT topic_id, key, us::text AS us, work FROM items
          ${
            cursor === null
              ? sql``
              : sql`WHERE (us, key) < (${cursor.us}::numeric, ${cursor.id}::uuid)`
          }
          ORDER BY items.us DESC, key DESC
          LIMIT ${input.limit + 1}`),
  );
  const page = rows.slice(0, input.limit).reverse();
  const messageRows = page.filter((row) => row.work === null);
  const topics = await topicHeads(db, input, [
    ...new Set(
      messageRows.flatMap((row) =>
        row.topic_id === null ? [] : [row.topic_id],
      ),
    ),
  ]);
  const placed = await placedMessages(
    db,
    topics,
    messageRows.map((row) => row.key),
  );
  const bodies = await withBodies(db, placed);
  const messages = placed.map(({ topicId, key }, index) => ({
    topicId,
    key,
    message: bodies[index] as DmMessage,
  }));
  const threads = await threadsOfMessages(
    db,
    input,
    messages.map(({ message }) => message),
  );
  const answers = new Map([
    ...(await answersOf(
      db,
      input.workspaceId,
      page.flatMap(({ work }) => (work?.kind === "answer" ? [work] : [])),
    )),
    ...(await saidAfterTurns(
      db,
      input.workspaceId,
      page.flatMap(({ work }) =>
        work?.kind === "after_turn" ? [work.result] : [],
      ),
    )),
  ]);
  const runs =
    person === null
      ? []
      : await namedPersonRuns(
          db,
          { workspaceId: input.workspaceId, userId: person },
          page.flatMap(({ work }) =>
            work?.kind === "routine" ? [work.session_id] : [],
          ),
        );
  const told = await talkRunsTold(
    db,
    page.flatMap(({ key, work }) =>
      work?.kind === "routine_run" ? [key] : [],
    ),
  );
  const [oldest] = page;
  return {
    topic_id: floor?.id ?? null,
    in_slack:
      floor?.slack_channel_id == null
        ? null
        : { url: `https://slack.com/archives/${floor.slack_channel_id}` },
    hidden_topics: await hiddenTopics(db, input),
    open: await turnOpen(db, input),
    places: new Map(topics.map((topic) => [topic.id, placeOf(topic)])),
    items: page.flatMap((row): (DmTalkItem | TeamTalkRun)[] => {
      if (row.work?.kind === "routine_run") {
        const run = told.get(row.key);
        return run === undefined
          ? []
          : [
              {
                kind: "routine_run",
                id: row.key,
                topic_id: row.topic_id,
                session_id: row.work.session_id,
                sent_at: iso(row.work.at),
                ...run,
              },
            ];
      }
      // Only a run of a routine is in the talk with no thread.
      const { topic_id } = row;
      if (topic_id === null) return [];
      if (
        row.work?.kind === "after_turn" &&
        !answers.has(String(row.work.result))
      )
        return [];
      if (row.work !== null)
        return [workItem({ ...row, topic_id }, row.work, answers, runs)];
      const found = messages.find((each) => each.key === row.key);
      if (found === undefined) return [];
      return [
        {
          ...found.message,
          kind: "message",
          topic_id,
          threads:
            topic_id === floor?.id
              ? (threads.get(found.message) ?? [])
              : [{ topic_id, placed_by: null }],
        },
      ];
    }),
    nextCursor:
      rows.length > input.limit && oldest !== undefined
        ? encodeMicrosCursor({ us: oldest.us, id: oldest.key })
        : null,
  };
}

export function createPostgresDmTalkReadStore(db: Database): DmTalkReadStore {
  return {
    async talk(input) {
      const read = await readTalk(db, input);
      return {
        ...read,
        items: read.items.flatMap((item) =>
          item.kind === "routine_run" ? [] : [item],
        ),
      };
    },

    async threads(input) {
      const cursor = input.cursor ? decodeRankedCursor(input.cursor) : null;
      const person = await dmPerson(
        db,
        input.workspaceId,
        input.conversationId,
      );
      const s = sessionAlias("sessions");
      const rows = rowsOf<
        {
          id: ConversationTopicId;
          rank: number;
          us: string;
          created_at: Date | string;
          last_at: Date | string;
          slack_channel_id: string | null;
          slack_thread_ts: string | null;
          first_web_id: ConversationInputId | null;
          first_web_at: Date | string | null;
          first_other_at: Date | string | null;
          open: boolean;
          from_talk: DmThread["from_talk"];
        } & ThreadWork
      >(
        await db.execute(sql`
          WITH work AS (${visibleWork(db, input, personViewer(person))}),
          standing AS (
            SELECT work.topic_id, ${s}.id AS session_id, ${s}.status,
              ${s}.updated_at, ${worksInBackground(s)} AS behind,
              ${servedTitle("sessions", { db, viewer: { userId: person, apiKeyId: null } })} AS title,
              ${sessionNeedsInput(db)} AS needs_input
            ${fromSessions("sessions")} JOIN work ON work.session_id = ${s}.id
          ), listed AS (
            SELECT tp.id, tp.created_at, tp.slack_channel_id, tp.slack_thread_ts,
              standing.session_id, standing.title, standing.status,
              standing.needs_input, at_work.open,
              CASE WHEN standing.needs_input THEN 0
                WHEN at_work.open OR standing.behind
                  OR standing.status IN (${sqlLiterals(["queued", ...IN_FLIGHT_STATUSES])})
                  THEN 1 ELSE 2 END AS rank,
              GREATEST(tp.created_at, standing.updated_at,
                (SELECT max(i.received_at) FROM conversation_inputs i
                  WHERE i.topic_id = tp.id AND i.client_message_id IS NOT NULL),
                (SELECT max(COALESCE(ct.ended_at, ct.created_at))
                  FROM conversation_turns ct
                  WHERE ct.topic_id = tp.id AND ct.origin = 'm2')) AS last_at
            FROM conversation_topics tp
            LEFT JOIN standing ON standing.topic_id = tp.id
            CROSS JOIN LATERAL (SELECT EXISTS (
              SELECT 1 FROM conversation_turns ct
              WHERE ct.topic_id = tp.id AND ct.origin = 'm2'
                AND ct.state = 'running') AS open) at_work
            WHERE ${shownTopic(input)} AND NOT tp.floor
              ${input.topicId === undefined ? sql`` : sql`AND tp.id = ${input.topicId}::uuid`}
              ${input.sessionId === undefined ? sql`` : sql`AND standing.session_id = ${input.sessionId}::uuid`}
          ), page AS (
            SELECT l.*, ${microsOf(sql`l.last_at`)} AS us FROM listed l
            ${
              cursor === null
                ? sql``
                : sql`WHERE l.rank > ${cursor.rank}::int OR (l.rank = ${cursor.rank}::int
                    AND (${microsOf(sql`l.last_at`)}, l.id) < (${cursor.us}::numeric, ${cursor.id}::uuid))`
            }
            ORDER BY l.rank, us DESC, l.id DESC
            LIMIT ${input.limit + 1}
          )
          SELECT tp.id, tp.rank, tp.us::text AS us, tp.created_at, tp.last_at,
            tp.slack_channel_id, tp.slack_thread_ts, tp.open, tp.session_id,
            tp.title, tp.status, stands.*,
            first_web.id AS first_web_id, first_web.received_at AS first_web_at,
            COALESCE((SELECT min(ct.created_at) FROM ${TURN_FROM}
              WHERE ct.topic_id = tp.id AND ct.origin = 'm2'
                AND ${notWebTurn(sql`q.input_id`)}),
              CASE WHEN ${SLACK_ROOT_ONLY} THEN tp.created_at END
            ) AS first_other_at,
            coalesce((SELECT jsonb_agg(jsonb_build_object(
                'turn_id', mt.session_turn::text, 'message_id', mt.message_id,
                'moved', mt.moved_at IS NOT NULL,
                'undo_turn_id', mt.undo_turn::text) ORDER BY mt.session_turn)
              FROM conversation_message_threads mt
              WHERE mt.topic_id = tp.id AND mt.session_turn IS NOT NULL
                AND tp.session_id IS NOT NULL), '[]'::jsonb) AS from_talk
          FROM page tp
          LEFT JOIN LATERAL (
            SELECT i.id, i.received_at FROM conversation_inputs i
            WHERE i.client_message_id IS NOT NULL AND (i.topic_id = tp.id
              OR i.id IN (SELECT mt.message_id FROM conversation_message_threads mt
                WHERE mt.topic_id = tp.id))
              AND NOT ${WORDS_GONE}
            ORDER BY i.received_at, i.seq LIMIT 1
          ) first_web ON true
          LEFT JOIN LATERAL (
            SELECT ${workStands(db)}
            ${fromSessions("sessions")} WHERE ${s}.id = tp.session_id
          ) stands ON true
          ORDER BY tp.rank, tp.us DESC, tp.id DESC`),
      );
      const page = rows.slice(0, input.limit);
      const texts = await inputTexts(
        db,
        page.flatMap((row) =>
          row.first_web_id === null ? [] : [row.first_web_id],
        ),
      );
      const last = page[page.length - 1];
      return {
        items: page.map(
          (row): DmThread => ({
            id: row.id,
            session: threadSession(row),
            started_at: iso(row.created_at),
            last_activity_at: iso(row.last_at),
            first_message: firstMessageOf(row, texts),
            open: row.open,
            slack_thread: slackThreadOf(
              row.slack_channel_id,
              row.slack_thread_ts,
            ),
            group: DM_THREAD_GROUP_VALUES[row.rank] ?? "resting",
            from_talk: row.from_talk,
          }),
        ),
        nextCursor:
          rows.length > input.limit && last !== undefined
            ? encodeRankedCursor({ rank: last.rank, us: last.us, id: last.id })
            : null,
      };
    },

    async message(input) {
      const [floor] = await topicHeads(
        db,
        input,
        rowsOf<{ id: ConversationTopicId }>(
          await db.execute(sql`
            SELECT id FROM conversation_topics
            WHERE conversation_id = ${input.conversationId}::uuid AND floor`),
        ).map(({ id }) => id),
      );
      if (floor === undefined) return null;
      const [message] = await withBodies(
        db,
        await placedMessages(db, [floor], [input.messageId]),
      );
      if (message === undefined) return null;
      const [turn] = rowsOf<{ id: ConversationTurnId; busy: boolean }>(
        await db.execute(sql`
          SELECT ct.id, ct.state = 'running' OR (ct.task_effect IS NULL
            AND coalesce(ct.decision IN ('spawn_task', 'route_to_task'), false))
            AS busy
          FROM ${TURN_FROM}
          WHERE q.input_id = ${input.messageId}::uuid
            AND ct.topic_id = ${floor.id}::uuid AND ct.origin = 'm2'
          ORDER BY q.attempt DESC LIMIT 1`),
      );
      // Before the threads: one moved in between is refused, not missed.
      const version = await talkMessageVersion(db, input.messageId);
      const threads = rowsOf<DmTalkMessage["threads"][number]>(
        await db.execute(sql`
          SELECT mt.topic_id AS "topicId", th.session_id AS "sessionId",
            mt.session_turn::text AS turn
          FROM conversation_message_threads mt
          JOIN conversation_topics th ON th.id = mt.topic_id
          WHERE mt.message_id = ${input.messageId}::uuid
            AND mt.moved_at IS NULL
          ORDER BY mt.placed_at`),
      );
      return {
        message,
        topicId: floor.id,
        place: placeOf(floor),
        turnId: turn === undefined || turn.busy ? null : turn.id,
        version,
        threads,
      };
    },

    async workOf(input) {
      const person = await dmPerson(
        db,
        input.workspaceId,
        input.conversationId,
      );
      const [work] = rowsOf<{ session_id: SessionId }>(
        await db.execute(sql`
          SELECT work.session_id
          FROM (${visibleWork(db, input, personViewer(person))}) work
          WHERE work.topic_id = ${input.topicId}::uuid`),
      );
      return work?.session_id ?? null;
    },
  };
}
