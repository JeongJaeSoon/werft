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
import {
  doneForMessage,
  doneWithMessage,
  expression,
  type HandingSessionParticipation,
  handedInVain,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { SESSION_OVER } from "./handoff-ends.ts";
import { endUnseenLines } from "./handoff-lines.ts";
import { takeUp } from "./handoff-looks.ts";
import { endTold, moveHandoff } from "./handoff-rows.ts";

// How a stop reaches the work handed on: the handoff ends in the stop's own
// transaction, so no answer comes back after it, and the pass then ends the
// session that does the work.

const STOPPED_WORK_LINE =
  "Work you handed to other agents, or split into pieces, was stopped before it was finished, and no answer from it will come. Do not wait for one, and do not say that it is done. Hand it on again only if the new request asks for it. It was:";

const UNDONE_WORK_LINE =
  "Work you handed to other agents, or split into pieces, for the message taken out is below. What they did outside, such as a pull request or a post, is still there: do not say that it was undone. Tell the person which of it is still being done, and what is left of the rest:";

/** How many of them are named; there may be more, and the line says so. */
const STOPPED_WORK_NAMED = 20;

/**
 * What goes ahead of the turn's input of work its session handed on that was
 * stopped with it: said once, to the first turn that takes its input after. One
 * the session was started over since says nothing. Null for none.
 */
async function stoppedLine(
  tx: Database,
  { sessionId, sequence }: { sessionId: string; sequence: number },
): Promise<string | null> {
  const stopped = rowsOf<{ title: string | null; agent: string | null }>(
    await tx.execute(sql`
      SELECT h.title, (SELECT a.name FROM agents a
        WHERE a.id = h.receiver_agent_id) AS agent
      FROM agent_handoffs h JOIN turns t ON t.session_id = h.giver_session_id
        AND t.sequence = ${sequence}
      WHERE h.giver_session_id = ${sessionId}::uuid
        AND h.state = 'ended' AND h.end_reason = 'giver_stopped'
        AND h.ended_at < coalesce(t.delivery_started_at, 'infinity')
        AND NOT EXISTS (SELECT 1 FROM turns told
          WHERE told.session_id = h.giver_session_id
            AND told.sequence <> t.sequence
            AND told.delivery_started_at > h.ended_at
            AND told.delivery_started_at
              < coalesce(t.delivery_started_at, 'infinity')
            AND NOT ${handedInVain(sql.raw("told"))})
        AND NOT EXISTS (SELECT 1 FROM session_stops over
          WHERE over.session_id = h.giver_session_id AND over.kind = 'restart'
            AND over.through_turn >= h.giver_turn_sequence)
      ORDER BY h.created_at, h.id`),
  );
  if (stopped.length === 0) return null;
  const named = stopped
    .slice(0, STOPPED_WORK_NAMED)
    .map(
      ({ title, agent }) =>
        `- ${JSON.stringify(title ?? "")} to ${JSON.stringify(agent ?? "")}`,
    );
  const more = stopped.length - named.length;
  return [
    STOPPED_WORK_LINE,
    ...named,
    ...(more > 0 ? [`- and ${more} more`] : []),
  ].join("\n");
}

/**
 * What goes ahead of the input of a turn that undoes a message taken out: the
 * work handed to other agents for that message, or for it among others, and how
 * each stands. Null where none was, and for any other turn.
 */
async function undoneLine(
  tx: Database,
  { sessionId, sequence }: { sessionId: string; sequence: number },
): Promise<string | null> {
  const handed = rowsOf<{
    title: string | null;
    agent: string | null;
    end_reason: HandoffEndReason | null;
  }>(
    await tx.execute(sql`
      SELECT h.title, h.end_reason, (SELECT a.name FROM agents a
        WHERE a.id = h.receiver_agent_id) AS agent
      FROM turns t JOIN agent_handoffs h ON h.giver_session_id = t.session_id
      WHERE t.session_id = ${sessionId}::uuid AND t.sequence = ${sequence}
        AND ${doneWithMessage(
          expression(sql`h.giver_session_id`),
          expression(sql`h.giver_turn_sequence`),
          expression(sql`(t.requester_auth ->> 'undoes')::int`),
        )}
      ORDER BY h.end_reason IS NOT NULL, h.created_at, h.id`),
  );
  if (handed.length === 0) return null;
  const more = handed.length - STOPPED_WORK_NAMED;
  return [
    UNDONE_WORK_LINE,
    ...handed
      .slice(0, STOPPED_WORK_NAMED)
      .map(
        ({ title, agent, end_reason }) =>
          `- ${JSON.stringify(title ?? "")} to ${JSON.stringify(agent ?? "")}: ${
            end_reason === null
              ? "still being done, as it may be for other messages too"
              : end_reason === "giver_stopped"
                ? "stopped"
                : "over"
          }`,
      ),
    ...(more > 0 ? [`- and ${more} more`] : []),
  ].join("\n");
}

/** What goes ahead of the turn's input of stopped work its session handed on. */
export async function stoppedHandoffsLine(
  tx: Database,
  turn: { sessionId: string; sequence: number },
): Promise<string | null> {
  const lines = [await stoppedLine(tx, turn), await undoneLine(tx, turn)];
  const said = lines.filter((line) => line !== null);
  return said.length === 0 ? null : said.join("\n\n");
}

/**
 * Ends the handoffs `which` picks out that still go on. As `giver_stopped`,
 * what has ended is told to no one from here either, but where the giver
 * `hears` it. Held in id order, after
 * the sessions the caller holds. True when there was any.
 */
export async function stopHandoffs(
  tx: Database,
  which: SQL,
  reason: HandoffEndReason,
  hears = false,
): Promise<boolean> {
  const going = ne(agentHandoffs.state, "ended");
  const stopped = await tx
    .select()
    .from(agentHandoffs)
    .where(
      and(
        which,
        reason === "giver_stopped" && !hears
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

/**
 * A stop of a session, or its restart, ends what it handed on and is still
 * being done. What came back before a stop waits for the word that takes the
 * session on (session-rest.ts); one started over hears of none.
 */
export const stopsHandedOn: HandingSessionParticipation = {
  handingSessionStopped: (
    tx,
    {
      sessionId,
      askedBy,
      asked,
      forgets,
    }: {
      sessionId: string;
      askedBy: string | null;
      asked?: number;
      forgets?: true;
    },
  ) =>
    stopHandoffs(
      tx,
      sql`${agentHandoffs.giverSessionId} = ${sessionId}::uuid
        ${askedBy === null ? sql`` : sql`AND ${agentHandoffs.askedByUserId} = ${askedBy}::uuid`}
        ${
          asked === undefined
            ? sql``
            : sql`AND ${doneForMessage(
                expression(sql`${sessionId}::uuid`),
                expression(sql`agent_handoffs.giver_turn_sequence`),
                expression(sql`${asked}::int`),
              )}`
        }`,
      "giver_stopped",
      forgets !== true,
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
 * An owner hides a conversation: what was handed on from it, or done for one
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
  await stopsHandedOn.handingSessionStopped(tx, {
    sessionId,
    askedBy: null,
    forgets: true,
  });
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
