import {
  goneMemoryLines,
  knownMemoryLines,
  type LinesBefore,
  type MemoryLine,
  memoryLineTexts,
  shownMemoryBody,
} from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import { uuidIn } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { memoryMounts } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { type FolderRow, revisionText, sha256 } from "./folder.ts";
import { hiddenSessionsOf, linesOf, NONE_HIDDEN } from "./line-sessions.ts";

/** The turn whose files are handed in, and the folders it was handed. */
type Turn = {
  agentId: string;
  sessionId: string;
  attemptId: string;
  turn: number;
  folderIds: readonly string[];
};

/** A file as it is handed in, and which one of the folder's it is. */
export type HandedIn = {
  documentId: string | undefined;
  baseRevision: number | null;
  body: string | null;
};

/**
 * What the copies are without that a turn's session was handed, so that a
 * line it was not shown is never taken for one it took out, and where the
 * lines came from that it moved or wrote again.
 */
export class TurnCopies {
  readonly #turn: Turn;
  /** The sessions hidden now, by the file they have lines in. */
  readonly #hidden: ReadonlyMap<string, ReadonlySet<string>>;
  /** The ones the attempt's copies are without. */
  readonly #leftOut: Map<string, ReadonlySet<string>>;
  /** What the turn's folders held before it. */
  before: LinesBefore = { known: new Map(), gone: [] };

  private constructor(
    turn: Turn,
    hidden: ReadonlyMap<string, ReadonlySet<string>>,
    leftOut: Map<string, ReadonlySet<string>>,
  ) {
    this.#turn = turn;
    this.#hidden = hidden;
    this.#leftOut = leftOut;
  }

  static async of(
    db: Database,
    turn: Turn,
    folder: readonly FolderRow[],
  ): Promise<TurnCopies> {
    const mounts = await db
      .select({
        documentId: memoryMounts.documentId,
        leftOut: memoryMounts.leftOut,
      })
      .from(memoryMounts)
      .where(eq(memoryMounts.attemptId, turn.attemptId));
    const documentIds = new Set([
      ...folder.map(({ id }) => id),
      ...mounts.map(({ documentId }) => documentId),
    ]);
    return new TurnCopies(
      turn,
      await hiddenSessionsOf(db, [...documentIds]),
      new Map(mounts.map((row) => [row.documentId, new Set(row.leftOut)])),
    );
  }

  hiddenNow(documentId: string): ReadonlySet<string> {
    return this.#hidden.get(documentId) ?? NONE_HIDDEN;
  }

  /**
   * The hidden sessions whose lines the session's copy of the file is
   * without: those of its last hand-out, and any of which the revision it was
   * made from, `base`, has no line. With no base it has no copy.
   */
  leftOut(
    documentId: string,
    base: readonly MemoryLine[] | null,
  ): ReadonlySet<string> {
    const now = this.hiddenNow(documentId);
    const handed = this.#leftOut.get(documentId);
    if (base === null) return handed ?? now;
    const seen = new Set(base.flatMap(({ of }) => of));
    return new Set([
      ...(handed ?? []),
      ...[...now].filter((session) => !seen.has(session)),
    ]);
  }

