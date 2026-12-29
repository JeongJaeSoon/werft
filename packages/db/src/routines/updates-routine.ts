import { type SQL, sql } from "drizzle-orm";
import { routines } from "./schema.ts";

/** The row of the routine that updates a repository's packages. */
export const updatesRoutine = (workspaceId: string, repositoryId: SQL): SQL =>
  sql`SELECT q.* FROM ${routines} q
    WHERE q.workspace_id = ${workspaceId}::uuid
      AND q.updates_repository_id = ${repositoryId}
      AND q.state <> 'deleted'`;
