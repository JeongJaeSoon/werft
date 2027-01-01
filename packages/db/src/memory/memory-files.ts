import {
  type ListMemoryFilesResponse,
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
  lowestMemoryAccess,
  MEMORY_FOLDER_TABLE,
  type MemoryAudience,
  type MemoryFileReader,
  type MemoryFileStore,
  memoryFolderFull,
  memoryLineTexts,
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
import {
  agentIdOfRelease,
  isAssistant,
  memoryLevelsOf,
} from "../agents/index.ts";
import { recordDeletion } from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import { agents, memoryDocuments, memoryRevisions } from "../schema.ts";
import { rowsOf, withoutJit } from "../statement-rows.ts";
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
import { createMemoryMoves, managingTeam } from "./memory-moves.ts";
import { receiptTarget } from "./memory-store.ts";
import type { MemoryChannels } from "./readers.ts";
import { carrySecretLines } from "./secret-scans.ts";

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

/**
 * The changes of a file whose text before and after can both be read, with
 * the revision before each: neither text is erased, and both are the file's
 * since it came to the folder it is in. Who reads that folder is not told of
 * a text it had in another. A move that was undone took it nowhere.
 */
const changesToRead = (documentId: string) => sql`
  SELECT s.revision, s.before FROM (
    SELECT v.revision, v.erased_at,
      lag(v.revision) OVER w AS before, lag(v.erased_at) OVER w AS before_erased,
      max(v.revision) FILTER (WHERE v.revision <= (
        SELECT h.revision FROM memory_moves h
        WHERE h.document_id = v.document_id AND h.undoes IS NULL
          AND NOT EXISTS (SELECT 1 FROM memory_moves back WHERE back.undoes = h.id)
        ORDER BY h.created_at DESC, h.id DESC LIMIT 1)) OVER () AS came_with
    FROM memory_revisions v
    WHERE v.document_id = ${documentId}::uuid AND v.scan_status = 'clean'
    WINDOW w AS (ORDER BY v.revision)
  ) s
  WHERE s.erased_at IS NULL AND s.before_erased IS NULL
    AND s.before >= coalesce(s.came_with, 1)`;

const unplacedOf = (row: FileRow): MemoryUnplacedFile => {
  const { first_written_at, written_at, ...file } = summaryOf(row);
  // The index an agent wrote names files of every place, so it goes to none.
  return { ...file, movable: file.path !== MEMORY_INDEX_FILE };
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
      kind: Exclude<MemoryAudience["kind"], "members" | "assistant">,
      channel: MemoryPlace["channel"] = null,
      { reads, writes } = MEMORY_FOLDER_TABLE[kind] as {
        reads: readonly MemoryFolderKind[];
        writes: MemoryFolderKind | null;
      },
    ): MemoryPlace => {
      return {
        kind,
        channel,
        reads:
          access === "off"
            ? []
            : reads.filter(
                (folder) =>
                  folder !== "team" ||
                  (team !== null && (kind !== "person" || now?.inside)),
              ),
        writes: access === "read_write" ? writes : null,
      };
    };
    if (await isAssistant(db, workspaceId, agentId)) {
      return [place("person", null, MEMORY_FOLDER_TABLE.assistant)];
    }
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
        readable: boolean;
      } & Omit<FolderOf, "id" | "kind"> & {
          id: string | null;
          kind: MemoryFolderKind | null;
        }
    >(
      await db.execute(sql`
        SELECT c.change, c.revision, c.parts, c.readable,
          to_char(c.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
          c.person AS by_id,
          (SELECT u.display_name FROM users u WHERE u.id = c.person) AS by_name,
          sessions.id AS session_id, ${sessionTitle(reader.viewer)} AS session_title,
          ${FOLDER_COLUMNS}
        FROM (
          SELECT CASE WHEN r.author_user_id IS NULL THEN 'written'
              WHEN r.reverted_to IS NOT NULL THEN 'reverted'
              WHEN r.removed IS NOT NULL THEN 'lines_deleted'
              ELSE 'edited' END AS change,
            r.created_at AS at, r.revision, (r.removed->>'parts')::int AS parts,
            r.author_user_id AS person, r.author_session_id AS session,
            NULL::uuid AS folder,
            r.revision IN (SELECT made.revision
              FROM (${changesToRead(documentId)}) made) AS readable
          FROM memory_revisions r
          WHERE r.document_id = ${documentId}::uuid AND r.scan_status = 'clean'
          UNION ALL
          SELECT CASE WHEN h.undoes IS NULL THEN 'moved' ELSE 'moved_back' END,
            h.created_at, NULL, NULL, h.moved_by, NULL, h.to_folder_id, false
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
      readable: row.readable,
    }));
  }

  /** The texts before and after a change of the file; null when it is not to be read. */
  async function textsOf(tx: Database, documentId: string, revision: number) {
    const [made] = rowsOf<{ from: number; before: string; after: string }>(
      await tx.execute(sql`
        SELECT made.before AS from, b.body AS before, a.body AS after
        FROM (${changesToRead(documentId)}) made
        JOIN memory_revisions b ON b.document_id = ${documentId}::uuid
          AND b.revision = made.before
        JOIN memory_revisions a ON a.document_id = ${documentId}::uuid
          AND a.revision = made.revision
        WHERE made.revision = ${revision}::int`),
    );
    return made === undefined ? null : { ...made, from: Number(made.from) };
  }

  /**
   * Writes a person's text as the file's next revision. It keeps what the text
   * it was made from is recorded to be from: the one it stands at, or the one
   * it goes back to.
   */
  async function write(
    tx: Database,
    reader: MemoryFileReader,
    row: FileRow,
    body: string,
    removed: { parts?: number; lines: string[] } | null,
    revertedTo: number | null = null,
  ): Promise<number> {
    const revision = row.last_revision + 1;
    await tx.execute(sql`
      INSERT INTO memory_revisions (document_id, revision, title, body,
        body_sha256, scan_status, author_user_id, sources, removed,
        reverted_to, adopted_at)
      SELECT v.document_id, ${revision}::int, v.title, ${body}, ${sha256(body)},
        'clean', ${reader.userId}::uuid, v.sources,
        ${removed === null ? null : JSON.stringify(removed)}::jsonb,
        ${revertedTo}::int, now()
      FROM memory_revisions v
      WHERE v.document_id = ${row.id}::uuid
        AND v.revision = ${revertedTo ?? row.revision}::int`);
    await tx
      .update(memoryDocuments)
      .set({
        ...staysIn({ folderId: row.folder_id }),
        currentRevision: revision,
      })
      .where(eq(memoryDocuments.id, row.id));
    await writeSucceededReceipt(tx, reader.principal, {
      operation:
        revertedTo !== null
          ? "revert_memory_file"
          : removed === null
            ? "edit_memory_file"
            : "delete_memory_file_lines",
      ...receiptTarget(reader),
      result: {
        document_id: row.id,
        revision,
        body_sha256: sha256(body),
        ...(revertedTo !== null
          ? { reverted_to: revertedTo }
          : removed === null
            ? {}
            : { parts: removed.parts }),
      },
    });
    return revision;
  }

  /** Whether the file's folder has no room for the file with `body`. */
  async function noRoomFor(
    tx: Database,
    reader: MemoryFileReader,
    row: FileRow,
    body: string,
  ): Promise<boolean> {
    const folder = await folderRows(
      tx,
      reader.workspaceId,
      reader.agentId,
      eq(memoryDocuments.folderId, row.folder_id as string),
    );
    const file = folder.find(({ id }) => id === row.id);
    return memoryFolderFull(folder, file, bodyBytes(body)) !== null;
  }

  const moves = createMemoryMoves(db, channels, deletions);

  return {
    async list(reader, { q }) {
      const needle = q?.toLowerCase();
      const [folders, files, places] = await Promise.all([
        foldersReadBy(db, reader),
        withoutJit(db, (tx) =>
          filesReadBy(tx, reader, {
            where:
              needle === undefined
                ? inFolder()
                : sql`${inFolder()} AND (strpos(lower(d.path), ${needle}) > 0
                  OR strpos(lower(v.body), ${needle}) > 0)`,
          }),
        ),
        reader.manages ? placesOf(reader) : [],
      ]);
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
        where: sql`${inFolder()} ${isFile(documentId)}`,
        body: sql`v.body`,
      });
      return row === undefined
        ? null
        : {
            ...summaryOf(row),
            folder_id: row.folder_id as string,
            body: row.body,
            changes: await changesOf(reader, row.id),
          };
    },

    async change(reader, documentId, revision) {
      const [row] = await filesReadBy(db, reader, {
        where: sql`${inFolder()} ${isFile(documentId)}`,
        body: sql`v.body`,
      });
      const made = row && (await textsOf(db, row.id, revision));
      return made == null || row === undefined
        ? null
        : {
            revision: row.revision,
            before: made.before,
            after: made.after,
            current: row.revision === revision ? null : row.body,
          };
    },

    unplaced: async (reader) =>
      (
        await withoutJit(db, (tx) =>
          filesReadBy(tx, reader, { where: inNoFolder() }),
        )
      ).map(unplacedOf),

    async readUnplaced(reader, documentId) {
      const [row] = await filesReadBy(db, reader, {
        where: sql`${inNoFolder()} ${isFile(documentId)}`,
        body: sql`v.body`,
      });
      return row === undefined ? null : { ...unplacedOf(row), body: row.body };
    },

    async agentsOf(workspaceId, sessionIds) {
      const found = rowsOf<{ id: string | null }>(
        await db.execute(sql`
          SELECT DISTINCT ${agentIdOfRelease(sql`s.agent_release_id`)}::text AS id
          FROM sessions s WHERE s.workspace_id = ${workspaceId}::uuid
            AND ${uuidIn(sql`s.id`, sessionIds)}`),
      );
      return found.flatMap(({ id }) => (id === null ? [] : [id]));
    },

    async writtenIn(reader, sessionIds) {
      const [rows, [agent]] = await Promise.all([
        filesReadBy(db, reader, {
          where: sql`AND d.path <> ${MEMORY_INDEX_FILE}
            AND EXISTS (SELECT 1 FROM memory_revisions w
              WHERE w.document_id = d.id AND w.scan_status = 'clean'
                AND ${uuidIn(sql`w.author_session_id`, sessionIds)})`,
        }),
        db
          .select({ id: agents.id, name: agents.name })
          .from(agents)
          .where(eq(agents.id, reader.agentId)),
      ]);
      return agent === undefined
        ? []
        : rows.map((row) => ({
            ...summaryOf(row),
            folder_id: row.folder_id,
            agent,
          }));
    },

    edit: (reader, documentId, { revision, body }) =>
      db.transaction(async (tx) => {
        await lockFolder(tx, reader.agentId);
        const row = await fileShown(tx, reader, {
          document_id: documentId,
          revision,
        });
        if (row === "changed") return { outcome: "changed" };
        if (row === "not_found" || row.folder_id === null) {
          return { outcome: "not_found" };
        }
        if (row.body_sha256 === sha256(body)) {
          return { outcome: "written", revision };
        }
        if (await noRoomFor(tx, reader, row, body)) {
          return { outcome: "refused", reason: "folder_size" };
        }
        return {
          outcome: "written",
          revision: await write(tx, reader, row, body, null),
        };
      }),

    revert: (reader, documentId, change, { revision }) =>
      db.transaction(async (tx) => {
        await lockFolder(tx, reader.agentId);
        const file = { document_id: documentId, revision };
        const row = await fileShown(tx, reader, file, sql`v.body`);
        if (row === "changed") return { outcome: "changed" };
        if (row === "not_found" || row.folder_id === null) {
          return { outcome: "not_found" };
        }
        const made = await textsOf(tx, row.id, change);
        if (made === null) return { outcome: "not_found" };
        const { before, from } = made;
        if (row.body_sha256 === sha256(before)) {
          return { outcome: "written", revision };
        }
        if (await noRoomFor(tx, reader, row, before)) {
          return { outcome: "refused", reason: "folder_size" };
        }
        // A session that was handed them does not write them back.
        const kept = memoryLineTexts(before);
        const lines = [...memoryLineTexts(row.body)]
          .filter((said) => !kept.has(said))
          .map((said) => removedLineKey(row.id, said));
        return {
          outcome: "written",
          revision: await write(tx, reader, row, before, { lines }, from),
        };
      }),

    deleteLines: (reader, documentId, { revision, lines }) =>
      db.transaction(async (tx) => {
        await lockFolder(tx, reader.agentId);
        const file = { document_id: documentId, revision };
        const row = await fileShown(tx, reader, file, sql`v.body`);
        if (row === "changed") return { outcome: "changed" };
        if (row === "not_found" || row.folder_id === null) {
          return { outcome: "not_found" };
        }
        const left = deleteMemoryLines(row.body, lines);
        if (left === null)
          return { outcome: "refused", reason: "no_such_line" };
        if (left.body === null) {
          await moves.deleteIn(tx, reader, [row]);
          return { outcome: "written", revision: null };
        }
        const kept = memoryLineTexts(left.body);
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
        const written = await write(tx, reader, row, left.body, {
          parts: left.parts,
          lines: [...gone],
        });
        await carrySecretLines(tx, row.id, row, {
          revision: written,
          body: left.body,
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
        return { outcome: "written", revision: written };
      }),

    preview: moves.preview,
    move: moves.move,
    moveBack: moves.moveBack,
    delete: moves.delete,
  };
}
