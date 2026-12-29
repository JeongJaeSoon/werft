import type { FilesWithheld } from "@werft-ai/contracts";
import { type ChangedOutput, FORK_REVISION } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { fromSessions, fromTurns } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import type { FILE_ORIGIN_SCOPES } from "./schema-file-origins.ts";

// Which request each of a session's files came of, and so what goes once one
// is deleted. A request is every Slack message a turn was asked by: its own,
// those taken together with it, the one a reaction is on, the one an answer
// goes on. What a tool read is none, so another person's message it read
// takes no file with it. What was asked is read from the rows, and what is
// deleted is given to the judgment: `keepFileOrigins` asks it of each message
// in turn, and writes down what it would say of the sessions that go on from
// one whose rows are about to go.

/** A Slack message's place in the workspace, as one name. */
type Place = string;
export type Deleted = (place: Place) => boolean;

/** How one turn goes on with another's request. */
export type TurnLink = {
  sequence: number;
  /** Whether its own request is known: a Slack message, the web or the API. */
  known: boolean;
  asked: number | null;
  prepended: number | null;
  takenAlongBy: number | null;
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
};

/** What a session was asked, and what those it goes on from were. */
export type SessionRequests = {
  id: string;
  workspaceId: string | null;
  turns: readonly (TurnLink & { places: readonly Place[] })[];
  /** Purged after a message of its was deleted; which one, nobody knows. */
  emptied: boolean;
  /** Kept of the session it came from (`session_file_origins`). */
  origins: readonly Origin[];
  handed: {
    by: SessionRequests | null;
    turn: number;
    place: Place | null;
  } | null;
  copied: { from: SessionRequests | null; through: number } | null;
};

const placeOf = (team: SQL, channel: SQL, ts: SQL) =>
  sql`${team} || '/' || ${channel} || '/' || ${ts}`;

// The direct keys of turn `t`, each with the input it names. One a tool read
// is listed as inherited too (source-sets.ts), and asks for nothing unless it
// came in as the turn's own input. A row from before the two were told apart
// says of none that it was read.
const directKeys = sql`jsonb_array_elements(
    CASE WHEN jsonb_typeof(t.sources->'direct') = 'array'
      THEN t.sources->'direct' ELSE '[]'::jsonb END) k
  CROSS JOIN LATERAL (SELECT coalesce(t.sources->'inherited'
    @> jsonb_build_array(k.value), false) AS read) was
  LEFT JOIN conversation_inputs i ON i.id = (k.value->>'input_id')::uuid`;
const askedByKey = sql`(NOT was.read OR i.turn_id = t.id)`;

const turnsOf = async (db: Database, sessionId: string) =>
  rowsOf<SessionRequests["turns"][number]>(
    await db.execute(sql`
      SELECT t.sequence, t.asked_sequence AS asked,
        t.taken_along_by AS "takenAlongBy",
        CASE WHEN t.prepend_skip_reason IS NULL
          OR t.prepend_skip_reason IN ('continuation', 'retry')
          THEN t.prepended_turn END AS prepended,
        (t.slack_message IS NOT NULL OR t.asked_sequence IS NOT NULL
          OR coalesce(t.channel IN ('web', 'api'), false)
          OR EXISTS (SELECT 1 FROM ${directKeys} WHERE i.turn_id = t.id
            OR (NOT was.read AND i.id IS NOT NULL AND i.turn_id IS NULL
              AND t.slack_message IS NULL))) AS known,
        array_remove(ARRAY(
          SELECT ${placeOf(
            sql`(t.slack_message->>'team_id')`,
            sql`(t.slack_message->>'channel_id')`,
            sql`(t.slack_message->>'ts')`,
          )}
          UNION SELECT ${placeOf(
            sql`(k.value->>'team_id')`,
            sql`(k.value->>'channel_id')`,
            sql`(k.value->>'ts')`,
          )} FROM ${directKeys} WHERE ${askedByKey}
          UNION SELECT ${placeOf(
            sql`i.slack_team_id`,
            sql`i.slack_channel_id`,
            sql`i.slack_ts`,
          )} FROM ${directKeys} WHERE ${askedByKey}), NULL) AS places
      ${fromTurns("t")} WHERE t.session_id = ${sessionId}::uuid
      ORDER BY t.sequence`),
  );

