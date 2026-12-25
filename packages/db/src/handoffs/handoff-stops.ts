import {
  CLOSING_ADMISSION_STATES,
  type HandoffEndReason,
  type SessionId,
} from "@werft-ai/contracts";
import type { StoppedHandoff } from "@werft-ai/platform";
import { and, asc, eq, isNull, ne, or, type SQL, sql } from "drizzle-orm";
import { uuidIn } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agentHandoffs } from "../schema.ts";
import type { HandingSessionParticipation } from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { endTold, moveHandoff } from "./handoff-rows.ts";

// How a stop reaches the work handed on: the handoff ends in the stop's own
// transaction, so no answer comes back after it, and the pass then ends the
// session that does the work.

/**
 * Ends the handoffs `which` picks out that still go on. As `giver_stopped`,
 * what has ended is told to no one from here either. Held in id order, after
 * the sessions the caller holds. True when there was any.
 */
export async function stopHandoffs(
  tx: Database,
  which: SQL,
  reason: HandoffEndReason,
): Promise<boolean> {
  const going = ne(agentHandoffs.state, "ended");
  const stopped = await tx
    .select()
    .from(agentHandoffs)
    .where(
      and(
        which,
        reason === "giver_stopped"
          ? or(
              going,
              and(
                isNull(agentHandoffs.endToldAt),
                ne(agentHandoffs.endReason, reason),
              ),
            )
          : going,
      ),
    )
    .orderBy(asc(agentHandoffs.id))
    .for("update");
  for (const handoff of stopped) {
    if (handoff.state === "ended") await endTold(tx, handoff);
    else await moveHandoff(tx, handoff, { state: "ended", reason });
  }
  return stopped.length > 0;
}

/** A stop of a session, or its restart, ends what it handed on. */
export const stopsHandedOn: HandingSessionParticipation = {
  handingSessionStopped: (tx, { sessionId, askedBy }) =>
    stopHandoffs(
      tx,
      sql`${agentHandoffs.giverSessionId} = ${sessionId}::uuid
        ${askedBy === null ? sql`` : sql`AND ${agentHandoffs.askedByUserId} = ${askedBy}::uuid`}`,
      "giver_stopped",
    ),
};

/** An emergency stop of a channel: what was handed on from there. */
export const stopChannelHandoffs = (
  tx: Database,
  from: { sessionIds: readonly string[]; conversationIds: SQL },
): Promise<boolean> =>
  stopHandoffs(
    tx,
    sql`(${uuidIn(sql`${agentHandoffs.giverSessionId}`, from.sessionIds)}
      OR ${agentHandoffs.conversationId} IN (${from.conversationIds}))`,
    "giver_stopped",
  );

/**
 * An emergency stop of an agent, or its deletion: what it handed on ends with
 * it, and whoever handed it work is told that it will not be done.
 */
export async function stopAgentHandoffs(
  tx: Database,
  {
    workspaceId,
    agentId,
    deleted,
  }: { workspaceId: string; agentId: string; deleted: boolean },
): Promise<void> {
  const inWorkspace = sql`${agentHandoffs.workspaceId} = ${workspaceId}::uuid`;
  await stopHandoffs(
    tx,
    sql`${inWorkspace} AND ${agentHandoffs.giverAgentId} = ${agentId}::uuid`,
    "giver_stopped",
  );
  await stopHandoffs(
    tx,
    sql`${inWorkspace} AND ${agentHandoffs.receiverAgentId} = ${agentId}::uuid`,
    deleted ? "agent_unavailable" : "stopped",
  );
}

export const stopWorkspaceHandoffs = (
  tx: Database,
  workspaceId: string,
): Promise<boolean> =>
  stopHandoffs(
    tx,
    sql`${agentHandoffs.workspaceId} = ${workspaceId}::uuid`,
    "giver_stopped",
  );

/** Ends what sessions that are over handed on, whatever ended them. */
export async function stopWorkOfEndedGivers(
  db: Database,
  limit: number,
): Promise<void> {
  const over = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT DISTINCT s.id::text AS id FROM agent_handoffs h
      JOIN sessions s ON s.id = h.giver_session_id
      WHERE (h.state <> 'ended'
          OR (h.end_told_at IS NULL AND h.end_reason <> 'giver_stopped'))
        AND (s.admission_state IN (${sqlLiterals(CLOSING_ADMISSION_STATES)})
          OR s.source_deleted_at IS NOT NULL)
      LIMIT ${limit}`),
  );
  for (const { id } of over) {
    await db.transaction((tx) =>
      stopsHandedOn.handingSessionStopped(tx, { sessionId: id, askedBy: null }),
    );
  }
}

/** The stopped handoffs whose session is still to be ended. */
export async function stoppedToEnd(
  db: Database,
  limit: number,
): Promise<StoppedHandoff[]> {
  const rows = await db
    .select({
      id: agentHandoffs.id,
      sessionId: sql<SessionId>`${agentHandoffs.receiverSessionId}`,
    })
    .from(agentHandoffs)
    .where(
      and(
        eq(agentHandoffs.state, "ended"),
        isNull(agentHandoffs.endToldAt),
        eq(agentHandoffs.endReason, "giver_stopped"),
      ),
    )
    .orderBy(asc(agentHandoffs.endedAt))
    .limit(limit);
  return rows;
}
