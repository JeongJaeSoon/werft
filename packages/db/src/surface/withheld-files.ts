import {
  eventToolCall,
  type FilesWithheld,
  type SaveBlock,
  type SessionEventPayload,
  type SseEvent,
  saidOfWithheld,
  unrestoredPathsOf,
} from "@werft-ai/contracts";
import {
  FORK_REVISION,
  type TurnRecord,
  type WithheldFiles,
  type WithheldFilesReader,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { withheldEventPayload } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  type Deleted,
  deletedIn,
  type HeldOutputs,
  heldOutputs,
  type JudgedTurns,
  judgeTurns,
  outputWithheld,
  type Revisions,
  requestsOf,
  revisionsOf,
  revisionsOfTurns,
  type SessionRequests,
} from "./file-origins.ts";

// A session's files go with the requests they came of (file-origins.ts). Once
// a request is deleted, so is everything that may have come of it, for
// everyone; nothing is removed here.

const array = (values: Iterable<string | number>, of: "int" | "text") =>
  sql`ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify([...values])}::jsonb)::${sql.raw(of)})`;

type Judged = {
  session: SessionRequests;
  deleted: Deleted;
  revisions: Revisions;
  own: JudgedTurns;
  held: HeldOutputs;
};

const whyOfTurn = (own: JudgedTurns, turn: number): FilesWithheld | null =>
  own.all ? "session_request" : own.turns.has(turn) ? "later_request" : null;

/** Null when no file of the session is withheld, as of most. */
async function judged(db: Database, sessionId: string): Promise<Judged | null> {
  const session = await requestsOf(db, sessionId);
  if (session === null) return null;
  const deleted = await deletedIn(db, session);
  const own = judgeTurns(session, deleted);
  if (own.turns.size === 0 && !own.all && session.copied === null) return null;
  const revisions = await revisionsOf(db, session);
  const held = heldOutputs(session, deleted, revisions);
  return { session, deleted, revisions, own, held };
}

/** Of a session's checkpoints, the changed files nobody is told the name of. */
type ChangesHeld = {
  held(path: string): FilesWithheld | null;
  /** Why some are; empty when none is. */
  why: readonly FilesWithheld[];
};

/**
 * A revision that may be a deleted request's names no file, and in the others
 * each path one of those changed is left out, and what it was renamed to
 * since. Where one of those names not all it changed, no other names any.
 */
async function changesHeld(
  db: Database,
  { session, deleted, revisions, own: ownTurns, held }: Judged,
): Promise<ChangesHeld> {
  const named = (revisions.get(session.id) ?? []).some(
    ({ files }) => (files ?? 0) > 0,
  );
  const every = (why: FilesWithheld): ChangesHeld => ({
    held: () => why,
    why: named ? [why] : [],
  });
  if (ownTurns.all) return every("session_request");
  const paths = new Map<string, FilesWithheld>();
  const chain: string[] = [];
  let through = Number.POSITIVE_INFINITY;
  let told = false;
  let at: SessionRequests | null = session;
  while (at !== null) {
    const { id, copied, origins }: SessionRequests = at;
    const why = id === session.id ? "later_request" : "copied_request";
    // What it was copied from has no list of them any more.
    if (
      origins.some(
        ({ scope, place }) =>
          scope === "copied" && (place === null || deleted(place)),
      )
    ) {
      return every("copied_request");
    }
    const { all, turns } = judgeTurns(at, deleted, told);
    const upTo = through;
    const made = (revisions.get(id) ?? []).filter(
      ({ revision }) =>
        revision <= upTo && (copied === null || revision !== FORK_REVISION),
    );
    const marked = all ? made : revisionsOfTurns(made, turns);
    if (all && marked.length === 0) return every(why);
    chain.unshift(id);
    if (marked.length > 0) {
      const rows = rowsOf<{ named: boolean; paths: string[] }>(
        await db.execute(sql`
          SELECT c.changed_files IS NOT NULL
              AND c.changed_files = count(f.path) AS named,
            array_remove(array_agg(f.path) || array_agg(f.previous_path), NULL)
              AS paths
          FROM checkpoints c LEFT JOIN checkpoint_file_changes f
            ON f.session_id = c.session_id AND f.revision = c.revision
          WHERE c.session_id = ${id}::uuid AND c.revision = ANY(${array(
            marked.map(({ revision }) => revision),
            "int",
          )})
          GROUP BY c.revision, c.changed_files`),
      );
      if (rows.some((row) => !row.named)) return every(why);
      for (const path of rows.flatMap((row) => row.paths)) {
        if (!paths.has(path)) paths.set(path, why);
      }
    }
    if (all || copied === null) break;
    told = origins.some(({ scope }) => scope === "known");
    through = copied.through;
    at = copied.from;
  }
  if (paths.size > 0) {
    const renamed = rowsOf<{ path: string; previous: string }>(
      await db.execute(sql`
        SELECT f.path, f.previous_path AS previous
        FROM checkpoint_file_changes f
        WHERE f.session_id::text = ANY(${array(chain, "text")})
          AND f.previous_path IS NOT NULL
        ORDER BY array_position(${array(chain, "text")}, f.session_id::text),
          f.revision, f.position`),
    );
    for (const { path, previous } of renamed) {
      const why = paths.get(previous);
      if (why !== undefined && !paths.has(path)) paths.set(path, why);
    }
  }
  const whyOf = (path: string) => paths.get(path) ?? outputWithheld(held, path);
  const listed =
    paths.size + held.paths.size + held.unnamed.length === 0
      ? []
      : rowsOf<{ path: string }>(
          await db.execute(sql`
            SELECT DISTINCT p.path FROM checkpoint_file_changes f
            CROSS JOIN LATERAL (VALUES (f.path), (f.previous_path)) p(path)
            WHERE f.session_id = ${session.id}::uuid AND p.path IS NOT NULL
              AND (p.path LIKE 'out/%'
                OR p.path = ANY(${array(paths.keys(), "text")}))`),
        );
  return {
    held: whyOf,
    why: listed.flatMap(({ path }) => whyOf(path) ?? []),
  };
}

