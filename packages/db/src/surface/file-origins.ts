import {
  type FilesWithheld,
  TURN_EMERGENCY_STOPPED_REASON,
} from "@werft-ai/contracts";
import { type ChangedOutput, FORK_REVISION } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { readEach, readOfSession, rowsOfEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import {
  directKeysOf,
  fromHiddenThread,
  fromSessions,
  fromTurns,
  goesOnFrom,
  handedAlong,
  leftUnsaved,
  quotable,
  wordsAfterStop,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  CONTENT_UNREAD,
  type FILE_ORIGIN_SCOPES,
} from "./schema-file-origins.ts";

// Which request each of a session's files came of, and so what goes once one
// is deleted. A request is every Slack message a turn was asked by: its own,
// those taken together with it, the one a reaction is on, the one an answer
// goes on. What a tool read is none, so another person's message it read
// takes no file with it. What was asked is read from the rows, and what is
// deleted is given to the judgment: `keepFileOrigins` asks it of each message
// in turn, and writes down what it would say of the sessions that go on from
// one whose rows are about to go.

/** A Slack message's place in the workspace, as one name. */
export type Place = string;
export type Deleted = (place: Place) => boolean;

/** How one turn goes on with another's request. */
export type TurnLink = {
  sequence: number;
  /** Whether its own request is known: a Slack message, the web or the API. */
  known: boolean;
  asked: number | null;
  /** The turn whose input it runs again. */
  prepended: number | null;
  /**
   * The other turns it follows, its own message aside: the one it goes on
   * from, those whose requests it was told, cut off before it or set aside for
   * it, those stopped before it was asked for, and those whose work it undoes.
   */
  told: readonly number[];
  /** The unsaved work it was told of: the turns after `after` to `through`. */
  quoted: { after: number; through: number } | null;
  /**
   * Whether its request is quoted with unsaved work it is in: false where it
   * is only as the last of that, null where it never is.
   */
  quotable: boolean | null;
};

/** A checkpoint of a session, in the order they were made. */
export type RevisionOfTurn = {
  revision: number;
  /** Null when it names no turn: any since the one before may be in it. */
  turn: number | null;
  /** `checkpoints.changed_outputs`. */
  outputs: readonly ChangedOutput[] | null;
  /** `checkpoints.changed_files`. */
  files: number | null;
};

type Origin = {
  place: Place | null;
  scope: (typeof FILE_ORIGIN_SCOPES)[number];
  outputs: readonly number[] | null;
  /** Of `given` and `sent`: the file, and what was in it. */
  fileId: string | null;
  sha256: string | null;
};

/** What a session was asked, and what those it goes on from were. */
export type SessionRequests = {
  id: string;
  workspaceId: string | null;
  turns: readonly (TurnLink & {
    places: readonly Place[];
    /** Its sources say in full that nothing asked or read before came along. */
    alone: boolean;
  })[];
  /**
   * Its content is purged, and it may have been asked in Slack: by which
   * messages, only what is kept of them elsewhere says.
   */
  emptied: boolean;
  /**
   * Kept of the session it came from, and of the files attached to messages
   * (`session_file_origins`).
   */
  origins: readonly Origin[];
  /**
   * What was in the files sent from the console, by the turn they went to, and
   * in those of earlier threads, `hidden` while one of these is.
   */
  uploads: readonly {
    id: string;
    turn: number;
    sha256: string;
    hidden: boolean;
  }[];
  handed: {
    by: SessionRequests | null;
    turn: number;
    place: Place | null;
  } | null;
  copied: { from: SessionRequests | null; through: number } | null;
};

const placeOf = (team: SQL, channel: SQL, ts: SQL) =>
  sql`${team} || '/' || ${channel} || '/' || ${ts}`;

// Built on call, as is what it is part of: sessions/index.ts may still be
// loading when a cycle reaches here.
const directKeys = () => directKeysOf(sql.raw("t"));
const askedByKey = sql`(NOT was.read OR i.turn_id = t.id)`;

const postOfTurn = placeOf(
  sql`(t.slack_message->>'team_id')`,
  sql`(t.slack_message->>'channel_id')`,
  sql`(t.slack_message->>'ts')`,
);

// The messages of the talk turn `t` was told with its own, as `directKeys`.
const talkKeys = sql`jsonb_array_elements(t.talk_before->'direct') k
  LEFT JOIN conversation_inputs i ON i.id = (k.value->>'input_id')::uuid`;

/** The messages that asked for turn `t`, and those of the talk told with it. */
const placesOfTurn = () => sql`array_remove(ARRAY(
  SELECT ${postOfTurn}
  UNION SELECT ${placeOf(
    sql`(k.value->>'team_id')`,
    sql`(k.value->>'channel_id')`,
    sql`(k.value->>'ts')`,
  )} FROM ${directKeys()} WHERE ${askedByKey}
  UNION SELECT ${placeOf(
    sql`i.slack_team_id`,
    sql`i.slack_channel_id`,
    sql`i.slack_ts`,
  )} FROM ${directKeys()} WHERE ${askedByKey}
  UNION SELECT ${placeOf(
    sql`(k.value->>'team_id')`,
    sql`(k.value->>'channel_id')`,
    sql`(k.value->>'ts')`,
  )} FROM ${talkKeys}
  UNION SELECT ${placeOf(
    sql`i.slack_team_id`,
    sql`i.slack_channel_id`,
    sql`i.slack_ts`,
  )} FROM ${talkKeys}), NULL)`;

type TurnRow = Omit<SessionRequests["turns"][number], "told"> & {
  /** The cut-off turn right before it, and why that one's input was left out. */
  cut: number | null;
  skipped: string | null;
  /** Those it goes on from. */
  parts: readonly number[];
  /** The message it was taken with. */
  post: Place | null;
  /** The turn of the message it undoes, which its person took out. */
  undoes: number | null;
};

const turnRowsOf = readOfSession<TurnRow>(
  (id) => sql`
      WITH unsaved AS MATERIALIZED (${leftUnsaved(id)})
      SELECT t.sequence, t.asked_sequence AS asked,
        CASE WHEN t.prepended_turn < t.sequence THEN t.prepended_turn END
          AS cut, t.prepend_skip_reason AS skipped, ${goesOnFrom} AS parts,
        ${postOfTurn} AS post,
        (t.requester_auth ->> 'undoes')::int AS undoes,
        ${quotable} AS quotable,
        CASE WHEN t.quoted_after IS NOT NULL THEN jsonb_build_object(
            'after', t.quoted_after, 'through', t.quoted_through)
          WHEN unsaved.through IS NOT NULL THEN jsonb_build_object(
            'after', unsaved.after, 'through', unsaved.through)
          END AS quoted,
        CASE WHEN t.prepend_skip_reason IN ('continuation', 'retry')
          THEN t.prepended_turn END AS prepended,
        (t.slack_message IS NOT NULL OR t.asked_sequence IS NOT NULL
          OR coalesce(t.channel IN ('web', 'api'), false)
          OR EXISTS (SELECT 1 FROM ${directKeys()} WHERE i.turn_id = t.id
            OR (NOT was.read AND i.id IS NOT NULL AND i.turn_id IS NULL
              AND t.slack_message IS NULL))) AS known,
        coalesce(t.sources->'inherited' = '[]'::jsonb
          AND t.sources->'overflow' IS NULL, false) AS alone,
        ${placesOfTurn()} AS places
      ${fromTurns("t")}
      LEFT JOIN unsaved ON t.quoted_after IS NULL
        AND t.delivery_started_at IS NOT NULL
        AND t.sequence > unsaved.through
        AND t.sequence <= COALESCE(unsaved.until, t.sequence)
      WHERE t.session_id = ${id}
      ORDER BY t.sequence`,
);

/**
 * The nearest cut-off turn whose request a turn was handed, which was handed
 * those before it (`readCutOffBehind`).
 */
function handedWith(turn: TurnRow, rows: ReadonlyMap<number, TurnRow>) {
  let at: TurnRow | undefined = turn;
  while (at?.cut != null && at.skipped !== TURN_EMERGENCY_STOPPED_REASON) {
    if (at.skipped === null || at.skipped === "left_trace") return [at.cut];
    at = rows.get(at.cut);
  }
  return [];
}

/**
 * The turns that were told what came back of work, each with the one that
 * handed it on: the last turn stored before it was marked as told, which their
 * one transaction does (`markTold`).
 */
const toldOfReturns = readOfSession<{ turn: number; giver: number }>(
  (id) => sql`
      SELECT DISTINCT told.turn, told.giver FROM (
        SELECT max(it.turn) OVER (ORDER BY it.at) AS turn, it.giver FROM (
          SELECT t.sequence AS turn, NULL::int AS giver, t.created_at AS at
          ${fromTurns("t")} WHERE t.session_id = ${id}
          UNION ALL
          SELECT NULL, h.giver_turn_sequence, h.end_told_at
          FROM agent_handoffs h WHERE h.giver_session_id = ${id}
          UNION ALL
          SELECT NULL, h.giver_turn_sequence, m.delivered_at
          FROM agent_handoffs h JOIN handoff_messages m ON m.handoff_id = h.id
          WHERE h.giver_session_id = ${id}
            AND m.kind = 'question') it
        WHERE it.at IS NOT NULL) told
      WHERE told.giver < told.turn`,
);

/**
 * The turns taken with a message that asked for work before, as one is once an
 * account the work waited for is connected, each with the turns of that work.
 * `rows` are in order.
 */
function takenUpAgain(rows: readonly TurnRow[]) {
  const works = new Map<number, number[]>();
  const askedBy = new Map<Place, number>();
  const again: { turn: number; of: readonly number[] }[] = [];
  for (const { sequence, asked, post } of rows) {
    const began = asked ?? sequence;
    if (post !== null) {
      const before = askedBy.get(post);
      if (before !== undefined && asked === null) {
        again.push({ turn: sequence, of: [...(works.get(before) ?? [])] });
      }
      askedBy.set(post, began);
    }
    const work = works.get(began);
    if (work === undefined) works.set(began, [sequence]);
    else work.push(sequence);
  }
  return again;
}

async function turnsOf(
  db: Database,
  sessionId: string,
): Promise<SessionRequests["turns"]> {
  const rows = await turnRowsOf(db, sessionId);
  const bySequence = new Map(rows.map((row) => [row.sequence, row]));
  const others = new Map<number, number[]>();
  const follows = (turn: number, other: number) =>
    others.set(turn, [...(others.get(turn) ?? []), other]);
  for (const { turn, of } of takenUpAgain(rows)) {
    for (const before of of) follows(turn, before);
  }
  for (const { input, turn } of await handedAlong(db, sessionId)) {
    follows(turn, input);
  }
  for (const { stopped, word } of await wordsAfterStop(db, sessionId)) {
    follows(word, stopped);
  }
  for (const { turn, giver } of await toldOfReturns(db, sessionId)) {
    const of = bySequence.get(giver);
    // One that ended with nobody told is marked so too, and by no turn.
    if (of && bySequence.get(turn)?.asked === (of.asked ?? giver)) {
      follows(turn, giver);
    }
  }
  const turns = rows.map((row) => ({
    ...row,
    told: [
      ...row.parts,
      ...handedWith(row, bySequence),
      ...(others.get(row.sequence) ?? []),
    ],
  }));
  // In order: a message may have come of one undone before it.
  for (const [index, turn] of turns.entries()) {
    if (turn.undoes !== null) {
      turn.told.push(...cameOfTurn(turns.slice(0, index), turn.undoes));
    }
  }
  return turns;
}

/** The turn and those that go on with it or were told of it, of `turns`. */
const cameOfTurn = (turns: readonly TurnLink[], sequence: number) =>
  turnsOfDeleted(
    turns.map((turn) => ({ ...turn, known: true })),
    new Set([sequence]),
  );

const originsOf = readOfSession<Origin>(
  (id) => sql`
      SELECT ${placeOf(sql`o.team_id`, sql`o.channel_id`, sql`o.ts`)} AS place,
        o.scope, o.outputs, o.file_id AS "fileId", o.file_sha256 AS sha256
      FROM session_file_origins o WHERE o.session_id = ${id}`,
);

// An empty file is like any other empty one: it tells nothing of either.
const uploadsOf = readOfSession<SessionRequests["uploads"][number]>(
  (id) => sql`
      SELECT m.id, m.turn_sequence AS turn, m.sha256,
        ${fromHiddenThread(sql`m`)} AS hidden
      FROM message_files m
      WHERE m.session_id = ${id} AND m.bytes > 0`,
);

// Session `s` with its content purged, or partly so by a purge cut short: its
// checkpoints go first, and a turn with sources is left with a set that lists
// none. One whose every turn was asked on the web or by the API, from no
// message, had none to be deleted. Built on call: sessions/index.ts may still
// be loading when a cycle reaches here.
const emptiedSession = () => sql`(EXISTS (
    SELECT 1 FROM session_cleanups c
    WHERE c.session_id = s.id AND (c.state = 'purged'
      OR (c.state = 'purging' AND (
        (s.checkpoint_revision IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM checkpoints k WHERE k.session_id = s.id))
        OR EXISTS (SELECT 1 ${fromTurns("t")} WHERE t.session_id = s.id
          AND t.sources = '{"direct":[],"inherited":[],"overflow":true}')))))
  AND (s.source_deleted_at IS NOT NULL
    OR EXISTS (SELECT 1 ${fromTurns("t")} WHERE t.session_id = s.id
      AND (t.channel IN ('web', 'api') AND t.sources IS NULL) IS NOT TRUE)))`;

const cameFromOf = readOfSession<{
  workspace_id: string | null;
  source_id: string | null;
  source_revision: number | null;
  emptied: boolean;
  handed: boolean;
  giver_id: string | null;
  giver_turn: number | null;
  giver_place: Place | null;
}>(
  (id) => sql`
      SELECT s.workspace_id, s.forked_from_session_id AS source_id,
        s.forked_from_revision AS source_revision,
        ${emptiedSession()} AS emptied,
        h.id IS NOT NULL AS handed,
        h.giver_session_id AS giver_id, h.giver_turn_sequence AS giver_turn,
        ${placeOf(
          sql`tp.slack_team_id`,
          sql`tp.slack_channel_id`,
          sql`h.giver_source_ts`,
        )} AS giver_place
      ${fromSessions("s")}
      LEFT JOIN agent_handoffs h ON h.receiver_session_id = s.id
      LEFT JOIN conversation_topics tp ON tp.id = h.giver_topic_id
      WHERE s.id = ${id}`,
);

export async function requestsOf(
  db: Database,
  sessionId: string,
): Promise<SessionRequests | null> {
  const [session] = await cameFromOf(db, sessionId);
  if (session === undefined) return null;
  const { source_id, source_revision, giver_id } = session;
  return {
    id: sessionId,
    workspaceId: session.workspace_id,
    turns: await turnsOf(db, sessionId),
    emptied: session.emptied,
    origins: await originsOf(db, sessionId),
    uploads: await uploadsOf(db, sessionId),
    handed: session.handed
      ? {
          by: giver_id === null ? null : await requestsOf(db, giver_id),
          turn: session.giver_turn ?? 0,
          place: session.giver_place,
        }
      : null,
    copied:
      source_id === null || source_revision === null
        ? null
        : { from: await requestsOf(db, source_id), through: source_revision },
  };
}

/** Every message the session, or one it goes on from, was asked by. */
export function placesIn(session: SessionRequests | null): Place[] {
  if (session === null) return [];
  const { turns, origins, handed, copied } = session;
  return [
    ...new Set([
      ...turns.flatMap(({ places }) => places),
      ...origins.flatMap(({ place }) => place ?? []),
      ...(handed?.place ? [handed.place] : []),
      ...placesIn(handed?.by ?? null),
      ...placesIn(copied?.from ?? null),
    ]),
  ];
}

const deletedOf = readEach(
  (db, calls: [workspaceId: string, places: string[][]][]) =>
    rowsOfEach<{ place: Place }>(
      db,
      {
        workspace_id: ["uuid", calls.map(([workspaceId]) => workspaceId)],
        places: ["text", calls.map(([, places]) => JSON.stringify(places))],
      },
      sql`
        SELECT ${placeOf(sql`d.team_id`, sql`d.channel_id`, sql`d.ts`)} AS place
        FROM jsonb_array_elements(asked.places::jsonb) p
        JOIN deleted_sources d ON d.workspace_id = asked.workspace_id
          AND d.team_id = p.value->>0 AND d.channel_id = p.value->>1
          AND d.ts = p.value->>2`,
    ),
);

/** Which of them Slack, or an owner, deleted. */
export async function deletedIn(
  db: Database,
  session: SessionRequests,
): Promise<Deleted> {
  const places = placesIn(session).map((place) => place.split("/"));
  if (places.length === 0 || session.workspaceId === null) return () => false;
  const rows = await deletedOf(db, session.workspaceId, places);
  const deleted = new Set(rows.map(({ place }) => place));
  return (place) => deleted.has(place);
}

/**
 * The turns that came of the deleted ones: those that go on with one, those
 * told of one, and those whose request nobody knows, after one. In a session
 * that does work another handed on, `handedLater` says that a later request of
 * the giver's was deleted, which any word it passed on may be of.
 */
export function turnsOfDeleted(
  turns: readonly TurnLink[],
  deleted: ReadonlySet<number>,
  handedLater = false,
): ReadonlySet<number> {
  const found = new Set(deleted);
  if (found.size === 0 && !handedLater) return found;
  const onlyLast = new Set(
    turns.flatMap(({ sequence, quotable }) =>
      quotable === false ? [sequence] : [],
    ),
  );
  for (let before = -1; before !== found.size; ) {
    before = found.size;
    const first = handedLater ? 1 : Math.min(...found);
    // Up to each turn, the last of them that any unsaved work is quoted with:
    // what a turn was told of is one range, so it is not gone through.
    const lastTo = new Map<number, number>();
    let last = 0;
    for (const turn of turns) {
      const { sequence, quoted } = turn;
      const from = [turn.asked, turn.prepended, ...turn.told];
      if (
        from.some((one) => one !== null && found.has(one)) ||
        (quoted !== null &&
          ((lastTo.get(quoted.through) ?? 0) > quoted.after ||
            (onlyLast.has(quoted.through) && found.has(quoted.through)))) ||
        (!turn.known && sequence > first)
      ) {
        found.add(sequence);
      }
      if (turn.quotable && found.has(sequence)) last = sequence;
      lastTo.set(sequence, last);
    }
  }
  return found;
}

export type JudgedTurns = {
  /**
   * Why every file of the session is withheld: the message that started it
   * was deleted, or nothing says any more whether it was.
   */
  all: "session_request" | "source_emptied" | null;
  /** Those whose work goes: what they made, and what their tools were told. */
  turns: ReadonlySet<number>;
  /**
   * Those whose message goes, with the files that came with it. The message of
   * a turn only told of a deleted request is its own, and stays.
   */
  messages: ReadonlySet<number>;
};
const allOf = (all: NonNullable<JudgedTurns["all"]>): JudgedTurns => ({
  all,
  turns: new Set(),
  messages: new Set(),
});

/** What was kept of the deleted messages, and of those nobody knows. */
const kept = (session: SessionRequests, deleted: Deleted) =>
  session.origins.filter(({ place }) => place !== null && deleted(place));
const lost = (
  session: SessionRequests,
  scope: Origin["scope"],
): readonly Origin[] =>
  session.origins.filter((one) => one.place === null && one.scope === scope);
const knownHere = (session: SessionRequests) =>
  session.origins.some(({ scope }) => scope === "known");

/** The turns of deleted requests; `told`: what it knew is kept elsewhere. */
export function judgeTurns(
  session: SessionRequests,
  deleted: Deleted,
  told = false,
): JudgedTurns {
  const { handed } = session;
  const scopes = new Set(kept(session, deleted).map(({ scope }) => scope));
  const giver =
    handed?.by == null
      ? null
      : judgeTurns(handed.by, deleted, told || knownHere(session));
  const given = handed?.turn ?? 0;
  if (
    scopes.has("handed") ||
    (handed?.place != null && deleted(handed.place)) ||
    giver?.all === "session_request" ||
    giver?.turns.has(given)
  ) {
    return allOf("session_request");
  }
  // The messages it was handed on for may be named on its own turns too, the
  // first of which took the giver's sources over. What came along there tells
  // no request from a message only read, so it has to be none.
  const [first] = session.turns;
  const named =
    first !== undefined &&
    first.places.length > 0 &&
    first.alone &&
    session.turns.every(({ known, places }) => known || places.length > 0);
  if (
    !told &&
    (session.emptied ||
      ((giver?.all === "source_emptied" ||
        lost(session, "handed").length > 0) &&
        !named))
  ) {
    return allOf("source_emptied");
  }
  const own = session.turns.filter(({ places }) => places.some(deleted));
  const cameOf = (turns: readonly TurnLink[]) =>
    turnsOfDeleted(
      turns,
      new Set(own.map(({ sequence }) => sequence)),
      scopes.has("handed_later") ||
        [...(giver?.turns ?? [])].some((turn) => turn > given),
    );
  const turns = cameOf(session.turns);
  return {
    all: turns.has(1) ? "session_request" : null,
    turns,
    messages: cameOf(
      session.turns.map((turn) => ({ ...turn, told: [], quoted: null })),
    ),
  };
}

/**
 * The messages turn `turn` came of, as its session has them now: what was made
 * in it goes once any one of them is deleted.
 */
export async function requestsBehind(
  db: Database,
  sessionId: string,
  turn: number,
): Promise<Place[]> {
  const session = await requestsOf(db, sessionId);
  if (session === null) return [];
  return placesIn(session).filter((place) => {
    const { all, turns } = judgeTurns(session, (one) => one === place);
    return all === "session_request" || turns.has(turn);
  });
}

/** Whether anything the session made goes with a message deleted by now. */
export async function madeOfDeleted(
  db: Database,
  sessionId: string,
): Promise<boolean> {
  const session = await requestsOf(db, sessionId);
  if (session === null) return false;
  const { all, turns } = judgeTurns(session, await deletedIn(db, session));
  return all !== null || turns.size > 0;
}

/** The revisions, each with the first turn that may have worked on it. */
function spansOf<T extends { turn: number | null }>(revisions: readonly T[]) {
  let last = 0;
  return revisions.map((one) => {
    // One committed again onto the turn before is that turn's still.
    const from = Math.min(last + 1, one.turn ?? Number.POSITIVE_INFINITY);
    last = one.turn ?? last;
    return { ...one, from, to: one.turn ?? Number.POSITIVE_INFINITY };
  });
}

/** Those made while a turn of a deleted request may have worked. */
export const revisionsOfTurns = <T extends { turn: number | null }>(
  revisions: readonly T[],
  withheld: ReadonlySet<number>,
) =>
  spansOf(revisions).filter(({ from, to }) =>
    [...withheld].some((turn) => from <= turn && turn <= to),
  );

/** The checkpoints of a session and of those it was copied from, by session. */
export type Revisions = ReadonlyMap<string, readonly RevisionOfTurn[]>;

const revisionsOfSessions = readEach((db, calls: [sessionIds: string[]][]) =>
  rowsOfEach<RevisionOfTurn & { session_id: string }>(
    db,
    { ids: ["text", calls.map(([ids]) => `{${ids.join(",")}}`)] },
    sql`
        SELECT c.session_id::text, c.revision, t.sequence AS turn,
          c.changed_outputs AS outputs, c.changed_files AS files
        FROM checkpoints c LEFT JOIN turns t ON t.id = c.turn_id
        WHERE c.session_id = ANY(asked.ids::uuid[])
        ORDER BY c.revision`,
  ),
);

export async function revisionsOf(
  db: Database,
  session: SessionRequests,
): Promise<Revisions> {
  const ids: string[] = [];
  for (
    let at: SessionRequests | null = session;
    at !== null;
    at = at.copied?.from ?? null
  ) {
    ids.push(at.id);
  }
  const found = new Map<string, RevisionOfTurn[]>(ids.map((id) => [id, []]));
  for (const { session_id, ...revision } of await revisionsOfSessions(
    db,
    ids,
  )) {
    found.get(session_id)?.push(revision);
  }
  return found;
}

/** Of a revision whose changes are not all known: what may be in it. */
type Unnamed = {
  /** How many copies ago it was made. */
  ago: number;
  /** What was written from it on may be; null: only its names are unknown. */
  revision: number | null;
  since: number;
  /** The paths a copy took of it, for each copy since. */
  within: readonly ReadonlySet<string>[];
};

/** What is at a path from a revision on, and the first turn that may be it. */
type Hold = {
  why: FilesWithheld;
  since: number;
  revision: number;
  /**
   * Where the session wrote its own over an earlier thread's file: the last
   * turn and the revision of that. What a deleted request made has none.
   */
  until?: { turn: number; revision: number };
};

/** The out/ files a deleted request made, as `heldOutputs` finds them. */
export type HeldOutputs = {
  /** Why every file is. */
  everything: FilesWithheld | null;
  /** What of them was at each path, in order. */
  paths: ReadonlyMap<string, readonly Hold[]>;
  /** What was in the files of earlier threads that go. */
  copies: ReadonlySet<string>;
  /** What was in them, which stays theirs under any other name. */
  contents: ReadonlyMap<string, FilesWithheld>;
  /** The revisions that wrote them. */
  written: readonly { ago: number; revision: number; since: number }[];
  unnamed: readonly Unnamed[];
  /**
   * Set where what a copy was given is not on record, and may be anyone's:
   * how many copies ago that was, and the paths known to be written since.
   */
  brought: { ago: number; since: ReadonlySet<string> } | null;
};

const NO_OUTPUTS: HeldOutputs = {
  everything: null,
  paths: new Map(),
  copies: new Set(),
  contents: new Map(),
  written: [],
  unnamed: [],
  brought: null,
};
const everything = (why: FilesWithheld): HeldOutputs => ({
  ...NO_OUTPUTS,
  everything: why,
});

/** What of them is at the path as its session left it. */
const holdNow = (
  paths: HeldOutputs["paths"],
  path: string,
): Hold | undefined => {
  const last = paths.get(path)?.at(-1);
  return last?.until === undefined ? last : undefined;
};

/** Whether any is at a path still. */
const holdsPaths = ({ paths }: HeldOutputs) =>
  [...paths.keys()].some((path) => holdNow(paths, path) !== undefined);

/** Why the output of a revision is one of them; null when it is not. */
const heldWhy = (
  held: HeldOutputs,
  { path, sha256 }: ChangedOutput,
): FilesWithheld | null =>
  held.everything ??
  holdNow(held.paths, path)?.why ??
  (sha256 === null ? undefined : held.contents.get(sha256)) ??
  (held.unnamed.some(({ within }) => within.every((took) => took.has(path)))
    ? "later_request"
    : held.brought !== null && !held.brought.since.has(path)
      ? "source_emptied"
      : null);

/** The first checkpoint of a copy, which holds what it was copied with. */
const takenBy = (session: SessionRequests, revisions: Revisions) =>
  revisions.get(session.id)?.find(({ revision }) => revision === FORK_REVISION)
    ?.outputs ?? null;

/** The same reason, as a copy of the session has it. */
const asCopied = (why: FilesWithheld): FilesWithheld =>
  ofNoRequest(why) ? why : "copied_request";

/** Of no request that was deleted: the same wherever it is copied to. */
const ofNoRequest = (why: FilesWithheld) =>
  why === "source_emptied" || why === "earlier_thread";

/** Of the files attached to messages: what was in those that go, and stay. */
type Attached = {
  /** With the first turn that had it. */
  gone: ReadonlyMap<string, number>;
  /** Those of them from an earlier thread that is hidden or deleted. */
  earlier: ReadonlySet<string>;
  stands: ReadonlySet<string>;
  /** The first turn that had one that goes, of content nobody knows. */
  unread: number | null;
};

/** Of the session's messages, and of those it was copied from. */
function attachedOf(
  session: SessionRequests,
  deleted: Deleted,
  told = false,
): Attached {
  const from = session.copied?.from
    ? attachedOf(session.copied.from, deleted, told || knownHere(session))
    : null;
  const gone = new Map([...(from?.gone.keys() ?? [])].map((sha) => [sha, 0]));
  const earlier = new Set(from?.earlier);
  const stands = new Set(from?.stands);
  const goes = (sha256: string, since: number) =>
    gone.set(sha256, Math.min(since, gone.get(sha256) ?? since));
  // The files whose digest is known, or that a message still standing has.
  const settled = new Set(
    session.origins
      .filter(
        ({ place, sha256 }) =>
          sha256 !== CONTENT_UNREAD || (place !== null && !deleted(place)),
      )
      .map(({ fileId }) => fileId),
  );
  let unread = from?.unread == null ? null : 0;
  for (const { scope, place, fileId, sha256 } of session.origins) {
    if (sha256 === null) continue;
    if (place === null) {
      earlier.add(sha256);
      goes(sha256, 0);
    } else if (deleted(place)) {
      const since =
        session.turns.find(({ places }) => places.includes(place))?.sequence ??
        0;
      if (sha256 !== CONTENT_UNREAD) goes(sha256, since);
      else if (!settled.has(fileId)) unread = Math.min(since, unread ?? since);
    } else if (scope === "given") stands.add(sha256);
  }
  const { all, messages } = judgeTurns(session, deleted, told);
  for (const { turn, sha256, hidden } of session.uploads) {
    if (hidden) earlier.add(sha256);
    if (hidden || all === "session_request" || messages.has(turn))
      goes(sha256, turn);
    else stands.add(sha256);
  }
  return { gone, earlier, stands, unread };
}

/**
 * What was in the files of earlier threads deleted since, which a copy in the
 * workspace goes by: of the session, of those it was copied from and of those
 * that gave it work. Not what a message of theirs still there brought as well,
 * nor one of a thread only hidden.
 */
export async function contentsGone(
  db: Database,
  sessionId: string,
): Promise<string[]> {
  const found = await requestsOf(db, sessionId);
  if (found === null) return [];
  const session = withNoneHidden(found);
  const gone = new Set<string>();
  const seen: SessionRequests[] = [];
  const collect = (one: SessionRequests | null | undefined) => {
    if (!one) return;
    seen.push(one);
    for (const { scope, place, sha256 } of one.origins) {
      if (scope === "sent" && place === null && sha256 !== null) {
        gone.add(sha256);
      }
    }
    collect(one.copied?.from);
    collect(one.handed?.by);
  };
  collect(session);
  if (gone.size === 0) return [];
  const deleted = await deletedIn(db, session);
  for (const one of seen) {
    for (const sha256 of attachedOf(one, deleted).stands) gone.delete(sha256);
    // Kept of the messages of a session whose own rows are gone.
    for (const { place, sha256 } of one.origins) {
      if (place !== null && sha256 !== null && !deleted(place)) {
        gone.delete(sha256);
      }
    }
  }
  return [...gone].sort();
}

/** What a copy was given, before any revision of its own. */
const takenHold = (why: FilesWithheld): Hold => ({
  why,
  since: 0,
  revision: 0,
});

/** What a copy was given of files a deleted request made. */
function takenOf(
  session: SessionRequests,
  deleted: Deleted,
  revisions: Revisions,
  told: boolean,
): HeldOutputs {
  const { copied } = session;
  if (copied === null) return NO_OUTPUTS;
  const from =
    copied.from === null
      ? NO_OUTPUTS
      : heldOutputs(
          copied.from,
          deleted,
          revisions,
          copied.through,
          told || knownHere(session),
        );
  const origins = kept(session, deleted).filter(
    ({ scope }) => scope === "copied",
  );
  const unknown = told ? [] : lost(session, "copied");
  const covers = (rows: readonly Origin[], index: number) =>
    rows.some(({ outputs }) => outputs === null || outputs.includes(index));
  const taken = takenBy(session, revisions);
  const written = from.written.map((one) => ({
    ...one,
    ago: one.ago + 1,
    since: 0,
  }));
  if (taken === null) {
    // Nothing says what it took, nor, of a source that is emptied, what was
    // there of an earlier thread's file.
    const mayHoldCopies =
      from.copies.size > 0 &&
      (revisions.get(session.id) ?? []).length > 0 &&
      (revisions.get(copied.from?.id ?? "") ?? []).length === 0;
    const all = from.everything === null ? null : asCopied(from.everything);
    if (all === "copied_request" || origins.length > 0) {
      return everything("copied_request");
    }
    const paths = [...from.paths.keys()].flatMap((path) => {
      const hold = holdNow(from.paths, path);
      return hold === undefined
        ? []
        : [[path, [takenHold(asCopied(hold.why))]] as const];
    });
    return {
      ...from,
      everything: null,
      paths: new Map(paths),
      written,
      unnamed: from.unnamed.map((one) => ({
        ...one,
        ago: one.ago + 1,
        since: 0,
      })),
      brought:
        all !== null || unknown.length > 0 || mayHoldCopies
          ? { ago: 0, since: new Set() }
          : from.brought && { ...from.brought, ago: from.brought.ago + 1 },
    };
  }
  const sure = { ...from, unnamed: [] };
  const gone = new Map<ChangedOutput, FilesWithheld>();
  taken.forEach((output, index) => {
    const before = heldWhy(sure, output);
    const why = covers(origins, index)
      ? "copied_request"
      : before !== null
        ? asCopied(before)
        : output.sha256 !== null && from.copies.has(output.sha256)
          ? "earlier_thread"
          : covers(unknown, index)
            ? "source_emptied"
            : null;
    if (why !== null) gone.set(output, why);
  });
  const stands = new Set(
    taken.filter((output) => !gone.has(output)).map(({ sha256 }) => sha256),
  );
  return {
    everything: null,
    paths: new Map(
      [...gone].map(([{ path }, why]) => [path, [takenHold(why)]]),
    ),
    copies: from.copies,
    contents: new Map(
      [...gone].flatMap(([{ sha256 }, why]) =>
        sha256 === null || stands.has(sha256)
          ? []
          : [[sha256, ofNoRequest(why) ? why : "later_request"]],
      ),
    ),
    written,
    unnamed: from.unnamed.map((one) => ({
      ...one,
      ago: one.ago + 1,
      since: 0,
      within: [...one.within, new Set(taken.map(({ path }) => path))],
    })),
    brought: null,
  };
}

/**
 * The out/ files that go with deleted requests, as the session's checkpoints
 * have them up to `through`: what one of theirs wrote, wherever a later one
 * moved it, and what is at a path once it held that. What another request
 * had written before stays that one's. Since a turn had a file of theirs that
 * could not be read, all else written may be a copy of it, and goes too. Of an
 * earlier thread's file, only that content goes: what the session wrote over
 * it is its own.
 */
export function heldOutputs(
  session: SessionRequests,
  deleted: Deleted,
  revisions: Revisions,
  through = Number.POSITIVE_INFINITY,
  told = false,
): HeldOutputs {
  const { all, turns } = judgeTurns(session, deleted, told);
  if (all !== null) return everything(all);
  const taken = takenOf(session, deleted, revisions, told);
  if (taken.everything !== null) return taken;
  const attached = attachedOf(session, deleted, told);
  const paths = new Map(taken.paths);
  const contents = new Map(taken.contents);
  const written = [...taken.written];
  const unnamed = [...taken.unnamed];
  const since = new Set(taken.brought?.since);
  const others = new Set(attached.stands);
  for (const sha256 of others) contents.delete(sha256);
  // What a copy was given is no turn's of its own.
  const own = spansOf(
    (revisions.get(session.id) ?? []).filter(
      ({ revision }) =>
        revision <= through &&
        (session.copied === null || revision !== FORK_REVISION),
    ),
  );
  for (const { revision, from, to, outputs } of own) {
    const theirs = [...turns].some((turn) => from <= turn && turn <= to);
    const maybeCopies = attached.unread !== null && attached.unread <= to;
    if (theirs) written.push({ ago: 0, revision, since: from });
    if (outputs === null) {
      const more = [...paths.values()]
        .flat()
        .some(({ why }) => why !== "earlier_thread");
      if (theirs || maybeCopies || more || unnamed.length > 0) {
        unnamed.push({
          ago: 0,
          revision: theirs || maybeCopies ? revision : null,
          since: from,
          within: [],
        });
      }
      continue;
    }
    for (const [sha256, turn] of attached.gone) {
      if (turn <= to && !others.has(sha256) && !contents.has(sha256)) {
        contents.set(
          sha256,
          attached.earlier.has(sha256) ? "earlier_thread" : "later_request",
        );
      }
    }
    for (const { path, sha256 } of outputs) {
      since.add(path);
      const moved = sha256 === null ? undefined : contents.get(sha256);
      const maybeCopy = maybeCopies && (sha256 === null || !others.has(sha256));
      const holds = paths.get(path) ?? [];
      const now = holdNow(paths, path);
      const copy = now?.why === "earlier_thread" ? now : undefined;
      const ended = () => [
        ...holds.filter((hold) => hold !== copy),
        ...(copy ? [{ ...copy, until: { turn: to, revision } }] : []),
      ];
      if (
        !theirs &&
        !maybeCopy &&
        moved === undefined &&
        (now === undefined || (copy !== undefined && sha256 !== null))
      ) {
        if (sha256 !== null) others.add(sha256);
        if (copy !== undefined) paths.set(path, ended());
        continue;
      }
      const was = moved ?? (maybeCopy ? undefined : now?.why);
      const why =
        !theirs && was !== undefined && ofNoRequest(was)
          ? was
          : "later_request";
      if (now === undefined || (copy !== undefined && why !== copy.why)) {
        paths.set(path, [...ended(), { why, since: from, revision }]);
      }
      if (sha256 !== null && !others.has(sha256) && moved === undefined) {
        contents.set(sha256, why);
      }
    }
  }
  return {
    everything: null,
    paths,
    copies: new Set(
      [...attached.earlier].filter((sha256) => !attached.stands.has(sha256)),
    ),
    contents,
    written,
    unnamed,
    brought: taken.brought && { ...taken.brought, since },
  };
}

/**
 * Where an output's object was written: how many copies ago, and by which
 * revision there. A copy keeps the path below the directory of its own first
 * checkpoint, so a copy's copy has two of them.
 */
function writtenAt(key: string): { ago: number; revision: number } | null {
  const path = key.split("/checkpoints/")[1]?.split("/") ?? [];
  let ago = 0;
  while (path[ago * 2 + 1] === "fork") ago += 1;
  const revision = Number(path[ago * 2]);
  return Number.isInteger(revision) ? { ago, revision } : null;
}

/**
 * Why the out/ file at the path is one of them; null when it is not. What is
 * in it, where known, tells best whether it is an earlier thread's.
 */
export function outputWithheld(
  held: HeldOutputs,
  path: string,
  {
    key,
    turn,
    sha256 = null,
  }: { key?: string; turn?: number; sha256?: string | null } = {},
): FilesWithheld | null {
  if (held.everything !== null) return held.everything;
  const before = (since: number) => turn !== undefined && since > turn;
  const at = key === undefined ? null : writtenAt(key);
  const wrote = at === null || at.ago > 0 ? 0 : at.revision;
  const there = held.paths
    .get(path)
    ?.find(({ why, since, revision, until }) => {
      if (why !== "earlier_thread") return !before(since);
      if (sha256 !== null) return false;
      if (at !== null) {
        return (
          revision <= wrote && (until === undefined || wrote < until.revision)
        );
      }
      return (
        !before(since) &&
        (until === undefined || (turn !== undefined && turn < until.turn))
      );
    });
  if (there !== undefined) return there.why;
  if (sha256 !== null && held.copies.has(sha256)) return "earlier_thread";
  const why = (ago: number) => (ago > 0 ? "copied_request" : "later_request");
  const by = held.written.find(
    ({ ago, revision }) => at?.ago === ago && at.revision === revision,
  );
  if (by !== undefined && !before(by.since)) return why(by.ago);
  for (const { ago, revision, since, within } of held.unnamed) {
    if (before(since)) continue;
    const took = within.every((paths) => paths.has(path));
    // Not recorded: what was there before the revision is not its.
    const its =
      at === null
        ? took
        : revision !== null &&
          (at.ago === ago ? at.revision >= revision : at.ago < ago && took);
    if (its) return why(ago);
  }
  const { brought } = held;
  if (brought === null) return null;
  const given =
    at === null
      ? !brought.since.has(path)
      : at.ago > brought.ago ||
        (at.ago === brought.ago && at.revision === FORK_REVISION);
  return given ? "source_emptied" : null;
}

type NewOrigin = {
  session_id: string;
  place: Place | null;
  scope: Origin["scope"];
  outputs?: number[] | null;
  /** The file, and what was in it. */
  file_id?: string | null;
  file_sha256?: string | null;
};

async function writeOrigins(
  db: Database,
  workspaceId: string,
  origins: readonly NewOrigin[],
): Promise<void> {
  if (origins.length === 0) return;
  const rows = origins.map(({ place, outputs, ...origin }) => {
    const [team_id, channel_id, ts] = place?.split("/") ?? [null, null, null];
    return { ...origin, team_id, channel_id, ts, outputs: outputs ?? null };
  });
  await db.execute(sql`
    INSERT INTO session_file_origins AS o (session_id, workspace_id, team_id,
      channel_id, ts, scope, outputs, file_id, file_sha256)
    SELECT DISTINCT r.session_id, ${workspaceId}::uuid, r.team_id,
      r.channel_id, r.ts, r.scope, r.outputs, r.file_id, r.file_sha256
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
      AS r(session_id uuid, team_id text, channel_id text, ts text, scope text,
        outputs int[], file_id text, file_sha256 text)
    ON CONFLICT ON CONSTRAINT session_file_origins_uniq DO UPDATE
      SET outputs = CASE WHEN o.outputs IS NULL OR EXCLUDED.outputs IS NULL
        THEN NULL
        ELSE ARRAY(SELECT DISTINCT unnest(o.outputs || EXCLUDED.outputs)
          ORDER BY 1) END`);
}

/** Keeps what was in files of earlier threads, whose rows were deleted. */
export const keepEarlierFiles = (
  db: Database,
  workspaceId: string,
  files: readonly { sessionId: string; sha256: string }[],
): Promise<void> =>
  writeOrigins(
    db,
    workspaceId,
    files.map(({ sessionId, sha256 }) => ({
      session_id: sessionId,
      place: null,
      scope: "sent",
      file_sha256: sha256,
    })),
  );

/**
 * The session as it is with no earlier thread hidden. One may be shown again,
 * so nothing is kept of that it is: what was in such a thread's files stays
 * where the session had them (`purgeMessageFiles`).
 */
const withNoneHidden = (session: SessionRequests): SessionRequests => ({
  ...session,
  uploads: session.uploads.map((one) => ({ ...one, hidden: false })),
  handed: session.handed && {
    ...session.handed,
    by: session.handed.by && withNoneHidden(session.handed.by),
  },
  copied: session.copied && {
    ...session.copied,
    from: session.copied.from && withNoneHidden(session.copied.from),
  },
});

/**
 * Keeps, for each session copied from this one or given work by it, what is
 * withheld there once a message this one was asked by is deleted, in Slack or
 * already. Before its content goes, and again on every try of that: what is
 * kept is only added to.
 */
export async function keepFileOrigins(
  db: Database,
  sessionId: string,
): Promise<void> {
  const next = rowsOf<{
    id: string;
    through: number | null;
    turn: number;
    told: boolean;
  }>(
    await db.execute(sql`
      SELECT n.*, EXISTS (SELECT 1 FROM session_file_origins o
        WHERE o.session_id = n.id::uuid AND o.scope = 'known') AS told
      FROM (
        SELECT s.id::text, s.forked_from_revision AS through, 0 AS turn
        ${fromSessions("s")} WHERE s.forked_from_session_id = ${sessionId}::uuid
        UNION ALL
        SELECT h.receiver_session_id::text, NULL, h.giver_turn_sequence
        FROM agent_handoffs h WHERE h.giver_session_id = ${sessionId}::uuid
          AND h.receiver_session_id IS NOT NULL) n`),
  );
  if (next.length === 0) return;
  const now = await requestsOf(db, sessionId);
  if (now === null || now.workspaceId === null) return;
  const { workspaceId } = now;
  const session = withNoneHidden(now);
  const revisions = await revisionsOf(db, session);
  const places = [null, ...placesIn(session)];
  for (const { id, through, turn, told } of next) {
    const taken =
      through === null
        ? null
        : takenBy(
            { ...session, id },
            new Map([[id, await firstOfCopy(db, id)]]),
          );
    const origins = places.flatMap((place): NewOrigin[] => {
      const deleted = (one: Place) => one === place;
      // What nobody knows is written once, as of no message.
      const says = (why: FilesWithheld | null) =>
        why !== null && (place === null || why !== "source_emptied");
      if (through === null) {
        const { all, turns } = judgeTurns(session, deleted, told);
        const scope =
          turns.has(turn) || says(all)
            ? "handed"
            : [...turns].some((later) => later > turn)
              ? "handed_later"
              : null;
        return scope === null ? [] : [{ session_id: id, place, scope }];
      }
      const held = heldOutputs(session, deleted, revisions, through, told);
      const outputs = taken?.flatMap((output, index) =>
        says(heldWhy(held, output)) ? [index] : [],
      );
      const none =
        outputs === undefined
          ? !says(held.everything) &&
            (place !== null || held.brought === null) &&
            !holdsPaths(held) &&
            held.unnamed.length === 0
          : outputs.length === 0;
      return none
        ? []
        : [
            {
              session_id: id,
              place,
              scope: "copied",
              outputs: held.everything === null ? (outputs ?? null) : null,
            },
          ];
    });
    await writeOrigins(db, workspaceId, [
      ...origins,
      ...(through === null ? [] : attachedTo(session, id, told)),
      { session_id: id, place: null, scope: "known" },
    ]);
  }
}

/** What was in the files of the session's messages, as a copy of it keeps it. */
const attachedTo = (
  session: SessionRequests,
  copy: string,
  told: boolean,
): NewOrigin[] => [
  ...session.origins
    .filter(({ sha256 }) => sha256 !== null)
    .map(({ place, scope, fileId, sha256 }) => ({
      session_id: copy,
      place,
      scope,
      file_id: fileId,
      file_sha256: sha256,
    })),
  ...placesIn(session).flatMap((place) => {
    const { all, messages } = judgeTurns(session, (one) => one === place, told);
    return session.uploads
      .filter(({ turn }) => all === "session_request" || messages.has(turn))
      .map(({ sha256 }) => ({
        session_id: copy,
        place,
        scope: "sent" as const,
        file_sha256: sha256,
      }));
  }),
];

const ofFile = sql`o.session_id = s.id AND o.scope = 'given'
  AND o.file_id = file.value->>'id'
  AND (o.team_id, o.channel_id, o.ts) = (p.team_id, p.channel_id, p.ts)`;

/**
 * The files attached to messages the session was asked by whose content is not
 * noted, each with those messages; `unread` where it is noted that it could
 * not be read.
 */
export async function unnotedFiles(
  db: Database,
  sessionId: string,
): Promise<ReadonlyMap<string, { places: Place[]; unread: boolean }>> {
  const asked = rowsOf<{ places: Place[] }>(
    await db.execute(sql`
      SELECT ${placesOfTurn()} AS places
      ${fromTurns("t")} WHERE t.session_id = ${sessionId}::uuid`),
  ).flatMap(({ places }) => places);
  if (asked.length === 0) return new Map();
  const keys = [...new Set(asked)].map((place) => place.split("/"));
  const files = new Map<string, { places: Place[]; unread: boolean }>();
  for (const { id, place, unread } of rowsOf<{
    id: string;
    place: Place;
    unread: boolean;
  }>(
    await db.execute(sql`
      SELECT DISTINCT file.value->>'id' AS id,
        ${placeOf(sql`p.team_id`, sql`p.channel_id`, sql`p.ts`)} AS place,
        EXISTS (SELECT 1 FROM session_file_origins o WHERE ${ofFile}
          AND o.file_sha256 = ${CONTENT_UNREAD}) AS unread
      ${fromSessions("s")}
      CROSS JOIN jsonb_array_elements(${JSON.stringify(keys)}::jsonb) k
      JOIN slack_post_authors p ON p.workspace_id = s.workspace_id
        AND p.team_id = k.value->>0 AND p.channel_id = k.value->>1
        AND p.ts = k.value->>2
      CROSS JOIN LATERAL jsonb_array_elements(p.files) file
      WHERE s.id = ${sessionId}::uuid
        AND NOT EXISTS (SELECT 1 FROM session_file_origins o WHERE ${ofFile}
          AND o.file_sha256 <> ${CONTENT_UNREAD})`),
  )) {
    const before = files.get(id);
    files.set(id, {
      places: [...(before?.places ?? []), place],
      unread: unread && before?.unread !== false,
    });
  }
  return files;
}

/**
 * Keeps what was in a file attached to messages the session was asked by, or
 * that it could not be read (null).
 */
export async function noteGiven(
  db: Database,
  sessionId: string,
  file: { id: string; sha256: string | null },
): Promise<void> {
  const places = (await unnotedFiles(db, sessionId)).get(file.id)?.places;
  if (places === undefined) return;
  const [session] = rowsOf<{ workspace_id: string }>(
    await db.execute(sql`
      SELECT s.workspace_id ${fromSessions("s")}
      WHERE s.id = ${sessionId}::uuid AND s.workspace_id IS NOT NULL`),
  );
  if (session === undefined) return;
  await writeOrigins(
    db,
    session.workspace_id,
    places.map((place) => ({
      session_id: sessionId,
      place,
      scope: "given",
      file_id: file.id,
      file_sha256: file.sha256 ?? CONTENT_UNREAD,
    })),
  );
}

const firstOfCopy = async (db: Database, sessionId: string) =>
  rowsOf<RevisionOfTurn>(
    await db.execute(sql`
      SELECT c.revision, NULL AS turn, c.changed_outputs AS outputs,
        c.changed_files AS files
      FROM checkpoints c WHERE c.session_id = ${sessionId}::uuid
        AND c.revision = ${FORK_REVISION}`),
  );