const originsOf = async (db: Database, sessionId: string) =>
  rowsOf<Origin>(
    await db.execute(sql`
      SELECT ${placeOf(sql`o.team_id`, sql`o.channel_id`, sql`o.ts`)} AS place,
        o.scope, o.outputs
      FROM session_file_origins o WHERE o.session_id = ${sessionId}::uuid`),
  );

export async function requestsOf(
  db: Database,
  sessionId: string,
): Promise<SessionRequests | null> {
  const [session] = rowsOf<{
    workspace_id: string | null;
    source_id: string | null;
    source_revision: number | null;
    emptied: boolean;
    handed: boolean;
    giver_id: string | null;
    giver_turn: number | null;
    giver_place: Place | null;
  }>(
    await db.execute(sql`
      SELECT s.workspace_id, s.forked_from_session_id AS source_id,
        s.forked_from_revision AS source_revision,
        (s.source_deleted_at IS NOT NULL AND EXISTS (
          SELECT 1 FROM session_cleanups c
          WHERE c.session_id = s.id AND c.state = 'purged')) AS emptied,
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
      WHERE s.id = ${sessionId}::uuid`),
  );
  if (session === undefined) return null;
  const { source_id, source_revision, giver_id } = session;
  return {
    id: sessionId,
    workspaceId: session.workspace_id,
    turns: await turnsOf(db, sessionId),
    emptied: session.emptied,
    origins: await originsOf(db, sessionId),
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
function placesIn(session: SessionRequests | null): Place[] {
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

/** Which of them Slack, or an owner, deleted. */
export async function deletedIn(
  db: Database,
  session: SessionRequests,
): Promise<Deleted> {
  const places = placesIn(session).map((place) => place.split("/"));
  if (places.length === 0 || session.workspaceId === null) return () => false;
  const deleted = new Set(
    rowsOf<{ place: Place }>(
      await db.execute(sql`
        SELECT ${placeOf(sql`d.team_id`, sql`d.channel_id`, sql`d.ts`)} AS place
        FROM jsonb_array_elements(${JSON.stringify(places)}::jsonb) p
        JOIN deleted_sources d ON d.workspace_id = ${session.workspaceId}::uuid
          AND d.team_id = p.value->>0 AND d.channel_id = p.value->>1
          AND d.ts = p.value->>2`),
    ).map(({ place }) => place),
  );
  return (place) => deleted.has(place);
}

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
  if (found.size === 0 && !handedLater) return found;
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

export type JudgedTurns = {
  /** Every file of the session, for the message that started it. */
  all: boolean;
  turns: ReadonlySet<number>;
};

const kept = (session: SessionRequests, deleted: Deleted) =>
  session.origins.filter(({ place }) => place === null || deleted(place));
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
      : judgeTurns(handed.by, deleted, knownHere(session));
  const given = handed?.turn ?? 0;
  if (
    (session.emptied && !told) ||
    scopes.has("handed") ||
    (handed?.place != null && deleted(handed.place)) ||
    giver?.all ||
    giver?.turns.has(given)
  ) {
    return { all: true, turns: new Set() };
  }
  const own = session.turns.filter(({ places }) => places.some(deleted));
  const turns = turnsOfDeleted(
    session.turns,
    new Set(own.map(({ sequence }) => sequence)),
    scopes.has("handed_later") ||
      [...(giver?.turns ?? [])].some((turn) => turn > given),
  );
  return { all: turns.has(1), turns };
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
  for (const { session_id, ...revision } of rowsOf<
    RevisionOfTurn & { session_id: string }
  >(
    await db.execute(sql`
      SELECT c.session_id::text, c.revision, t.sequence AS turn,
        c.changed_outputs AS outputs, c.changed_files AS files
      FROM checkpoints c LEFT JOIN turns t ON t.id = c.turn_id
      WHERE c.session_id = ANY(${`{${ids.join(",")}}`}::uuid[])
      ORDER BY c.revision`),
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

/** The out/ files a deleted request made, as `heldOutputs` finds them. */
export type HeldOutputs = {
  /** Why every file is. */
  everything: FilesWithheld | null;
  /** The paths, with the first turn that may have written what is there. */
  paths: ReadonlyMap<string, { why: FilesWithheld; since: number }>;
  /** What was in them, which stays theirs under any other name. */
  contents: ReadonlySet<string>;
  /** The revisions that wrote them. */
  written: readonly { ago: number; revision: number; since: number }[];
  unnamed: readonly Unnamed[];
};

const NO_OUTPUTS: HeldOutputs = {
  everything: null,
  paths: new Map(),
  contents: new Set(),
  written: [],
  unnamed: [],
};
const everything = (why: FilesWithheld): HeldOutputs => ({
  ...NO_OUTPUTS,
  everything: why,
});

const heldAt = (held: HeldOutputs, { path, sha256 }: ChangedOutput): boolean =>
  held.everything !== null ||
  held.paths.has(path) ||
  (sha256 !== null && held.contents.has(sha256)) ||
  held.unnamed.some(({ within }) => within.every((took) => took.has(path)));

/** The first checkpoint of a copy, which holds what it was copied with. */
const takenBy = (session: SessionRequests, revisions: Revisions) =>
  revisions.get(session.id)?.find(({ revision }) => revision === FORK_REVISION)
    ?.outputs ?? null;

/** What a copy was given of files a deleted request made. */
function takenOf(
  session: SessionRequests,
  deleted: Deleted,
  revisions: Revisions,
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
          knownHere(session),
        );
  const origins = kept(session, deleted).filter(
    ({ scope }) => scope === "copied",
  );
  const every =
    from.everything !== null || origins.some(({ outputs }) => outputs === null);
  const taken = takenBy(session, revisions);
  const written = from.written.map((one) => ({
    ...one,
    ago: one.ago + 1,
    since: 0,
  }));
  const at = { why: "copied_request", since: 0 } as const;
  if (taken === null) {
    // Nothing says what it took.
    return every
      ? everything("copied_request")
      : {
          ...from,
          paths: new Map([...from.paths].map(([path]) => [path, at])),
          written,
          unnamed: from.unnamed.map((one) => ({
            ...one,
            ago: one.ago + 1,
            since: 0,
          })),
        };
  }
  const places = new Set(origins.flatMap(({ outputs }) => outputs ?? []));
  const sure = { ...from, unnamed: [] };
  const gone = taken.filter(
    (output, index) => every || places.has(index) || heldAt(sure, output),
  );
  const stands = new Set(
    taken
      .filter((output) => !gone.includes(output))
      .map(({ sha256 }) => sha256),
  );
  return {
    everything: null,
    paths: new Map(gone.map(({ path }) => [path, at])),
    contents: new Set(
      gone.flatMap(({ sha256 }) =>
        sha256 === null || stands.has(sha256) ? [] : [sha256],
      ),
    ),
    written,
    unnamed: from.unnamed.map((one) => ({
      ...one,
      ago: one.ago + 1,
      since: 0,
      within: [...one.within, new Set(taken.map(({ path }) => path))],
    })),
  };
}

/**
 * The out/ files that go with deleted requests, as the session's checkpoints
 * have them up to `through`: what one of theirs wrote, wherever a later one
 * moved it, and what is at a path once it held that. What another request
 * had written before stays that one's.
 */
export function heldOutputs(
  session: SessionRequests,
  deleted: Deleted,
  revisions: Revisions,
  through = Number.POSITIVE_INFINITY,
  told = false,
): HeldOutputs {
  const { all, turns } = judgeTurns(session, deleted, told);
  if (all) return everything("session_request");
  const taken = takenOf(session, deleted, revisions);
  if (taken.everything !== null) return taken;
  const paths = new Map(taken.paths);
  const contents = new Set(taken.contents);
  const written = [...taken.written];
  const unnamed = [...taken.unnamed];
  const others = new Set<string>();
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
    if (theirs) written.push({ ago: 0, revision, since: from });
    if (outputs === null) {
      if (theirs || paths.size > 0 || unnamed.length > 0) {
        unnamed.push({
          ago: 0,
          revision: theirs ? revision : null,
          since: from,
          within: [],
        });
      }
      continue;
    }
    for (const { path, sha256 } of outputs) {
      const moved = sha256 !== null && contents.has(sha256);
      if (!theirs && !moved && !paths.has(path)) {
        if (sha256 !== null) others.add(sha256);
        continue;
      }
      if (!paths.has(path)) {
        paths.set(path, { why: "later_request", since: from });
      }
      if (sha256 !== null && !others.has(sha256)) contents.add(sha256);
    }
  }
  return { everything: null, paths, contents, written, unnamed };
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

/** Why the out/ file at the path is one of them; null when it is not. */
export function outputWithheld(
  held: HeldOutputs,
  path: string,
  { key, turn }: { key?: string; turn?: number } = {},
): FilesWithheld | null {
  if (held.everything !== null) return held.everything;
  const before = (since: number) => turn !== undefined && since > turn;
  const there = held.paths.get(path);
  if (there !== undefined && !before(there.since)) return there.why;
  const at = key === undefined ? null : writtenAt(key);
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
  return null;
}

type NewOrigin = {
  session_id: string;
  place: Place | null;
  scope: Origin["scope"];
  outputs?: number[] | null;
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
      channel_id, ts, scope, outputs)
    SELECT r.session_id, ${workspaceId}::uuid, r.team_id, r.channel_id, r.ts,
      r.scope, r.outputs
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
      AS r(session_id uuid, team_id text, channel_id text, ts text, scope text,
        outputs int[])
    ON CONFLICT ON CONSTRAINT session_file_origins_uniq DO UPDATE
      SET outputs = CASE WHEN o.outputs IS NULL OR EXCLUDED.outputs IS NULL
        THEN NULL
        ELSE ARRAY(SELECT DISTINCT unnest(o.outputs || EXCLUDED.outputs)
          ORDER BY 1) END`);
}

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
  const next = rowsOf<{ id: string; through: number | null; turn: number }>(
    await db.execute(sql`
      SELECT s.id::text, s.forked_from_revision AS through, 0 AS turn
      ${fromSessions("s")} WHERE s.forked_from_session_id = ${sessionId}::uuid
      UNION ALL
      SELECT h.receiver_session_id::text, NULL, h.giver_turn_sequence
      FROM agent_handoffs h WHERE h.giver_session_id = ${sessionId}::uuid
        AND h.receiver_session_id IS NOT NULL`),
  );
  if (next.length === 0) return;
  const session = await requestsOf(db, sessionId);
  if (session === null || session.workspaceId === null) return;
  const revisions = await revisionsOf(db, session);
  const places = [null, ...placesIn(session)];
  for (const { id, through, turn } of next) {
    const taken =
      through === null
        ? null
        : takenBy(
            { ...session, id },
            new Map([[id, await firstOfCopy(db, id)]]),
          );
    const origins = places.flatMap((place): NewOrigin[] => {
      const deleted = (one: Place) => one === place;
      if (through === null) {
        const { all, turns } = judgeTurns(session, deleted);
        const scope =
          all || turns.has(turn)
            ? "handed"
            : [...turns].some((later) => later > turn)
              ? "handed_later"
              : null;
        return scope === null ? [] : [{ session_id: id, place, scope }];
      }
      const held = heldOutputs(session, deleted, revisions, through);
      const outputs = taken?.flatMap((output, index) =>
        heldAt(held, output) ? [index] : [],
      );
      const none =
        outputs === undefined
          ? held.everything === null &&
            held.paths.size + held.unnamed.length === 0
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
    await writeOrigins(db, session.workspaceId, [
      ...origins,
      { session_id: id, place: null, scope: "known" },
    ]);
  }
}

const firstOfCopy = async (db: Database, sessionId: string) =>
  rowsOf<RevisionOfTurn>(
    await db.execute(sql`
      SELECT c.revision, NULL AS turn, c.changed_outputs AS outputs,
        c.changed_files AS files
      FROM checkpoints c WHERE c.session_id = ${sessionId}::uuid
        AND c.revision = ${FORK_REVISION}`),
  );

/**
 * The same of the sessions that were given work in the topics, whose own
 * turns name some of it by inputs that go with the conversation.
 */
export async function keepOriginsOfHanded(
  db: Database,
  topics: SQL,
): Promise<void> {
  const receivers = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT h.receiver_session_id::text AS id FROM agent_handoffs h
      WHERE h.giver_topic_id IN (${topics})
        AND h.receiver_session_id IS NOT NULL`),
  );
  for (const { id } of receivers) {
    const session = await requestsOf(db, id);
    if (session === null || session.workspaceId === null) continue;
    await writeOrigins(
      db,
      session.workspaceId,
      placesIn(session)
        .filter((place) => judgeTurns(session, (one) => one === place).all)
        .map((place) => ({ session_id: id, place, scope: "handed" })),
    );
  }
}
