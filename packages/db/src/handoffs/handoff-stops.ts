import type {
  HandoffEndReason,
  HandoffId,
  SessionId,
} from "@werft-ai/contracts";
import type { StoppedHandoff } from "@werft-ai/platform";
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { uuidIn } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agentHandoffs } from "../schema.ts";
import type { HandingSessionParticipation } from "../sessions/index.ts";
import { SESSION_OVER } from "./handoff-ends.ts";
import { endUnseenLines } from "./handoff-lines.ts";
import { takeUp } from "./handoff-looks.ts";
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

/** What those `which` picks had handed on ends, and the lines not up yet. */
async function stopGivers(tx: Database, which: SQL): Promise<void> {
  await stopHandoffs(tx, which, "giver_stopped");
  await endUnseenLines(tx, which);
}

/** An emergency stop of a channel: what was handed on from there. */
export const stopChannelHandoffs = (
  tx: Database,
  from: { sessionIds: readonly string[]; conversationIds: SQL },
): Promise<void> =>
  stopGivers(
    tx,
    sql`(${uuidIn(sql`${agentHandoffs.giverSessionId}`, from.sessionIds)}
      OR ${agentHandoffs.conversationId} IN (${from.conversationIds}))`,
  );

/**
 * An admin hides a conversation: what was handed on from it, or done for one
 * by a session hidden with it, goes on no more, and no word of it comes back.
 */
export const stopHiddenHandoffs = (
  tx: Database,
  hidden: { topics: SQL; sessionIds: readonly string[] },
): Promise<boolean> =>
  stopHandoffs(
    tx,
    sql`(${agentHandoffs.giverTopicId} IN (${hidden.topics})
      OR ${uuidIn(sql`${agentHandoffs.giverSessionId}`, hidden.sessionIds)}
      OR ${uuidIn(sql`${agentHandoffs.receiverSessionId}`, hidden.sessionIds)})`,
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
  await stopGivers(
    tx,
    sql`${inWorkspace} AND ${agentHandoffs.giverAgentId} = ${agentId}::uuid`,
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
): Promise<void> =>
  stopGivers(tx, sql`${agentHandoffs.workspaceId} = ${workspaceId}::uuid`);

/** What sessions that are over handed on, whatever ended them. */
export const ofEndedGivers = (
  db: Database,
  limit: number,
): Promise<HandoffId[]> =>
  takeUp(
    db,
    {
      joins: sql`JOIN sessions s ON s.id = u.giver_session_id`,
      which: sql`(u.state <> 'ended'
          OR (u.end_told_at IS NULL AND u.end_reason <> 'giver_stopped'))
        AND ${SESSION_OVER}`,
    },
    limit,
  );

/** Ends all that the session of the handoff's giver, which is over, handed on. */
export async function stopWorkOfEndedGiver(
  tx: Database,
  id: HandoffId,
): Promise<void> {
  const [handoff] = await tx
    .select({ sessionId: agentHandoffs.giverSessionId })
    .from(agentHandoffs)
    .where(eq(agentHandoffs.id, id));
  const sessionId = handoff?.sessionId ?? null;
  if (sessionId === null) return;
  await stopsHandedOn.handingSessionStopped(tx, { sessionId, askedBy: null });
}

/** The stopped handoffs whose session is still to be ended. */
export async function stoppedToEnd(
  db: Database,
  limit: number,
): Promise<StoppedHandoff[]> {
  const which = sql`u.state = 'ended' AND u.end_told_at IS NULL
    AND u.end_reason = 'giver_stopped'`;
  const due = await takeUp(db, { which }, limit);
  return db
    .select({
      id: agentHandoffs.id,
      sessionId: sql<SessionId>`${agentHandoffs.receiverSessionId}`,
    })
    .from(agentHandoffs)
    .where(inArray(agentHandoffs.id, due));
}
