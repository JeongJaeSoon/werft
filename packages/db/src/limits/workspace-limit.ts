import {
  type WorkspaceLimitMode,
  workspaceLimitModeSchema,
} from "@werft-ai/contracts";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { events, sessionEventArchives } from "../schema.ts";
import {
  type ArchiveChunkRow,
  type ArchivedEventCache,
  sessionEventArchiveColumns,
} from "../sessions/index.ts";

/**
 * The workspace limit mode the attempt's backend reported: its event, or the
 * archive once the event was archived.
 */
export async function readWorkspaceLimitMode(
  tx: Database,
  sessionId: string,
  attempt: { id: string; startedAt: Date } | undefined,
  archive: Pick<ArchivedEventCache, "lines"> | undefined,
): Promise<WorkspaceLimitMode | undefined> {
  if (attempt === undefined) return;
  const [classification] = await tx
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.sessionId, sessionId),
        eq(events.attemptId, attempt.id),
        eq(events.type, "system"),
        sql`${events.payload}->>'subtype' = 'workspace_limit_mode'`,
      ),
    )
    .orderBy(desc(events.id))
    .limit(1);
  const parsed = workspaceLimitModeSchema.safeParse(classification?.payload);
  if (parsed.success) return parsed.data;
  if (classification !== undefined || archive === undefined) return;
  const chunks = await tx
    .select(sessionEventArchiveColumns)
    .from(sessionEventArchives)
    .where(
      and(
        eq(sessionEventArchives.sessionId, sessionId),
        gte(sessionEventArchives.lastCreatedAt, attempt.startedAt),
      ),
    )
    .orderBy(desc(sessionEventArchives.fromId));
  return readArchivedWorkspaceLimit(archive, chunks, attempt);
}

export async function readArchivedWorkspaceLimit(
  archive: Pick<ArchivedEventCache, "lines"> | undefined,
  chunks: readonly (ArchiveChunkRow & { lastCreatedAt: Date })[],
  attempt: { id: string; startedAt: Date },
): Promise<WorkspaceLimitMode | undefined> {
  if (archive === undefined) return;
  try {
    for (const chunk of chunks) {
      if (chunk.lastCreatedAt < attempt.startedAt) continue;
      const lines = await archive.lines(chunk);
      for (let index = lines.length - 1; index >= 0; index--) {
        const line = lines[index]?.line;
        if (line === undefined) continue;
        const event = JSON.parse(line) as {
          type?: string;
          attempt_id?: string;
          payload?: { subtype?: string } | null;
        } | null;
        if (
          event?.attempt_id !== attempt.id ||
          event.type !== "system" ||
          event.payload?.subtype !== "workspace_limit_mode"
        )
          continue;
        const parsed = workspaceLimitModeSchema.safeParse(event.payload);
        return parsed.success ? parsed.data : undefined;
      }
    }
  } catch {
    // Optional diagnostics must not prevent reading the session itself.
    return;
  }
}
