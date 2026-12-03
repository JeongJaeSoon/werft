import { type SQL, sql } from "drizzle-orm";
import { memoryWorkspaceSettings } from "../schema.ts";

/** A workspace's ceiling on its agents' memory access; no row is read-write. */
export const memoryCeilingOf = (workspaceId: SQL | unknown) =>
  sql<string>`coalesce((SELECT c.access_ceiling FROM ${memoryWorkspaceSettings} c WHERE c.workspace_id = ${workspaceId}), 'read_write')`;
