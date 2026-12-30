import type {
  MemoryHarvestRefusalItem,
  MemoryHeldRevisionItem,
} from "@werft-ai/contracts";
import type {
  DeletionRecords,
  MemoryHeldReader,
  MemoryRefusalListStore,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  memoryFileToldTo,
  memoryRefusalToldTo,
  sessionShownTo,
  userDisplayName,
} from "../access-control/index.ts";
import { memoryHiddenWith } from "../conversations/index.ts";
import {
  decodeMemoryHeldCursor,
  decodeMemoryRefusalCursor,
  encodeMemoryHeldCursor,
  encodeMemoryRefusalCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { refusalKeySql } from "./folder.ts";
import { shownFiles } from "./line-sessions.ts";
import { eraseMemoryRevision } from "./memory-store.ts";

type PageRow = {
  path: string;
  body_sha256: string;
  reason: MemoryHarvestRefusalItem["reason"];
  cause: MemoryHarvestRefusalItem["cause"];
  first_at: Date | string;
  last_at: Date | string;
  cursor_at: string;
};

type HeldRow = {
  document_id: string;
  path: string;
  revision: number;
  cause: MemoryHeldRevisionItem["cause"];
  author_session_id: string | null;
  author_turn_id: number | string | null;
  created_at: Date | string;
  erased_at: Date | string | null;
  erased_by: string | null;
  erased_by_name: string | null;
  cursor_at: string;
};

const iso = (value: Date | string) => new Date(value).toISOString();

// A revision outside its folder, with why: a size refusal under its path and
// body hash is the one harvest records for a revision it held apart; any other
// was held for what its text looked like. Of a folder the viewer is told of
// alone. The session and turn that wrote it are named to a viewer who may see
// the session.
const heldRows = (
  db: Database,
  { workspaceId, agentId, viewer }: MemoryHeldReader,
  where: SQL,
  extra: SQL = sql``,
) => sql`
  SELECT d.id AS document_id, d.path, v.revision,
    CASE WHEN EXISTS (
      SELECT 1 FROM memory_harvest_refusals r
      WHERE r.agent_id = d.agent_id AND r.path = d.path
        AND r.reason = 'size'
        AND r.body_sha256 = CASE WHEN r.folder_id IS NULL THEN v.body_sha256
          WHEN r.folder_id = d.folder_id THEN ${refusalKeySql(sql`d.folder_id`, sql`v.body_sha256`)} END
    ) THEN 'held_apart' ELSE 'instructions' END AS cause,
    ${sessions.id} AS author_session_id,
    CASE WHEN ${sessions.id} IS NOT NULL THEN v.author_turn_id END AS author_turn_id,
    v.created_at,
    v.erased_at, v.erased_by,
    ${userDisplayName(sql`v.erased_by`)} AS erased_by_name,
    v.created_at::text AS cursor_at${extra}
  FROM memory_revisions v
  JOIN memory_documents d ON d.id = v.document_id
  LEFT JOIN ${sessions} ON ${sessions.id} = v.author_session_id
    AND ${sessionShownTo(db, viewer)}
  WHERE d.workspace_id = ${workspaceId}::uuid
    AND d.scope IN ('agent', 'folder')
    AND d.agent_id = ${agentId}::uuid
    AND ${memoryFileToldTo(db, viewer, sql`d`)}
    AND v.scan_status = 'quarantined'
    AND NOT ${memoryHiddenWith(sql`v.author_session_id`)}
    ${where}`;

const heldItem = (row: HeldRow): MemoryHeldRevisionItem => ({
  document_id: row.document_id,
  path: row.path,
  revision: Number(row.revision),
  cause: row.cause,
  session_id: row.author_session_id,
  turn_id: row.author_turn_id === null ? null : Number(row.author_turn_id),
  created_at: iso(row.created_at),
  erased_at: row.erased_at === null ? null : iso(row.erased_at),
  erased_by:
    row.erased_by === null
      ? null
      : { id: row.erased_by, name: row.erased_by_name ?? "" },
});

export function createPostgresMemoryRefusalListStore(
  db: Database,
  deletions: DeletionRecords,
): MemoryRefusalListStore {
  return {
    async page(input) {
      const cursor = input.cursor
        ? decodeMemoryRefusalCursor(input.cursor)
        : null;
      const rows = rowsOf<PageRow>(
        await db
          .execute(
            sql`
            SELECT r.path, r.body_sha256, r.reason, r.cause, r.first_at,
              r.last_at, r.last_at::text AS cursor_at
            FROM memory_harvest_refusals r
            WHERE r.workspace_id = ${input.workspaceId}::uuid
              AND r.agent_id = ${input.agentId}::uuid
              AND ${memoryRefusalToldTo(db, input.viewer, sql`r`)}
              AND NOT ${memoryHiddenWith(sql`r.session_id`)}
              ${
                cursor === null
                  ? sql``
                  : sql`AND (r.last_at, r.path, r.body_sha256) < (${cursor.last_at}::timestamptz, ${cursor.path}, ${cursor.sha})`
              }
            ORDER BY r.last_at DESC, r.path DESC, r.body_sha256 DESC
            LIMIT ${input.limit + 1}`,
          )
          .catch(rethrowCursorCastError),
      );
      const page = rows.slice(0, input.limit);
      const last = page[page.length - 1];
      return {
        items: page.map((row) => ({
          path: row.path,
          reason: row.reason,
          cause: row.cause ?? null,
          first_at: iso(row.first_at),
          last_at: iso(row.last_at),
        })),
        nextCursor:
          rows.length > input.limit && last
            ? encodeMemoryRefusalCursor({
                last_at: last.cursor_at,
                path: last.path,
                sha: last.body_sha256,
              })
            : null,
      };
    },

    async heldPage(input) {
      const cursor = input.cursor ? decodeMemoryHeldCursor(input.cursor) : null;
      const rows = rowsOf<HeldRow>(
        await db
          .execute(
            sql`${heldRows(
              db,
              input,
              cursor === null
                ? sql``
                : sql`AND (v.created_at, d.id, v.revision) < (${cursor.created_at}::timestamptz, ${cursor.document_id}::uuid, ${cursor.revision})`,
            )}
            ORDER BY v.created_at DESC, d.id DESC, v.revision DESC
            LIMIT ${input.limit + 1}`,
          )
          .catch(rethrowCursorCastError),
      );
      const page = rows.slice(0, input.limit);
      const last = page[page.length - 1];
      return {
        items: page.map(heldItem),
        nextCursor:
          rows.length > input.limit && last
            ? encodeMemoryHeldCursor({
                created_at: last.cursor_at,
                document_id: last.document_id,
                revision: Number(last.revision),
              })
            : null,
      };
    },

    async held(input) {
      const [row] = rowsOf<HeldRow & { body: string }>(
        await db.execute(
          heldRows(
            db,
            input,
            sql`AND d.id = ${input.documentId}::uuid AND v.revision = ${input.revision}`,
            sql`, v.body`,
          ),
        ),
      );
      if (row === undefined) return null;
      const text = { ...input, body: row.body };
      const { body } = (
        await shownFiles(db, input.agentId, [row.document_id], async () => [
          text,
        ])
      ).get(row.document_id) ?? { body: row.body };
      return { ...heldItem(row), body: body ?? "" };
    },

    // The server writes each session's index within what the engine loads
    // (`memoryIndexOf`), so there is no index file to measure.
    index: async () => null,

    erase: (input) => eraseMemoryRevision(db, deletions, input),
  };
}