/** Why files of its messages and its answers are; empty when none is. */
async function whyOfTurns(
  db: Database,
  found: Judged,
): Promise<FilesWithheld[]> {
  const { session, own, held } = found;
  const rows = rowsOf<{ turn: number; path: string | null }>(
    await db.execute(sql`
      SELECT DISTINCT m.turn_sequence AS turn, NULL AS path FROM message_files m
      WHERE m.session_id = ${session.id}::uuid AND m.turn_sequence IS NOT NULL
      UNION SELECT f.turn_sequence, f.path FROM session_sent_files f
      WHERE f.session_id = ${session.id}::uuid`),
  );
  return rows.flatMap(
    ({ turn, path }) =>
      whyOfTurn(own, turn) ??
      (path === null ? null : outputWithheld(held, path, { turn })) ??
      [],
  );
}

type Answer = Pick<WithheldFiles, "turn" | "output">;
const NONE: Answer = { turn: () => null, output: () => null };
const answerOf = (found: Judged | null): Answer =>
  found === null
    ? NONE
    : {
        turn: (sequence) => whyOfTurn(found.own, sequence),
        output: (path, of) => outputWithheld(found.held, path, of),
      };

/** The judgment without why names are left out, which few have to say. */
export const withheldOf = async (
  db: Database,
  sessionId: string,
): Promise<Answer> => answerOf(await judged(db, sessionId));

export const createWithheldFilesReader = (
  db: Database,
): WithheldFilesReader => ({
  async withheldFiles(sessionId) {
    const found = await judged(db, sessionId);
    const why =
      found === null
        ? []
        : [
            ...(await whyOfTurns(db, found)),
            ...(await changesHeld(db, found)).why,
          ];
    return { ...answerOf(found), unnamed: [...new Set(why)] };
  },
});

const judgedTurnsOf = async (
  db: Database,
  sessionId: string,
): Promise<JudgedTurns> => {
  const session = await requestsOf(db, sessionId);
  return session === null
    ? { all: false, turns: new Set() }
    : judgeTurns(session, await deletedIn(db, session));
};

