import {
  MEMORY_DESTINATION_NAMES,
  MEMORY_INDEX_FILE,
  type MemoryDestination,
  type MemoryDocumentId,
  type MemoryMoveRefusal,
  type MemoryUnplacedFile,
} from "@werft-ai/contracts";
import {
  type DeletionRecords,
  type MemoryFolderKey,
  type MemoryHeldReader,
  type MemoryMover,
  type MemoryUnplacedStore,
  memoryFrontMatter,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  folderOfFile,
  insideAgent,
  liveMember,
  oldMemoryOfChannel,
  oldMemoryToldTo,
  uuidIn,
} from "../access-control/index.ts";
import { recordDeletion } from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { lockFolder } from "./folder.ts";
import { memoryFoldersOf } from "./folder-rows.ts";
import { purgeDocument, receiptTarget } from "./memory-store.ts";
import { putInFolder } from "./put-in-folder.ts";

type FileRow = {
  id: MemoryDocumentId;
  path: string;
  revision: number;
  /** Past `revision` when one was held apart since. */
  last_revision: number;
  body_sha256: string;
  body: string;
  of_channel: boolean;
};

/** As much of a body as its front matter is looked for in. */
const HEAD_LENGTH = 8_192;

/** The agent's files in no folder that the reader is told of, newest first. */
async function unplaced(
  db: Database,
  { workspaceId, agentId, viewer }: MemoryHeldReader,
  {
    where = sql``,
    body = sql`left(v.body, ${HEAD_LENGTH}::int)`,
  }: {
    where?: SQL;
    body?: SQL;
  } = {},
): Promise<FileRow[]> {
  const file = sql`d`;
  return rowsOf<FileRow>(
    await db.execute(sql`
      SELECT d.id, d.path, v.revision, v.body_sha256, ${body} AS body,
        (SELECT max(l.revision) FROM memory_revisions l
          WHERE l.document_id = d.id) AS last_revision,
        ${oldMemoryOfChannel(file)} AS of_channel
      FROM memory_documents d
      JOIN memory_revisions v
        ON v.document_id = d.id AND v.revision = d.current_revision
      WHERE d.workspace_id = ${workspaceId}::uuid
        AND d.agent_id = ${agentId}::uuid
        AND d.scope = 'agent' AND d.state = 'active'
        AND v.scan_status = 'clean'
        AND ${folderOfFile(file)} IS NULL
        AND ${oldMemoryToldTo(db, viewer, file)}
        ${where}
      ORDER BY v.created_at DESC, d.path`),
  );
}

const oneOf = (documentId: string) => sql`AND d.id = ${documentId}::uuid`;

/** The index an agent wrote names files of every place, so it goes to none. */
const movable = (row: FileRow) =>
  !row.of_channel && row.path !== MEMORY_INDEX_FILE;

const fileOf = (row: FileRow): MemoryUnplacedFile => ({
  document_id: row.id,
  path: row.path,
  revision: Number(row.revision),
  name: memoryFrontMatter(row.body, "name"),
  description: memoryFrontMatter(row.body, "description"),
  movable: movable(row),
});

/** The live team that manages the agent; one that only holds it is none. */
async function managingTeam(db: Database, agentId: string) {
  const [team] = rowsOf<{ id: string; name: string }>(
    await db.execute(sql`
      SELECT t.id, t.name FROM agents a
      JOIN member_teams t ON t.id = a.managing_team_id
        AND t.archived_at IS NULL AND NOT t.holds_unassigned
      WHERE a.id = ${agentId}::uuid`),
  );
  return team ?? null;
}

/** The workspace's live members for whom `test` holds, of their row `m`. */
async function hearers(db: Database, workspaceId: string, test: SQL) {
  const rows = rowsOf<{ id: string; name: string; total: number | string }>(
    await db.execute(sql`
      SELECT u.id, u.display_name AS name, count(*) OVER () AS total
      FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.workspace_id = ${workspaceId}::uuid AND ${test}
      ORDER BY u.display_name, u.id
      LIMIT ${MEMORY_DESTINATION_NAMES}`),
  );
  return {
    people_count: Number(rows[0]?.total ?? 0),
    people: rows.map(({ id, name }) => ({ id, name })),
  };
}

