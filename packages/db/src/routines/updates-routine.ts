import { type SQL, sql } from "drizzle-orm";
import { routines } from "./schema.ts";

/** The routine that updates a repository's packages, as one JSON value. */
export const updatesRoutine = (workspaceId: string, repositoryId: SQL): SQL =>
  sql`SELECT jsonb_build_object('routineId', q.id, 'agentId', q.agent_id,
      'schedule', q.schedule, 'timeZone', q.time_zone,
      'channelId', q.channel_id, 'on', q.state = 'on')
    FROM ${routines} q
    WHERE q.workspace_id = ${workspaceId}::uuid
      AND q.updates_repository_id = ${repositoryId}
      AND q.state <> 'deleted'`;
