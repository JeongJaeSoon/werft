import type { MemoryHarvestRefusalItem } from "@werft-ai/contracts";
import type { MemoryRefusalListStore } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  decodeMemoryRefusalCursor,
  encodeMemoryRefusalCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

type PageRow = {
  path: string;
  body_sha256: string;
  reason: MemoryHarvestRefusalItem["reason"];
  first_at: Date | string;
  last_at: Date | string;
  cursor_at: string;
};

const iso = (value: Date | string) => new Date(value).toISOString();

export function createPostgresMemoryRefusalListStore(
  db: Database,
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
            SELECT r.path, r.body_sha256, r.reason, r.first_at, r.last_at,
              r.last_at::text AS cursor_at
            FROM memory_harvest_refusals r
            WHERE r.workspace_id = ${input.workspaceId}::uuid
              AND r.agent_id = ${input.agentId}::uuid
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
  };
}
