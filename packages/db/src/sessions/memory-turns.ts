import {
  type MemoryAccess,
  requesterKindSchema,
  SESSION_SHARE_SCOPE_VALUES,
  type SessionShareScope,
} from "@werft-ai/contracts";
import { turnMemoryAccess } from "@werft-ai/platform";
import { and, eq, isNull, sql } from "drizzle-orm";
import { agentIdOfRelease, agentMemoryAccessOf } from "../agents/index.ts";
import { memoryCeilingOf } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import { attempts, sessions, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import type { SessionPlaceParticipation } from "./workspace-mcp-egress.ts";
import { requesterSlackKindOf } from "./workspace-mcp-egress.ts";

/**
 * What a memory harvest reads of the turn that ends it: how the turn was
 * judged and what it came from, the attempt it was handed to, whether that
 * attempt was handed the folder and whether its session has handed a later
 * turn out, and its session's workspace, agent and variables. Null when the
 * session has no such turn.
 */
export async function memoryTurnOf(
  db: Database,
  sessionId: string,
  sequence: number,
) {
  const [row] = await db
    .select({
      workspaceId: sessions.workspaceId,
      agentId: agentIdOfRelease(sessions.agentReleaseId),
      memoryAccess: turns.memoryAccess,
      attemptId: turns.attemptId,
      mounted: sql<boolean>`${attempts.memoryMountedAt} IS NOT NULL`,
      later: sql<boolean>`EXISTS (SELECT 1 FROM turns later
        WHERE later.session_id = ${turns.sessionId}
          AND later.sequence > ${turns.sequence}
          AND later.started_at IS NOT NULL)`,
      sources: turns.sources,
      envStart: sessions.envStart,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .leftJoin(attempts, eq(attempts.id, turns.attemptId))
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)))
    .limit(1);
  return row ?? null;
}

/** Records that the attempt was handed its agent's memory folder; the first time stays. */
/**
 * Locks the session's row, as a close does, and answers whether it is still
 * open: a closed session keeps nothing for a later attempt.
 */
export async function lockSessionUnlessClosed(
  db: Database,
  sessionId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ admissionState: sessions.admissionState })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .for("update");
  return row !== undefined && row.admissionState !== "closed";
}

export async function markMemoryMounted(db: Database, attemptId: string) {
  await db
    .update(attempts)
    .set({ memoryMountedAt: sql`now()` })
    .where(and(eq(attempts.id, attemptId), isNull(attempts.memoryMountedAt)));
}

/**
 * Whose memory folder a session's attempts mount, and the agent's setting
 * beside the workspace ceiling. Null when the session, its workspace or its
 * agent is not there.
 */
export async function memorySessionOf(db: Database, sessionId: string) {
  const [row] = rowsOf<{
    workspace_id: string | null;
    agent_id: string | null;
    agent_access: MemoryAccess | null;
    ceiling: MemoryAccess;
  }>(
    await db.execute(sql`
      SELECT s.workspace_id,
        ${agentIdOfRelease(sql`s.agent_release_id`)} AS agent_id,
        ${agentMemoryAccessOf(agentIdOfRelease(sql`s.agent_release_id`))} AS agent_access,
        ${memoryCeilingOf(sql`s.workspace_id`)} AS ceiling
      FROM ${sessions} s
      WHERE s.id = ${sessionId}`),
  );
  if (
    !row ||
    row.workspace_id === null ||
    row.agent_id === null ||
    row.agent_access === null
  ) {
    return null;
  }
  return {
    workspaceId: row.workspace_id,
    agentId: row.agent_id,
    agentAccess: row.agent_access,
    ceiling: row.ceiling,
  };
}

const SCOPES: readonly string[] = SESSION_SHARE_SCOPE_VALUES;

/**
 * How the agent's memory folder reaches a turn handed out now, judged on
 * what the session and the turn say of its place. A session with no agent
 * or workspace has no folder.
 */
export async function memoryAccessAtHandOut(
  tx: Database,
  input: {
    session: typeof sessions.$inferSelect;
    turn: typeof turns.$inferSelect;
  },
  participation: Pick<SessionPlaceParticipation, "place">,
): Promise<MemoryAccess> {
  const { session, turn } = input;
  if (session.workspaceId === null || session.agentReleaseId === null) {
    return "off";
  }
  const [row] = rowsOf<{
    agent_id: string | null;
    agent_access: MemoryAccess | null;
    ceiling: MemoryAccess;
    scope: string | null;
    earlier_below: boolean;
  }>(
    await tx.execute(sql`
      SELECT handed.agent_id,
        ${agentMemoryAccessOf(sql`handed.agent_id`)} AS agent_access,
        ${memoryCeilingOf(session.workspaceId)} AS ceiling,
        (SELECT sh.scope FROM session_shares sh
          WHERE sh.session_id = ${session.id}) AS scope,
        EXISTS (SELECT 1 FROM turns e
          WHERE e.session_id = ${session.id} AND e.id <> ${turn.id}
            AND e.started_at IS NOT NULL
            AND e.memory_access IS DISTINCT FROM 'read_write') AS earlier_below
      FROM (SELECT ${agentIdOfRelease(session.agentReleaseId)} AS agent_id) handed`),
  );
  if (!row || row.agent_id === null || row.agent_access === null) return "off";
  const scope = row.scope ?? "workspace";
  return turnMemoryAccess({
    agentAccess: row.agent_access,
    ceiling: row.ceiling,
    scope: SCOPES.includes(scope) ? (scope as SessionShareScope) : "unknown",
    requesterKind:
      requesterKindSchema.safeParse(turn.requesterKind).data ?? "unknown",
    slackUserKind: requesterSlackKindOf(turn.requesterAuth),
    slackPlace: await participation.place(tx, {
      sessionId: session.id,
      agentId: row.agent_id,
      parentConversationId: session.parentConversationId,
    }),
    preview: session.preview,
    conversation: false,
    earlierBelowReadWrite: row.earlier_below,
  });
}
