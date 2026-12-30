import { memoryPathBeside } from "@werft-ai/contracts";
import {
  followMemoryLines,
  goneMemoryLines,
  hidesMemoryLine,
  MarkedLines,
  type MemoryLine,
  memoryBodyOf,
  memoryLinesOf,
  memoryLineTexts,
  mergeMemoryLines,
  type StoredLineSessions,
  shownMemoryBody,
  storedLineSessions,
} from "@werft-ai/platform";
import { breathe } from "@werft-ai/system";
import { eq, type SQL, sql } from "drizzle-orm";
import { uuidIn } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { memoryDocuments, memoryLineSessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { type FolderRow, lockFolder, nameHolder, sha256 } from "./folder.ts";

// Which sessions the lines of a memory file are of, and what is shown of it
// while one of those is hidden. The files are never changed for a hiding.

export const NONE_HIDDEN: ReadonlySet<string> = new Set();

/** A revision with its text, as its caller read it. */
export type RevisionText = {
  documentId: string;
  revision: number;
  body: string;
};

const uuids = (ids: Iterable<string>): SQL =>
  sql`${`{${[...ids].join(",")}}`}::uuid[]`;

/**
 * Whether what the session wrote in memory is hidden with it: an owner hid
 * it, unless its conversation is deleted by now and memory was to stay.
 * `also` narrows the hidings, each `hc`.
 */
export const memoryHiddenWith = (sessionId: SQL, also: SQL = sql`true`): SQL =>
  sql`EXISTS (SELECT 1 FROM hidden_sessions hs
    JOIN hidden_conversations hc ON hc.id = hs.hidden_id
    WHERE hs.session_id = ${sessionId} AND ${also}
      AND NOT (hc.state = 'deleted' AND hc.delete_memory IS NOT TRUE))`;

/**
 * The sessions with a line in a revision of the file, or that wrote one.
 * `documentId` is an id or a column.
 */
const sessionsOfFile = (documentId: SQL): SQL => sql`(
  SELECT unnest(l.sessions) AS id FROM memory_line_sessions l
    WHERE l.document_id = ${documentId}
  UNION SELECT r.author_session_id FROM memory_revisions r
    WHERE r.document_id = ${documentId} AND r.author_session_id IS NOT NULL)`;

/**
 * The hidden sessions of each of the files whose text is not shown as it is
 * stored: with none for one that has a line told again, which is shown once.
 */
export async function hiddenSessionsOf(
  db: Database,
  documentIds: readonly string[],
): Promise<Map<string, ReadonlySet<string>>> {
  if (documentIds.length === 0) return new Map();
  const rows = rowsOf<{ document_id: string; sessions: string[] }>(
    await db.execute(sql`
      SELECT d.id::text AS document_id,
        coalesce(json_agg(s.id::text ORDER BY s.id)
          FILTER (WHERE s.id IS NOT NULL), '[]') AS sessions
      FROM unnest(${uuids(documentIds)}) AS d(id)
      LEFT JOIN LATERAL ${sessionsOfFile(sql`d.id`)} s
        ON ${memoryHiddenWith(sql`s.id`)}
      GROUP BY d.id
      HAVING count(s.id) > 0 OR EXISTS (SELECT 1 FROM memory_documents t
        JOIN memory_line_sessions l ON l.document_id = t.id
          AND l.revision = t.current_revision
        WHERE t.id = d.id AND l.lines @> '[[-1]]'::jsonb)`),
  );
  return new Map(rows.map((row) => [row.document_id, new Set(row.sessions)]));
}

/**
 * Whether one of the attempts `a` that `which` holds was handed a file with
 * a line that is hidden by now: hidden since, or not left out of its copy.
 */
export const hiddenMemoryHandedTo = (which: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM memory_mounts m
    JOIN attempts a ON a.id = m.attempt_id
    CROSS JOIN LATERAL ${sessionsOfFile(sql`m.document_id`)} s
    WHERE ${which} AND ${memoryHiddenWith(
      sql`s.id`,
      sql`(hc.hidden_at >= a.memory_mounted_at
        OR NOT (s.id = ANY(m.left_out)))`,
    )})`;

type LinedRevision = {
  documentId: string;
  revision: number;
  lines: readonly MemoryLine[];
};

export async function saveLineSessions(
  tx: Database,
  rows: readonly LinedRevision[],
): Promise<void> {
  if (rows.length === 0) return;
  await tx
    .insert(memoryLineSessions)
    .values(
      rows.map(({ documentId, revision, lines }) => ({
        documentId,
        revision,
        ...storedLineSessions(lines),
      })),
    )
    .onConflictDoNothing();
}

const keyOf = (one: { documentId: string; revision: number }) =>
  `${one.documentId}/${one.revision}`;

async function storedOf(
  db: Database,
  revisions: readonly { documentId: string; revision: number }[],
): Promise<Map<string, StoredLineSessions>> {
  const wanted = new Set(revisions.map(keyOf));
  if (wanted.size === 0) return new Map();
  const rows = await db
    .select()
    .from(memoryLineSessions)
    .where(
      sql`(${memoryLineSessions.documentId}, ${memoryLineSessions.revision}) IN (
        SELECT * FROM unnest(${uuids(revisions.map((one) => one.documentId))},
          ${`{${revisions.map((one) => one.revision).join(",")}}`}::int[]))`,
    );
  return new Map(rows.map((row) => [keyOf(row), row]));
}

/**
 * The lines of the agent's revisions, in their order. The revisions of a
 * release that kept no sessions get theirs here, the first time one is read.
 */
export async function linesOf(
  db: Database,
  agentId: string,
  revisions: readonly RevisionText[],
): Promise<MemoryLine[][]> {
  const written = revisions.filter(({ body }) => body !== "");
  let stored = await storedOf(db, written);
  if (written.some((one) => !stored.has(keyOf(one)))) {
    await db.transaction((tx) => fillLineSessions(tx, agentId));
    stored = await storedOf(db, written);
  }
  return revisions.map((one) => {
    const of = stored.get(keyOf(one));
    if (of === undefined && one.body !== "") {
      throw new Error("a memory revision has no record of its lines");
    }
    return memoryLinesOf(one.body, of ?? { sessions: [], lines: [] });
  });
}

type OldRevision = {
  document_id: string;
  revision: number;
  session: string | null;
  person: boolean;
  reverted_to: number | null;
  erased: boolean;
  clean: boolean;
  sessions: string[] | null;
  lines: number[][] | null;
  body: string;
};

const FILL_PAGE = 50;

/**
 * Gives every revision of the agent that has no record of its lines one, by
 * going through its files' history: a line is of the session whose revision
 * first had it. Where the text a revision was made from is erased, a line
 * nothing else tells of is of every session that wrote the file until then.
 */
export async function fillLineSessions(
  tx: Database,
  agentId: string,
): Promise<void> {
  await lockFolder(tx, agentId);
  const lacking = await tx.execute(sql`
    SELECT 1 FROM memory_documents d
    JOIN memory_revisions r ON r.document_id = d.id AND r.erased_at IS NULL
    WHERE d.agent_id = ${agentId}::uuid AND NOT EXISTS (
      SELECT 1 FROM memory_line_sessions l
      WHERE l.document_id = r.document_id AND l.revision = r.revision)
    LIMIT 1`);
  if (rowsOf(lacking).length === 0) return;
  /** What each file's current text was of, and who had written it. */
  const files = new Map<
    string,
    { current: MemoryLine[]; erased: boolean; wrote: Set<string> }
  >();
  const known = new Map<string, readonly string[]>();
  let after: { at: string; document_id: string; revision: number } | null =
    null;
  for (;;) {
    const page: (OldRevision & { at: string })[] = rowsOf(
      await tx.execute(sql`
        SELECT r.document_id::text AS document_id, r.revision,
          r.author_session_id::text AS session,
          r.author_user_id IS NOT NULL AS person, r.reverted_to,
          r.erased_at IS NOT NULL AS erased, r.scan_status = 'clean' AS clean,
          to_json(l.sessions) AS sessions, l.lines, r.body,
          r.created_at::text AS at
        FROM memory_documents d
        JOIN memory_revisions r ON r.document_id = d.id
        LEFT JOIN memory_line_sessions l
          ON l.document_id = r.document_id AND l.revision = r.revision
        WHERE d.agent_id = ${agentId}::uuid ${
          after === null
            ? sql``
            : sql`AND (r.created_at, r.document_id, r.revision)
                > (${after.at}::timestamptz, ${after.document_id}::uuid, ${after.revision}::int)`
        }
        ORDER BY r.created_at, r.document_id, r.revision
        LIMIT ${FILL_PAGE}`),
    );
    const filled: LinedRevision[] = [];
    for (const row of page) {
      const { document_id: documentId, session } = row;
      const revision = Number(row.revision);
      const file = files.get(documentId) ?? {
        current: [],
        erased: false,
        wrote: new Set<string>(),
      };
      files.set(documentId, file);
      if (session !== null) file.wrote.add(session);
      if (row.erased) {
        if (row.clean) Object.assign(file, { current: [], erased: true });
        continue;
      }
      let lines: MemoryLine[];
      if (row.sessions !== null && row.lines !== null) {
        const { sessions, lines: places } = row;
        lines = memoryLinesOf(row.body, { sessions, lines: places });
      } else {
        let target: StoredLineSessions | undefined;
        if (row.reverted_to !== null) {
          await saveLineSessions(tx, filled.splice(0));
          const from = { documentId, revision: Number(row.reverted_to) };
          target = (await storedOf(tx, [from])).get(keyOf(from));
        }
        lines =
          target === undefined
            ? followMemoryLines({
                next: row.body.split("\n"),
                current: file.current,
                leftOut: NONE_HIDDEN,
                before: {
                  known,
                  gone: goneMemoryLines(
                    file.current,
                    memoryLineTexts(row.body),
                  ),
                },
                who: session,
                ...(file.erased ? { unknown: [...file.wrote] } : {}),
              })
            : memoryLinesOf(row.body, target);
        filled.push({ documentId, revision, lines });
      }
      if (!row.clean) continue;
      Object.assign(file, { current: lines, erased: false });
      for (const { text, of } of lines) {
        for (const says of memoryLineTexts(text)) known.set(says, of);
      }
    }
    await saveLineSessions(tx, filled);
    const last = page.at(-1);
    if (page.length < FILL_PAGE || last === undefined) return;
    after = {
      at: last.at,
      document_id: last.document_id,
      revision: Number(last.revision),
    };
    await breathe();
  }
}

/** A file as it is shown, and the hidden sessions it is shown without. */
export type ShownFile = { body: string | null; leftOut: ReadonlySet<string> };

/**
 * Of these revisions of the agent's files, those of a file that has a hidden
 * session, by the file's id: any other is shown as it is.
 */
export async function shownFiles(
  db: Database,
  agentId: string,
  documentIds: readonly string[],
  textsOf: (documentIds: readonly string[]) => Promise<RevisionText[]>,
): Promise<Map<string, ShownFile>> {
  const hidden = await hiddenSessionsOf(db, documentIds);
  if (hidden.size === 0) return new Map();
  const texts = await textsOf([...hidden.keys()]);
  const lines = await linesOf(db, agentId, texts);
  return new Map(
    texts.map(({ documentId }, at) => {
      const leftOut = hidden.get(documentId) as ReadonlySet<string>;
      return [
        documentId,
        {
          body: shownMemoryBody(lines[at] as MemoryLine[], leftOut),
          leftOut,
        },
      ];
    }),
  );
}

/** The current revisions of these files, with their whole texts. */
export async function currentTexts(
  db: Database,
  documentIds: readonly string[],
): Promise<RevisionText[]> {
  if (documentIds.length === 0) return [];
  const rows = rowsOf<{ document_id: string; revision: number; body: string }>(
    await db.execute(sql`
      SELECT d.id::text AS document_id, v.revision, v.body
      FROM memory_documents d JOIN memory_revisions v
        ON v.document_id = d.id AND v.revision = d.current_revision
      WHERE ${uuidIn(sql`d.id`, documentIds)}`),
  );
  return rows.map((row) => ({
    documentId: row.document_id,
    revision: Number(row.revision),
    body: row.body,
  }));
}

/**
 * The lines of a revision a person makes the file's again, with the hidden
 * ones the file has by now, which the person was not shown.
 */
export async function linesBroughtBack(
  tx: Database,
  agentId: string,
  doc: Pick<FolderRow, "id" | "state">,
  target: { revision: number; body: string },
): Promise<MemoryLine[]> {
  const leftOut =
    (await hiddenSessionsOf(tx, [doc.id])).get(doc.id) ?? NONE_HIDDEN;
  const [next = [], current = []] = await linesOf(tx, agentId, [
    { documentId: doc.id, ...target },
    ...(doc.state === "active" ? await currentTexts(tx, [doc.id]) : []),
  ]);
  const has = new Set(memoryBodyOf(next).split("\n"));
  const lacks = current.filter((line) => !has.has(line.text));
  if (!hidesMemoryLine(lacks, leftOut)) return next;
  const marked = new MarkedLines(leftOut);
  const both = marked.read(
    marked.putBack(current, marked.body(next), mergeMemoryLines),
  );
  return followMemoryLines({
    // One that both have, at two places, stays at the first.
    next: both.filter(
      (line, at) => typeof line === "string" || both.indexOf(line) === at,
    ),
    current: next,
    leftOut,
    before: { known: new Map(), gone: [] },
    who: null,
  });
}

/**
 * Whether another of the folder's files keeps the name from this one. One
 * nothing is shown of gives it up and is named beside it: nobody could be
 * told why the name is taken.
 */
export async function nameKept(
  tx: Database,
  agentId: string,
  folder: readonly FolderRow[],
  file: Pick<FolderRow, "id" | "path">,
): Promise<boolean> {
  const other = nameHolder(folder, file);
  if (other === undefined) return false;
  const shown = await shownFiles(tx, agentId, [other.id], (ids) =>
    currentTexts(tx, ids),
  );
  if (shown.get(other.id)?.body !== null) return true;
  const paths = new Set(
    rowsOf<{ path: string }>(
      await tx.execute(sql`SELECT path FROM memory_documents
        WHERE agent_id = ${agentId}::uuid AND path IS NOT NULL`),
    ).map(({ path }) => path),
  );
  for (let number = 2; ; number += 1) {
    const beside = memoryPathBeside(other.path, number);
    if (beside === null) return true;
    if (paths.has(beside)) continue;
    await tx
      .update(memoryDocuments)
      .set({ path: beside })
      .where(eq(memoryDocuments.id, other.id));
    return false;
  }
}

/** How many of an agent's files something is shown of. */
export async function countShown(
  db: Database,
  agentId: string,
  documentIds: readonly string[],
): Promise<number> {
  const shown = await shownFiles(db, agentId, documentIds, (ids) =>
    currentTexts(db, ids),
  );
  return documentIds.filter((id) => shown.get(id)?.body !== null).length;
}

/**
 * The rows of files as they are shown: without the lines of hidden sessions,
 * and without a file of which nothing is left. Each row's text may be cut.
 */
export async function shownRows<
  Row extends { id: string; body: string; body_sha256: string },
>(
  db: Database,
  agentId: string,
  rows: readonly Row[],
): Promise<(Row & { leftOut: ReadonlySet<string> })[]> {
  const shown = await shownFiles(
    db,
    agentId,
    rows.map(({ id }) => id),
    (ids) => currentTexts(db, ids),
  );
  return rows.flatMap((row) => {
    const file = shown.get(row.id);
    if (file === undefined) return [{ ...row, leftOut: NONE_HIDDEN }];
    const { body, leftOut } = file;
    return body === null
      ? []
      : [{ ...row, body, body_sha256: sha256(body), leftOut }];
  });
}
