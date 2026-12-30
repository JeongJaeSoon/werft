import {
  type ListMemoryFilesResponse,
  MEMORY_BODY_MAX_BYTES,
  MEMORY_DESTINATION_NAMES,
  MEMORY_INDEX_FILE,
  type MemoryAccess,
  type MemoryChange,
  type MemoryFolderKind,
  type MemoryPlace,
  type MemoryUnplacedFile,
} from "@werft-ai/contracts";
import {
  bodyBytes,
  type DeletionRecords,
  deleteMemoryLines,
  followMemoryLines,
  goneMemoryLines,
  hiddenMemoryLines,
  hidesMemoryLine,
  lowestMemoryAccess,
  MarkedLines,
  MEMORY_FOLDER_TABLE,
  type MemoryAudience,
  type MemoryFileReader,
  type MemoryFileStore,
  type MemoryLine,
  memoryBodyOf,
  memoryFolderFull,
  memoryLineTexts,
  mergeMemoryLines,
} from "@werft-ai/platform";
import { and, eq, isNull, ne, type SQL, sql } from "drizzle-orm";
import {
  hearsMemoryFolder,
  insideAgent,
  memoryFolderReadBy,
  memoryHearersKnown,
  sessionShownTo,
  uuidIn,
} from "../access-control/index.ts";
import { memoryLevelsOf } from "../agents/index.ts";
import { memoryHiddenWith } from "../conversations/index.ts";
import { recordDeletion } from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import { memoryDocuments, memoryRevisions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import {
  channelOf,
  type FileRow,
  FOLDER_COLUMNS,
  type FolderOf,
  fileShown,
  filesReadBy,
  inFolder,
  inNoFolder,
  isFile,
  type ShownRow,
  summaryOf,
  teamOf,
} from "./file-rows.ts";
import {
  folderRows,
  lockFolder,
  removedLineKey,
  sha256,
  staysIn,
} from "./folder.ts";
import { currentTexts, linesOf, saveLineSessions } from "./line-sessions.ts";
import { createMemoryMoves, managingTeam } from "./memory-moves.ts";
import { receiptTarget } from "./memory-store.ts";
import type { MemoryChannels } from "./readers.ts";

/** The folders of the agent that the reader reads. */
const foldersReadBy = async (db: Database, reader: MemoryFileReader) =>
  rowsOf<FolderOf & { known: boolean }>(
    await db.execute(sql`
      SELECT ${FOLDER_COLUMNS}, ${memoryHearersKnown(sql`f`)} AS known
      FROM memory_folders f
      WHERE f.agent_id = ${reader.agentId}::uuid
        AND f.workspace_id = ${reader.workspaceId}::uuid
        AND ${memoryFolderReadBy(db, reader, sql`f.id`)}
      ORDER BY array_position(ARRAY['everyone', 'team', 'person', 'channel', 'shared_channel'], f.kind),
        f.created_at, f.id`),
  );

/** Who is answered with what is in each folder, the first of them by name. */
async function hearersOf(db: Database, folderIds: readonly string[]) {
  if (folderIds.length === 0) return new Map<string, never>();
  const rows = rowsOf<{
    folder_id: string;
    id: string;
    name: string;
    total: number | string;
  }>(
    await db.execute(sql`
      SELECT f.id AS folder_id, heard.id, heard.name, heard.total
      FROM memory_folders f CROSS JOIN LATERAL (
        SELECT u.id, u.display_name AS name, count(*) OVER () AS total
        FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.workspace_id = f.workspace_id
          AND ${hearsMemoryFolder(db, sql`m.user_id`, sql`f`)}
        ORDER BY u.display_name, u.id
        LIMIT ${MEMORY_DESTINATION_NAMES}) heard
      WHERE ${uuidIn(sql`f.id`, folderIds)}
      ORDER BY f.id, heard.name, heard.id`),
  );
  const heard = new Map<
    string,
    { count: number; people: { id: string; name: string }[] }
  >();
  for (const { folder_id, id, name, total } of rows) {
    const of = heard.get(folder_id) ?? { count: Number(total), people: [] };
    of.people.push({ id, name });
    heard.set(folder_id, of);
  }
  return heard;
}

const unplacedOf = (row: FileRow): MemoryUnplacedFile => {
  const { document_id, path, revision, name, description } = summaryOf(row);
  // The index an agent wrote names files of every place, so it goes to none.
  const movable = path !== MEMORY_INDEX_FILE;
  return { document_id, path, revision, name, description, movable };
};

export function createMemoryFileStoreWith(
  db: Database,
  channels: MemoryChannels,
  deletions: DeletionRecords,
  /** Of the row `sessions`, as `viewer` is served it. */
  sessionTitle: (viewer: MemoryFileReader["viewer"]) => SQL,
): MemoryFileStore {
  /** Where the agent answers, by the same table a turn's folders are. */
  async function placesOf(reader: MemoryFileReader): Promise<MemoryPlace[]> {
    const { agentId, workspaceId, viewer } = reader;
    const team = await managingTeam(db, agentId);
    const [now] = rowsOf<{
      agent_access: MemoryAccess | null;
      ceiling: MemoryAccess;
      inside: boolean;
    }>(
      await db.execute(sql`SELECT ${memoryLevelsOf(agentId, workspaceId)},
        ${insideAgent(db, workspaceId, reader.userId, agentId)} AS inside`),
    );
    const access = lowestMemoryAccess(
      now?.agent_access ?? "off",
      now?.ceiling ?? "off",
    );
    const place = (
      kind: Exclude<MemoryAudience["kind"], "members">,
      channel: MemoryPlace["channel"] = null,
    ): MemoryPlace => {
      const { reads, writes } = MEMORY_FOLDER_TABLE[kind];
      return {
        kind,
        channel,
        reads:
          access === "off"
            ? []
            : (reads as readonly MemoryFolderKind[]).filter(
                (folder) =>
                  folder !== "team" ||
                  (team !== null && (kind !== "person" || now?.inside)),
              ),
        writes: access === "read_write" ? writes : null,
      };
    };
    const present = rowsOf<{
      team_id: string;
      channel_id: string;
      channel_name: string | null;
    }>(
      await db.execute(sql`
        SELECT c.team_id, c.channel_id, c.channel_name FROM conversations c
        WHERE ${uuidIn(sql`c.id`, viewer.privateChannels ?? [])}
          AND c.agent_id = ${agentId}::uuid AND c.kind = 'channel'
          AND c.team_id IS NOT NULL AND c.channel_id IS NOT NULL
        ORDER BY c.created_at, c.id`),
    );
    const inChannels = await Promise.all(
      present.map(async ({ team_id, channel_id, channel_name }) => {
        const { kind } = await channels.audience(db, agentId, {
          slackTeamId: team_id,
          channelId: channel_id,
        });
        return kind === "workspace" || kind === "dm"
          ? []
          : [
              place(kind, {
                slack_team_id: team_id,
                channel_id,
                name: channel_name,
              }),
            ];
      }),
    );
    return [
      place("workspace"),
      ...(team === null ? [] : [place("managing_team")]),
      place("person"),
      ...inChannels.flat(),
    ];
  }

  async function changesOf(
    reader: MemoryFileReader,
    documentId: string,
  ): Promise<MemoryChange[]> {
    const rows = rowsOf<
      {
        change: MemoryChange["change"];
        at: string;
        revision: number | null;
        by_id: string | null;
        by_name: string | null;
        session_id: string | null;
        session_title: string | null;
        parts: number | null;
      } & Omit<FolderOf, "id" | "kind"> & {
          id: string | null;
          kind: MemoryFolderKind | null;
        }
    >(
      await db.execute(sql`
        SELECT c.change, c.revision, c.parts,
          to_char(c.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
          c.person AS by_id,
          (SELECT u.display_name FROM users u WHERE u.id = c.person) AS by_name,
          sessions.id AS session_id, ${sessionTitle(reader.viewer)} AS session_title,
          ${FOLDER_COLUMNS}
        FROM (
          SELECT CASE WHEN r.author_user_id IS NULL THEN 'written'
              WHEN r.removed IS NOT NULL THEN 'lines_deleted'
              WHEN r.reverted_to IS NOT NULL THEN 'reverted'
              ELSE 'edited' END AS change,
            r.created_at AS at, r.revision, (r.removed->>'parts')::int AS parts,
            r.author_user_id AS person, r.author_session_id AS session,
            NULL::uuid AS folder
          FROM memory_revisions r
          WHERE r.document_id = ${documentId}::uuid AND r.scan_status = 'clean'
            AND NOT r.author_system
            AND NOT ${memoryHiddenWith(sql`r.author_session_id`)}
          UNION ALL
          SELECT CASE WHEN h.undoes IS NULL THEN 'moved' ELSE 'moved_back' END,
            h.created_at, NULL, NULL, h.moved_by, NULL, h.to_folder_id
          FROM memory_moves h WHERE h.document_id = ${documentId}::uuid
        ) c
        LEFT JOIN sessions ON sessions.id = c.session
          AND ${sessionShownTo(db, reader.viewer)}
        LEFT JOIN memory_folders f ON f.id = c.folder
          AND ${memoryFolderReadBy(db, reader, sql`c.folder`)}
        ORDER BY c.at DESC, c.revision DESC NULLS FIRST`),
    );
    return rows.map((row) => ({
      change: row.change,
      at: row.at,
      revision: row.revision === null ? null : Number(row.revision),
      by:
        row.by_id === null ? null : { id: row.by_id, name: row.by_name ?? "" },
      session:
        row.session_id === null
          ? null
          : { id: row.session_id, title: row.session_title },
      parts: row.parts === null ? null : Number(row.parts),
      folder:
        row.kind === null
          ? null
          : {
              kind: row.kind,
              team: teamOf(row as FolderOf),
              channel: channelOf(row as FolderOf),
            },
    }));
  }

  /**
   * The person's text as it is kept: with the lines that were not shown back
   * where they stood, and what each line is from.
   */
  async function keptText(
    tx: Database,
    reader: MemoryFileReader,
    row: ShownRow,
    body: string,
  ): Promise<MemoryLine[]> {
    const { leftOut } = row;
    const [current = []] = await linesOf(
      tx,
      reader.agentId,
      await currentTexts(tx, [row.id]),
    );
    const marked = new MarkedLines(leftOut);
    const text = marked.putBack(current, body, mergeMemoryLines);
    const gone = goneMemoryLines(current, memoryLineTexts(body), leftOut);
    return followMemoryLines({
      next: marked.read(text),
      current,
      leftOut,
      before: { known: new Map(), gone },
      who: null,
    });
  }

  /**
   * Writes a person's text as the file's next revision. It keeps what the text
   * it was made from is recorded to be from.
   */
  async function write(
    tx: Database,
    reader: MemoryFileReader,
    row: FileRow,
    lines: readonly MemoryLine[],
    removed: { parts: number; lines: string[] } | null,
  ): Promise<number> {
    const body = memoryBodyOf(lines);
    const revision = row.last_revision + 1;
    await tx.execute(sql`
      INSERT INTO memory_revisions (document_id, revision, title, body,
        body_sha256, scan_status, author_user_id, sources, removed, adopted_at)
      SELECT v.document_id, ${revision}::int, v.title, ${body}, ${sha256(body)},
        'clean', ${reader.userId}::uuid, v.sources,
        ${removed === null ? null : JSON.stringify(removed)}::jsonb, now()
      FROM memory_revisions v
      WHERE v.document_id = ${row.id}::uuid AND v.revision = ${row.revision}::int`);
    await saveLineSessions(tx, [{ documentId: row.id, revision, lines }]);
    await tx
      .update(memoryDocuments)
      .set({
        ...staysIn({ folderId: row.folder_id }),
        currentRevision: revision,
      })
      .where(eq(memoryDocuments.id, row.id));
    await writeSucceededReceipt(tx, reader.principal, {
      operation:
        removed === null ? "edit_memory_file" : "delete_memory_file_lines",
      ...receiptTarget(reader),
      result: {
        document_id: row.id,
        revision,
        body_sha256: sha256(body),
        ...(removed === null ? {} : { parts: removed.parts }),
      },
    });
    return revision;
  }

  const moves = createMemoryMoves(db, channels, deletions);

  return {
    async list(reader, { q }) {
      const needle = q?.toLowerCase();
      const [folders, found, places] = await Promise.all([
        foldersReadBy(db, reader),
        filesReadBy(db, reader, {
          where:
            needle === undefined
              ? inFolder
              : sql`${inFolder} AND (strpos(lower(d.path), ${needle}) > 0
                  OR strpos(lower(v.body), ${needle}) > 0)`,
        }),
        reader.manages ? placesOf(reader) : [],
      ]);
      // The database looked at whole texts, hidden lines too.
      const files = found.filter(
        ({ leftOut, path, body }) =>
          needle === undefined ||
          leftOut.size === 0 ||
          `${path}\n${body}`.toLowerCase().includes(needle),
      );
      const shown = folders.filter(
        ({ id }) =>
          needle === undefined ||
          files.some(({ folder_id }) => folder_id === id),
      );
      const heard = await hearersOf(
        db,
        shown.map(({ id }) => id),
      );
      const listed: ListMemoryFilesResponse["folders"] = [];
      for (const folder of shown) {
        const channel = channelOf(folder);
        const audience =
          channel === null
            ? null
            : await channels.audience(db, reader.agentId, {
                slackTeamId: channel.slack_team_id,
                channelId: channel.channel_id,
              });
        const people = heard.get(folder.id);
        listed.push({
          id: folder.id,
          kind: folder.kind,
          team: teamOf(folder),
          channel,
          in_use:
            audience === null || audience.kind === "unknown"
              ? null
              : audience.kind === folder.kind,
          people_count: folder.known ? (people?.count ?? 0) : null,
          people: folder.known ? (people?.people ?? []) : [],
          files: files
            .filter(({ folder_id }) => folder_id === folder.id)
            .map(summaryOf),
        });
      }
      return { folders: listed, places };
    },

    async read(reader, documentId) {
      const [row] = await filesReadBy(db, reader, {
        where: sql`${inFolder} ${isFile(documentId)}`,
        body: sql`v.body`,
      });
      return row === undefined
        ? null
        : {
            ...summaryOf(row),
            folder_id: row.folder_id as string,
            body: row.body,
            text_sha256: row.body_sha256,
            changes: await changesOf(reader, row.id),
          };
    },

    unplaced: async (reader) =>
      (await filesReadBy(db, reader, { where: inNoFolder })).map(unplacedOf),

    async readUnplaced(reader, documentId) {
      const [row] = await filesReadBy(db, reader, {
        where: sql`${inNoFolder} ${isFile(documentId)}`,
        body: sql`v.body`,
      });
      return row === undefined ? null : { ...unplacedOf(row), body: row.body };
    },

    edit: (reader, documentId, { revision, body, text_sha256 }) =>
      db.transaction(async (tx) => {
        await lockFolder(tx, reader.agentId);
        const row = await fileShown(tx, reader, {
          document_id: documentId,
          revision,
          text_sha256,
        });
        if (row === "changed") return { outcome: "changed" };
        if (row === "not_found" || row.folder_id === null) {
          return { outcome: "not_found" };
        }
        if (row.body_sha256 === sha256(body)) {
          return { outcome: "written", revision };
        }
        const folder = await folderRows(
          tx,
          reader.workspaceId,
          reader.agentId,
          eq(memoryDocuments.folderId, row.folder_id),
        );
        const kept = await keptText(tx, reader, row, body);
        const bytes = bodyBytes(memoryBodyOf(kept));
        const full = memoryFolderFull(
          folder,
          folder.find(({ id }) => id === row.id),
          bytes,
        );
        if (full !== null || bytes > MEMORY_BODY_MAX_BYTES) {
          return { outcome: "refused", reason: "folder_size" };
        }
        return {
          outcome: "written",
          revision: await write(tx, reader, row, kept, null),
        };
      }),

    deleteLines: (reader, documentId, { revision, lines, text_sha256 }) =>
      db.transaction(async (tx) => {
        await lockFolder(tx, reader.agentId);
        const file = { document_id: documentId, revision, text_sha256 };
        const row = await fileShown(tx, reader, file, sql`v.body`);
        if (row === "changed") return { outcome: "changed" };
        if (row === "not_found" || row.folder_id === null) {
          return { outcome: "not_found" };
        }
        const left = deleteMemoryLines(row.body, lines);
        if (left === null)
          return { outcome: "refused", reason: "no_such_line" };
        // With lines that were not shown, the file stays for those alone.
        const text = await keptText(tx, reader, row, left.body ?? "");
        if (left.body === null && !hidesMemoryLine(text, row.leftOut)) {
          await moves.deleteIn(tx, reader, [row]);
          return { outcome: "written", revision: null };
        }
        const next =
          left.body === null ? hiddenMemoryLines(text, row.leftOut) : text;
        const kept = memoryLineTexts(memoryBodyOf(next));
        const earlier = await tx
          .select({
            revision: memoryRevisions.revision,
            body: memoryRevisions.body,
            unmerged: memoryRevisions.unmerged,
          })
          .from(memoryRevisions)
          .where(
            and(
              eq(memoryRevisions.documentId, row.id),
              isNull(memoryRevisions.erasedAt),
            ),
          );
        const gone = new Set<string>();
        for (const { body, unmerged } of earlier) {
          for (const said of memoryLineTexts(
            [body, ...(unmerged ?? [])].join("\n"),
          )) {
            if (!kept.has(said)) gone.add(removedLineKey(row.id, said));
          }
        }
        const written = await write(tx, reader, row, next, {
          parts: left.parts,
          lines: [...gone],
        });
        await tx
          .update(memoryRevisions)
          .set({
            body: "",
            unmerged: null,
            erasedAt: sql`now()`,
            erasedBy: reader.userId,
          })
          .where(
            and(
              eq(memoryRevisions.documentId, row.id),
              ne(memoryRevisions.revision, written),
              isNull(memoryRevisions.erasedAt),
            ),
          );
        await recordDeletion(tx, deletions, {
          workspace_id: reader.workspaceId,
          kind: "revision_erased",
          at: new Date(),
          items: earlier.map((one) => ({
            document_id: row.id,
            up_to_revision: one.revision,
          })),
        });
        return {
          outcome: "written",
          revision: left.body === null ? null : written,
        };
      }),

    preview: moves.preview,
    move: moves.move,
    moveBack: moves.moveBack,
    delete: moves.delete,
  };
}