export function createPostgresMemoryUnplacedStore(
  db: Database,
  deletions: DeletionRecords,
): MemoryUnplacedStore {
  /** The file as it stands, under the folder's lock. */
  const shown = async (
    tx: Database,
    mover: MemoryMover,
    file: { document_id: string; revision: number },
  ): Promise<FileRow | "changed" | "not_found"> => {
    const [row] = await unplaced(tx, mover, { where: oneOf(file.document_id) });
    return row === undefined
      ? "not_found"
      : Number(row.revision) === file.revision
        ? row
        : "changed";
  };

  return {
    list: async (reader) => (await unplaced(db, reader)).map(fileOf),

    async read(reader, documentId) {
      const [row] = await unplaced(db, reader, {
        where: oneOf(documentId),
        body: sql`v.body`,
      });
      return row === undefined ? null : { ...fileOf(row), body: row.body };
    },

    async preview(reader, documentIds) {
      const { workspaceId, agentId } = reader;
      const told = await unplaced(db, reader, {
        where: sql`AND ${uuidIn(sql`d.id`, documentIds)}`,
      });
      const everyone = await hearers(
        db,
        workspaceId,
        liveMember(db, workspaceId, sql`m.user_id`),
      );
      const destinations: MemoryDestination[] = [
        { kind: "everyone", ...everyone },
      ];
      const team = await managingTeam(db, agentId);
      if (team !== null) {
        destinations.push({
          kind: "team",
          team_id: team.id,
          team_name: team.name,
          ...(await hearers(
            db,
            workspaceId,
            insideAgent(db, workspaceId, sql`m.user_id`, agentId),
          )),
        });
      }
      const [running] = rowsOf<{ count: number | string }>(
        await db.execute(sql`
          SELECT count(DISTINCT a.session_id) AS count
          FROM memory_mounts h JOIN attempts a ON a.id = h.attempt_id
          WHERE a.state NOT IN ('exited', 'lost')
            AND ${uuidIn(
              sql`h.document_id`,
              told.map(({ id }) => id),
            )}`),
      );
      return { destinations, running_sessions: Number(running?.count ?? 0) };
    },

    move: (mover, to, files) =>
      db.transaction(async (tx) => {
        await lockFolder(tx, mover.agentId);
        if (
          to.kind === "team" &&
          (await managingTeam(tx, mover.agentId))?.id !==
            to.team_id.toLowerCase()
        ) {
          return null;
        }
        const place: MemoryFolderKey =
          to.kind === "team"
            ? { kind: "team", teamId: to.team_id.toLowerCase() }
            : to;
        const moveOne = async (
          file: (typeof files)[number],
        ): Promise<{ receiptId: string } | MemoryMoveRefusal> => {
          const row = await shown(tx, mover, file);
          if (typeof row === "string") return row;
          if (!movable(row)) return "not_movable";
          const revision = Number(row.last_revision);
          const [folder] = await memoryFoldersOf(tx, mover, [place]);
          if (folder === undefined) return "no_room";
          if (!(await putInFolder(tx, mover, row.id, place, revision))) {
            const taken = await tx.execute(sql`
              SELECT 1 FROM memory_documents o
              WHERE o.folder_id = ${folder.id}::uuid AND o.path = ${row.path}
                AND o.id <> ${row.id}::uuid`);
            return rowsOf(taken).length > 0 ? "name_taken" : "no_room";
          }
          return {
            receiptId: await writeSucceededReceipt(tx, mover.principal, {
              operation: "move_memory_file",
              ...receiptTarget(mover),
              result: {
                document_id: row.id,
                revision,
                folder_id: folder.id,
                folder: place.kind,
              },
            }),
          };
        };
        const moved = [];
        for (const file of files) {
          const done = await moveOne(file);
          moved.push({
            document_id: file.document_id,
            receipt_id: typeof done === "string" ? null : done.receiptId,
            refused: typeof done === "string" ? done : null,
          });
        }
        return moved;
      }),

    moveBack: (mover, receiptIds) =>
      db.transaction(async (tx) => {
        await lockFolder(tx, mover.agentId);
        const backOne = async (receiptId: string) => {
          const [move] = rowsOf<{
            document_id: string;
            revision: number | string;
            folder_id: string;
            folder: string;
            there: boolean;
          }>(
            await tx.execute(sql`
              SELECT d.id AS document_id, mf.id AS folder_id, mf.kind AS folder,
                (r.result->>'revision')::int AS revision,
                d.scope = 'agent' AND ${folderOfFile(sql`d`)} = mf.id
                  AND d.sorted_revision = (r.result->>'revision')::int AS there
              FROM receipts r
              JOIN memory_documents d ON d.id = (r.result->>'document_id')::uuid
              JOIN memory_folders mf ON mf.id = (r.result->>'folder_id')::uuid
              WHERE r.id = ${receiptId}::uuid
                AND r.operation = 'move_memory_file'
                AND r.owner_id = ${mover.workspaceId}
                AND d.workspace_id = ${mover.workspaceId}::uuid
                AND d.agent_id = ${mover.agentId}::uuid
                AND ${oldMemoryToldTo(tx, mover.viewer, sql`d`)}`),
          );
          if (move === undefined) return "not_found";
          if (move.there !== true) return "changed";
          const { document_id, folder_id, folder } = move;
          await tx.execute(sql`
            UPDATE memory_documents SET folder_id = NULL, sorted_revision = NULL
            WHERE id = ${document_id}::uuid`);
          await writeSucceededReceipt(tx, mover.principal, {
            operation: "move_memory_file_back",
            ...receiptTarget(mover),
            result: {
              document_id,
              revision: Number(move.revision),
              folder_id,
              folder,
            },
          });
          return null;
        };
        const back = [];
        for (const receipt_id of receiptIds) {
          back.push({
            receipt_id,
            refused: await backOne(receipt_id),
          } as const);
        }
        return back;
      }),

    delete: (mover, files) =>
      db.transaction(async (tx) => {
        await lockFolder(tx, mover.agentId);
        const gone: { document_id: string; up_to_revision: number }[] = [];
        const answers = [];
        for (const file of files) {
          const { document_id } = file;
          const row = await shown(tx, mover, file);
          if (typeof row === "string") {
            answers.push({ document_id, refused: row });
            continue;
          }
          await purgeDocument(tx, mover, {
            id: row.id,
            bodySha256: row.body_sha256,
          });
          gone.push({
            document_id: row.id,
            up_to_revision: Number(row.last_revision),
          });
          answers.push({ document_id, refused: null });
        }
        if (gone.length > 0) {
          await recordDeletion(tx, deletions, {
            workspace_id: mover.workspaceId,
            kind: "file_purged",
            at: new Date(),
            items: gone,
          });
        }
        return answers;
      }),
  };
}