/** Whether a turn's own files stand: those of its message and of its answer. */
export async function standingTurns(
  db: Database,
  sessionId: string,
): Promise<(sequence: SQL) => SQL> {
  const { all, turns } = await judgedTurnsOf(db, sessionId);
  if (all) return () => sql`false`;
  return (sequence) => sql`${sequence} <> ALL(${array(turns, "int")})`;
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
  const withheld = await withheldOf(db, sessionId);
  return records.map((record) => {
    const turn = Number(record.turn_id);
    const shown = { ...record };
    const own = withheld.turn(turn);
    const why: FilesWithheld[] = [];
    if (own !== null && (record.files || record.unread_files)) {
      why.push(own);
      delete shown.files;
      delete shown.unread_files;
    }
    const given = ({ path }: { path: string }) => {
      const reason = own ?? withheld.output(path, { turn });
      if (reason !== null) why.push(reason);
      return reason === null;
    };
    const sent = record.sent_files?.filter(given) ?? [];
    const unsent = record.unsent_files?.filter(given) ?? [];
    if (sent.length > 0) shown.sent_files = sent;
    else delete shown.sent_files;
    if (unsent.length > 0) shown.unsent_files = unsent;
    else delete shown.unsent_files;
    const reason = saidOfWithheld(why);
    if (reason !== null) shown.files_withheld = reason;
    return shown;
  });
}

/** Achievements without the names of the files that nobody is given. */
export async function withoutWithheldNames<
  T extends { session_id: string; evidence_kind: string; title: string | null },
>(db: Database, items: readonly T[]): Promise<T[]> {
  const files = new Map<string, Answer>();
  for (const { session_id, evidence_kind } of items) {
    if (evidence_kind !== "out_file" || files.has(session_id)) continue;
    files.set(session_id, await withheldOf(db, session_id));
  }
  return items.map((item) =>
    item.evidence_kind === "out_file" &&
    item.title !== null &&
    files.get(item.session_id)?.output(item.title)
      ? { ...item, title: null }
      : item,
  );
}

/** What of the session's checkpoint history names no file (`changesHeld`). */
export async function withheldChanges(
  db: Database,
  sessionId: string,
): Promise<ChangesHeld["held"]> {
  const found = await judged(db, sessionId);
  return found === null ? () => null : (await changesHeld(db, found)).held;
}

/**
 * The cause as people are told it. No checkpoint has the file it names, so
 * any request of the session may have made it: one deleted takes the name.
 */
export async function saveBlockTold<T extends SaveBlock | null>(
  db: Database,
  sessionId: string,
  block: T,
): Promise<T> {
  if (block === null || block.path === null) return block;
  const found = await judged(db, sessionId);
  if (found === null) return block;
  const { own } = found;
  return own.all ||
    own.turns.size > 0 ||
    (await changesHeld(db, found)).held(block.path) !== null
    ? { ...block, path: null }
    : block;
}

/** An event with nothing its tools were told or said, null if it had none. */
function withoutToolWords({ event, data }: SseEvent): object | null {
  const shown = data.data as Record<string, unknown>;
  if (event === "system") {
    return unrestoredPathsOf(shown) === null ? null : { ...shown, paths: [] };
  }
  if (
    event !== "assistant" &&
    event !== "tool_use" &&
    event !== "tool_result"
  ) {
    return null;
  }
  const kept = withheldEventPayload({
    event,
    data: shown,
  } as SessionEventPayload).data as object;
  if (event === "tool_result") return kept;
  // What the agent said beside the call stays; a subagent told only the agent.
  const { parent_tool_use_id: subagent, text, after_turn } = shown;
  if (event === "assistant" && !eventToolCall(shown) && !subagent) return null;
  return {
    ...kept,
    ...(subagent || text === undefined ? {} : { text }),
    ...(after_turn === undefined ? {} : { after_turn }),
  };
}

/** The events without what the tools of turns whose files go were told or said. */
export async function withoutWithheldCalls(
  db: Database,
  sessionId: string,
  items: SseEvent[],
): Promise<SseEvent[]> {
  const bare = new Map(
    items.flatMap((item) => {
      const data = withoutToolWords(item);
      return data === null ? [] : [[item, data] as const];
    }),
  );
  if (bare.size === 0) return items;
  const own = await judgedTurnsOf(db, sessionId);
  if (!own.all && own.turns.size === 0) return items;
  return items.map((item) => {
    const why = whyOfTurn(own, Number(item.data.turn_id));
    if (why === null || !bare.has(item)) return item;
    const data = { ...item.data, files_withheld: why, data: bare.get(item) };
    return { ...item, data } as SseEvent;
  });
}