  async lines(
    db: Database,
    documentId: string,
    revision: number,
    body: string,
  ): Promise<MemoryLine[]> {
    const [lines = []] = await linesOf(db, this.#turn.agentId, [
      { documentId, revision, body },
    ]);
    return lines;
  }

  /**
   * A revision's text as it is shown now: null when nothing of it is, and
   * undefined for one that is not there or was erased.
   */
  async shown(
    db: Database,
    documentId: string,
    revision: number,
  ): Promise<string | null | undefined> {
    const text = await revisionText(db, documentId, revision);
    if (text === null || text.erased) return undefined;
    const hidden = this.#hidden.get(documentId);
    if (hidden === undefined) return text.body;
    const lines = await this.lines(db, documentId, revision, text.body);
    return shownMemoryBody(lines, hidden);
  }

  /** The hash of what is shown of a folder's file; null for nothing. */
  async shownSha256(db: Database, file: FolderRow): Promise<string | null> {
    if (file.currentRevision === null || !this.#hidden.has(file.id)) {
      return file.bodySha256;
    }
    const body = await this.shown(db, file.id, file.currentRevision);
    return body == null ? null : sha256(body);
  }

  /**
   * Keeps what the session's copy of the file is without from here on. A file
   * it was not handed before, its own new one too, is as if it was mounted.
   */
  async note(
    db: Database,
    file: { id: string; path: string; revision: number },
    leftOut = this.hiddenNow(file.id),
  ): Promise<void> {
    if (leftOut.size === 0 && this.#leftOut.get(file.id)?.size === 0) return;
    await db
      .insert(memoryMounts)
      .values({
        attemptId: this.#turn.attemptId,
        documentId: file.id,
        revision: file.revision,
        path: file.path,
        leftOut: [...leftOut],
      })
      .onConflictDoUpdate({
        target: [memoryMounts.attemptId, memoryMounts.documentId],
        set: { leftOut: [...leftOut] },
      });
    this.#leftOut.set(file.id, leftOut);
  }

  /** Reads `before` of a turn that hands these files in, none written yet. */
  async readBefore(db: Database, files: readonly HandedIn[]): Promise<void> {
    const { agentId, sessionId, attemptId, turn, folderIds } = this.#turn;
    // A file the turn handed in earlier is read as it was before that.
    const rows = rowsOf<{
      id: string;
      revision: number;
      body: string;
      now: string | null;
    }>(
      await db.execute(sql`
        SELECT d.id::text AS id, v.revision, v.body,
          CASE WHEN own.first IS NOT NULL THEN (SELECT n.body
            FROM memory_revisions n WHERE n.document_id = d.id
              AND n.revision = d.current_revision) END AS now
        FROM memory_documents d
        CROSS JOIN LATERAL (SELECT min(o.revision) AS first
          FROM memory_revisions o WHERE o.document_id = d.id
            AND o.author_session_id = ${sessionId}::uuid
            AND o.author_turn_id = ${turn}::bigint) own
        JOIN LATERAL (SELECT r.revision, r.body FROM memory_revisions r
          WHERE r.document_id = d.id AND r.scan_status = 'clean'
            AND r.erased_at IS NULL
            AND (own.first IS NULL OR r.revision < own.first)
          ORDER BY r.revision DESC LIMIT 1) v ON true
        WHERE ${uuidIn(sql`d.folder_id`, folderIds)}
          AND (d.state = 'active' OR EXISTS (SELECT 1 FROM memory_mounts m
            WHERE m.attempt_id = ${attemptId} AND m.document_id = d.id))`),
    );
    const bases = (
      await Promise.all(
        files.map(async ({ documentId, baseRevision }) => {
          if (documentId === undefined || baseRevision === null) return [];
          const text = await revisionText(db, documentId, baseRevision);
          return text === null || text.erased
            ? []
            : [{ documentId, revision: baseRevision, body: text.body }];
        }),
      )
    ).flat();
    const stood = rows.map((row) => ({
      documentId: row.id,
      revision: Number(row.revision),
      body: row.body,
    }));
    const lines = await linesOf(db, agentId, [...stood, ...bases]);
    const handed = new Set(files.map(({ documentId }) => documentId));
    const based = new Set(bases.map(({ documentId }) => documentId));
    const known = knownMemoryLines(
      stood.map(({ documentId: id }, at) => {
        const of = lines[at] as MemoryLine[];
        const copied = this.#leftOut.has(id) || based.has(id);
        return { lines: of, leftOut: this.leftOut(id, copied ? of : null) };
      }),
    );
    const earlier = rows.flatMap(({ id, now }, at) =>
      now === null
        ? []
        : [{ id, now, lines: lines[at] as MemoryLine[], here: handed.has(id) }],
    );
    const kept = memoryLineTexts(
      [
        ...files.map(({ body }) => body ?? ""),
        ...earlier.flatMap(({ here, now }) => (here ? [] : [now])),
      ].join("\n"),
    );
    const gone = [
      ...earlier.map(({ id, lines: of }) => ({ id, of })),
      ...bases.map(({ documentId: id }, at) => ({
        id,
        of: lines[stood.length + at] as MemoryLine[],
      })),
    ].flatMap(({ id, of }) => goneMemoryLines(of, kept, this.leftOut(id, of)));
    this.before = { known, gone };
  }
}
