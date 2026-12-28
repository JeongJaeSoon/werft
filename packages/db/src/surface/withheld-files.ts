import type { FilesWithheld } from "@werft-ai/contracts";
import {
  FORK_REVISION,
  type TurnRecord,
  type WithheldFiles,
  type WithheldFilesReader,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { fromSessions, fromTurns } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

// A session's files go with the requests they came of. A request is the Slack
// message a turn was asked by, or the one its reaction or proposal stood on;
// what a turn only read is none, so another person's message it read takes no
// file with it. Once a request is deleted, so is everything that may have come
// of it, for everyone; nothing is removed here.

/** How one turn goes on with another's request. */
export type TurnLink = {
  sequence: number;
  /** Whether its own request is known: a Slack message, the web or the API. */
  known: boolean;
  asked: number | null;
  prepended: number | null;
  takenAlongBy: number | null;
};

/**
 * The turns that came of the deleted ones: those that go on with one, those
 * that took one along, and those whose request nobody knows, after one. In a
 * session that does work another handed on, `handedLater` says that a later
 * request of the giver's was deleted, which any word it passed on may be of.
 */
export function turnsOfDeleted(
  turns: readonly TurnLink[],
  deleted: ReadonlySet<number>,
  handedLater = false,
): ReadonlySet<number> {
  const found = new Set(deleted);
  const took = new Map<number, number[]>();
  for (const { sequence, takenAlongBy } of turns) {
    if (takenAlongBy === null) continue;
    took.set(takenAlongBy, [...(took.get(takenAlongBy) ?? []), sequence]);
  }
  for (let before = -1; before !== found.size; ) {
    before = found.size;
    const first = handedLater ? 1 : Math.min(...found);
    for (const turn of turns) {
      const from = [
        turn.asked,
        turn.prepended,
        ...(took.get(turn.sequence) ?? []),
      ];
      if (
        from.some((one) => one !== null && found.has(one)) ||
        (!turn.known && turn.sequence > first)
      ) {
        found.add(turn.sequence);
      }
    }
  }
  return found;
}

/** A checkpoint of a session, in the order they were made. */
export type RevisionOfTurn = {
  revision: number;
  /** Null when it names no turn: any since the one before may be in it. */
  turn: number | null;
  /** `checkpoints.changed_outputs`. */
  outputs: readonly string[] | null;
};

/** A revision made while a turn of a deleted request may have worked. */
type Marked = RevisionOfTurn & { from: number };

export function revisionsOfTurns(
  revisions: readonly RevisionOfTurn[],
  withheld: ReadonlySet<number>,
): Marked[] {
  let last = 0;
  return revisions.flatMap((one) => {
    // One committed again onto the turn before is that turn's still.
    const from = Math.min(last + 1, one.turn ?? Number.POSITIVE_INFINITY);
    const to = one.turn ?? Number.POSITIVE_INFINITY;
    last = one.turn ?? last;
    return [...withheld].some((turn) => from <= turn && turn <= to)
      ? [{ ...one, from }]
      : [];
  });
}

/** A session, or one it was copied from, as its files are judged by it. */
type Level = {
  id: string;
  /** Everything in it, for the message that started it. */
  all: boolean;
  marked: readonly Marked[];
  /** The out/ paths the copy took from the next level; null: not recorded. */
  taken: readonly string[] | null;
};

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

/** Why the levels withhold the out/ path, the session's own first. */
export function outputWithheld(
  levels: readonly Level[],
  path: string,
  { key, turn }: { key?: string; turn?: number } = {},
): FilesWithheld | null {
  const at = key === undefined ? null : writtenAt(key);
  for (const [ago, level] of levels.entries()) {
    const why =
      ago > 0 ? "copied_request" : level.all ? "session_request" : null;
    if (level.all) return why;
    for (const { revision, from, outputs } of level.marked) {
      if (ago === 0 && turn !== undefined && from > turn) continue;
      const its =
        outputs !== null
          ? outputs.includes(path)
          : // Not recorded: what was there before the revision is not its.
            at === null ||
            at.ago < ago ||
            (at.ago === ago && at.revision >= revision);
      if (its) return why ?? "later_request";
    }
    if (level.taken !== null && !level.taken.includes(path)) return null;
  }
  return null;
}

/** Whether Slack, or an owner, deleted the message at the place. */
const deletedAt = (workspace: SQL, team: SQL, channel: SQL, ts: SQL) => sql`
  EXISTS (SELECT 1 FROM deleted_sources d
    WHERE d.workspace_id = ${workspace} AND d.team_id = ${team}
      AND d.channel_id = ${channel} AND d.ts = ${ts})`;

// The inputs turn `t` was asked by, among the sources it names: a message its
// tools read names one of another turn, or none.
const ownInputs = sql`(SELECT i.* FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(t.sources->'direct') = 'array'
      THEN t.sources->'direct' ELSE '[]'::jsonb END) k
  JOIN conversation_inputs i ON i.id = (k.value->>'input_id')::uuid
  WHERE i.turn_id = t.id OR (i.turn_id IS NULL AND t.slack_message IS NULL))`;

const deletedTurns = async (db: Database, sessionId: string) =>
  rowsOf<{ sequence: number }>(
    await db.execute(sql`
      SELECT t.sequence ${fromTurns("t")} JOIN sessions s ON s.id = t.session_id
      WHERE t.session_id = ${sessionId}::uuid AND (${deletedAt(
        sql`s.workspace_id`,
        sql`t.slack_message->>'team_id'`,
        sql`t.slack_message->>'channel_id'`,
        sql`t.slack_message->>'ts'`,
      )} OR EXISTS (SELECT 1 FROM ${ownInputs} i WHERE ${deletedAt(
        sql`i.workspace_id`,
        sql`i.slack_team_id`,
        sql`i.slack_channel_id`,
        sql`i.slack_ts`,
      )}))`),
  ).map(({ sequence }) => sequence);

const linksOf = async (db: Database, sessionId: string) =>
  rowsOf<TurnLink>(
    await db.execute(sql`
      SELECT t.sequence, t.asked_sequence AS asked,
        t.taken_along_by AS "takenAlongBy",
        CASE WHEN t.prepend_skip_reason IS NULL
          OR t.prepend_skip_reason IN ('continuation', 'retry')
          THEN t.prepended_turn END AS prepended,
        (t.slack_message IS NOT NULL OR t.asked_sequence IS NOT NULL
          OR coalesce(t.channel IN ('web', 'api'), false)
          OR EXISTS (SELECT 1 FROM ${ownInputs} i)) AS known
      ${fromTurns("t")} WHERE t.session_id = ${sessionId}::uuid
      ORDER BY t.sequence`),
  );

const revisionsOf = async (db: Database, sessionId: string) =>
  rowsOf<RevisionOfTurn>(
    await db.execute(sql`
      SELECT c.revision, t.sequence AS turn, c.changed_outputs AS outputs
      FROM checkpoints c LEFT JOIN turns t ON t.id = c.turn_id
      WHERE c.session_id = ${sessionId}::uuid ORDER BY c.revision`),
  );

type Judged = {
  all: boolean;
  turns: ReadonlySet<number>;
  copiedFrom: { id: string; revision: number } | null;
};

/** The session's own requests, and for handed work those of who gave it. */
async function judge(db: Database, sessionId: string): Promise<Judged | null> {
  const [session] = rowsOf<{
    source_id: string | null;
    source_revision: number | null;
    emptied: boolean;
    giver_id: string | null;
    giver_turn: number | null;
    call_deleted: boolean;
  }>(
    await db.execute(sql`
      SELECT s.forked_from_session_id AS source_id,
        s.forked_from_revision AS source_revision,
        (s.source_deleted_at IS NOT NULL AND EXISTS (
          SELECT 1 FROM session_cleanups c
          WHERE c.session_id = s.id AND c.state = 'purged')) AS emptied,
        h.giver_session_id AS giver_id, h.giver_turn_sequence AS giver_turn,
        coalesce(${deletedAt(
          sql`h.workspace_id`,
          sql`tp.slack_team_id`,
          sql`tp.slack_channel_id`,
          sql`h.giver_source_ts`,
        )}, false) AS call_deleted
      ${fromSessions("s")}
      LEFT JOIN agent_handoffs h ON h.receiver_session_id = s.id
      LEFT JOIN conversation_topics tp ON tp.id = h.giver_topic_id
      WHERE s.id = ${sessionId}::uuid`),
  );
  if (session === undefined) return null;
  const { source_id, source_revision, giver_id, giver_turn } = session;
  const giver = giver_id === null ? null : await judge(db, giver_id);
  const given = giver_turn ?? 0;
  const copiedFrom =
    source_id === null || source_revision === null
      ? null
      : { id: source_id, revision: source_revision };
  // One emptied keeps no word of which request was deleted.
  if (
    session.emptied ||
    session.call_deleted ||
    giver?.all ||
    giver?.turns.has(given)
  ) {
    return { all: true, turns: new Set(), copiedFrom };
  }
  const deleted = new Set(await deletedTurns(db, sessionId));
  const later = [...(giver?.turns ?? [])].some((turn) => turn > given);
  const turns =
    deleted.size === 0 && !later
      ? deleted
      : turnsOfDeleted(await linksOf(db, sessionId), deleted, later);
  return { all: deleted.has(1), turns, copiedFrom };
}

/** The session and those it was copied from, as far as any withholds a file. */
async function levelsOf(
  db: Database,
  sessionId: string,
): Promise<{ levels: Level[]; turns: ReadonlySet<number> }> {
  const levels: Level[] = [];
  const own = await judge(db, sessionId);
  let at = own && { ...own, id: sessionId, through: Number.POSITIVE_INFINITY };
  while (at !== null) {
    const { all, turns, copiedFrom, id, through } = at;
    const revisions =
      turns.size === 0 && copiedFrom === null ? [] : await revisionsOf(db, id);
    const first = revisions.find(({ revision }) => revision === FORK_REVISION);
    levels.push({
      id,
      all,
      // What a copy was given is no turn's of its own.
      marked: revisionsOfTurns(
        revisions.filter(
          (one) =>
            one.revision <= through && (copiedFrom === null || one !== first),
        ),
        turns,
      ),
      taken: copiedFrom === null ? [] : (first?.outputs ?? null),
    });
    if (all || copiedFrom === null) break;
    const source = await judge(db, copiedFrom.id);
    at = source && { ...source, ...copiedFrom, through: copiedFrom.revision };
  }
  return { levels, turns: own?.turns ?? new Set() };
}

/** Whether a message or an answer of the turns has a file; null: of any. */
async function turnsHaveFiles(
  db: Database,
  sessionId: string,
  turns: ReadonlySet<number> | null,
): Promise<boolean> {
  const among = (sequence: SQL) =>
    turns === null
      ? sql``
      : sql`AND ${sequence} = ANY(${`{${[...turns].join(",")}}`}::int[])`;
  const [row] = rowsOf<{ any: boolean }>(
    await db.execute(sql`
      SELECT EXISTS (SELECT 1 FROM message_files m
          WHERE m.session_id = ${sessionId}::uuid ${among(sql`m.turn_sequence`)})
        OR EXISTS (SELECT 1 FROM session_sent_files f
          WHERE f.session_id = ${sessionId}::uuid ${among(sql`f.turn_sequence`)})
        AS any`),
  );
  return row?.any === true;
}

export async function withheldFilesOf(
  db: Database,
  sessionId: string,
): Promise<WithheldFiles> {
  const { levels, turns } = await levelsOf(db, sessionId);
  const all = levels[0]?.all === true;
  const has =
    (all || turns.size > 0) &&
    (await turnsHaveFiles(db, sessionId, all ? null : turns));
  return {
    ofTurns: !has ? null : all ? "session_request" : "later_request",
    turn: (sequence) => all || turns.has(sequence),
    output: (path, of) => outputWithheld(levels, path, of),
  };
}

/** Whether a turn's own files stand: those of its message and of its answer. */
export async function standingTurns(
  db: Database,
  sessionId: string,
): Promise<(sequence: SQL) => SQL> {
  const own = await judge(db, sessionId);
  if (own?.all) return () => sql`false`;
  const turns = `{${[...(own?.turns ?? [])].join(",")}}`;
  return (sequence) => sql`${sequence} <> ALL(${turns}::int[])`;
}

/** The turns without the files, and their names, that nobody is given. */
export async function withoutWithheldFiles<T extends TurnRecord>(
  db: Database,
  sessionId: string,
  records: T[],
): Promise<T[]> {
  if (
    records.every(
      (turn) =>
        !turn.files &&
        !turn.unread_files &&
        !turn.sent_files &&
        !turn.unsent_files,
    )
  ) {
    return records;
  }
  const withheld = await withheldFilesOf(db, sessionId);
  return records.map((record) => {
    const turn = Number(record.turn_id);
    const shown = { ...record };
    if (withheld.turn(turn)) {
      delete shown.files;
      delete shown.unread_files;
    }
    const given = ({ path }: { path: string }) =>
      !withheld.turn(turn) && withheld.output(path, { turn }) === null;
    const sent = record.sent_files?.filter(given) ?? [];
    const unsent = record.unsent_files?.filter(given) ?? [];
    if (sent.length > 0) shown.sent_files = sent;
    else delete shown.sent_files;
    if (unsent.length > 0) shown.unsent_files = unsent;
    else delete shown.unsent_files;
    return shown;
  });
}

/** Achievements without the names of the files that nobody is given. */
export async function withoutWithheldNames<
  T extends { session_id: string; evidence_kind: string; title: string | null },
>(db: Database, items: readonly T[]): Promise<T[]> {
  const judged = new Map<string, WithheldFiles>();
  for (const { session_id, evidence_kind } of items) {
    if (evidence_kind !== "out_file" || judged.has(session_id)) continue;
    judged.set(session_id, await withheldFilesOf(db, session_id));
  }
  return items.map((item) =>
    item.evidence_kind === "out_file" &&
    item.title !== null &&
    judged.get(item.session_id)?.output(item.title)
      ? { ...item, title: null }
      : item,
  );
}

export const createWithheldFilesReader = (
  db: Database,
): WithheldFilesReader => ({
  withheldFiles: (sessionId) => withheldFilesOf(db, sessionId),
});

/**
 * What of the session's checkpoint history names no file: a revision that may
 * be a deleted request's, and in the others each path one of those changed.
 * Where one of those names not all it changed, no other names any.
 */
export async function withheldChanges(
  db: Database,
  sessionId: string,
): Promise<(revision: number, path: string) => boolean> {
  const { levels } = await levelsOf(db, sessionId);
  const own = new Set(levels[0]?.marked.map(({ revision }) => revision));
  if (levels[0]?.all) return () => true;
  const paths = new Set<string>();
  for (const { id, all, marked } of levels) {
    if (!all && marked.length === 0) continue;
    const of = all
      ? sql``
      : sql`AND c.revision = ANY(${`{${marked.map(({ revision }) => revision).join(",")}}`}::int[])`;
    const rows = rowsOf<{ named: boolean; paths: string[] }>(
      await db.execute(sql`
        SELECT c.changed_files IS NOT NULL AND c.changed_files = count(f.path)
            AS named,
          array_remove(array_agg(f.path) || array_agg(f.previous_path), NULL)
            AS paths
        FROM checkpoints c LEFT JOIN checkpoint_file_changes f
          ON f.session_id = c.session_id AND f.revision = c.revision
        WHERE c.session_id = ${id}::uuid ${of}
        GROUP BY c.revision, c.changed_files`),
    );
    if (rows.length === 0 || rows.some(({ named }) => !named)) {
      return () => true;
    }
    for (const path of rows.flatMap((row) => row.paths)) paths.add(path);
  }
  return (revision, path) => own.has(revision) || paths.has(path);
}
