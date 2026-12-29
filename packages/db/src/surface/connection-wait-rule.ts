// Whether work that waits for an account would go on once it is connected: the
// one judgement, read by what promises it (standing-rows.ts), what lists it
// and what goes on with it (connection-waits.ts).
import { and, eq, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { insideAgent, memberSignsIn } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { sessionLinks, turns } from "../schema.ts";
import {
  type AccountWaitsParticipation,
  carryingOnNeedsPerson,
  expression,
  otherWorkSince,
  requesterRootOf,
  sessionCleanedUp,
  sessionRests,
  workGoing,
  workStopped,
} from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { agentAccountOn, bindingNowOf } from "./channel-agent-account.ts";
import { linkDetached } from "./detached-threads.ts";

/** Whose account of a server it is: the asker's own, or one shared. */
export type McpAccountOwner = "own" | "agent" | "workspace";

/**
 * Wait `w` with the turn that began its work, its session, the thread that
 * answers in and its server: none of a wait one of them is gone for.
 */
export const fromWaits = () => sql`
  FROM mcp_connection_waits w
  JOIN workspace_mcp_servers sv ON sv.id = w.server_id
    AND sv.deleted_at IS NULL AND sv.network IS DISTINCT FROM 'unchecked'
  JOIN turns t ON t.session_id = w.session_id AND t.sequence = w.turn_sequence
  JOIN sessions s ON s.id = w.session_id
  JOIN agent_releases r ON r.id = s.agent_release_id
  JOIN agents ag ON ag.id = r.agent_id AND ag.status <> 'archived'
  JOIN session_links l ON l.session_id = w.session_id AND l.role = 'primary'
    AND l.closed_at IS NULL AND NOT ${linkDetached()}
  JOIN slack_installations i ON i.id = l.installation_id
    AND i.status <> 'revoked'
  JOIN slack_apps sa ON sa.app_id = i.app_id
  JOIN linked_accounts la ON la.workspace_id = l.workspace_id
    AND la.user_id = w.requester_user_id AND la.provider = 'slack'
    AND la.external_tenant = i.team_id AND la.status = 'active'
  JOIN users u ON u.id = la.user_id`;

const work = () =>
  [expression(sql`w.session_id`), expression(sql`w.turn_sequence`)] as const;

/** Whether the work of `w` is at it still. */
export const waitWorkGoing = () => workGoing(...work());

/**
 * Nothing goes on with the work of `w`, whatever is connected: a connection is
 * no word of a person's, which a session that rests waits for.
 */
export const waitWorkOver = () => sql`(
  w.needs_person IS NOT DISTINCT FROM 'stopped'
  OR s.admission_state IN ('closing', 'closed') OR s.source_deleted_at IS NOT NULL
  OR ${sessionCleanedUp(sql`w.session_id`)}
  OR ${workStopped(...work())} OR ${sessionRests(sql`w.session_id`)}
  OR EXISTS (SELECT 1 FROM agent_workspace_mcp_servers_off off
    WHERE off.agent_id = r.agent_id AND off.server_id = w.server_id))`;

/**
 * Whether someone from outside is heard in the work turn `asked` began, so that
 * only a person's word goes on with it: judged as for a wait that wakes a
 * session (wait-wakes.ts), by every turn the session ran. Kept with the wait
 * (`needs_person`), for what reads it in SQL.
 */
export async function workHeardOutside(
  db: Database,
  work: { sessionId: string; asked: number },
): Promise<boolean> {
  const { sessionId, asked } = work;
  const [turn] = await db
    .select({
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
    })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, asked)));
  if (turn === undefined) return true;
  const root = requesterRootOf(turn);
  return carryingOnNeedsPerson(db, { sessionId, root });
}

/** Whether the talk of `w` moved on to other work. */
export const waitMovedOn = () => otherWorkSince(...work(), sql`w.since`);

// The channel its thread is in, as its binding stands now.
const inChannel = (holds: SQL) => sql`EXISTS (
  SELECT 1 FROM surface_bindings
  WHERE surface_bindings.id = ${bindingNowOf(alias(sessionLinks, "l"))}
    AND ${holds})`;

/**
 * Whether an account of `account` mends what `w` waits for, and is one the work
 * would use where it is: the one that had ended, or, where there was none, any
 * the server and its thread take. How a call is judged further, as by who sees
 * the session, is asked as it goes on (`accountsOfWork`).
 */
export const waitMendedBy = (db: Database, account: McpAccountOwner) => {
  const named = sqlLiterals([account]);
  const layer = sqlLiterals([account === "own" ? "user" : account]);
  const inDirectMessage = sql`l.channel_id LIKE 'D%'`;
  const inside = (person: SQL) =>
    insideAgent(db, sql`l.workspace_id`, person, sql`r.agent_id`);
  const used = {
    own: sql`${inDirectMessage} AND s.created_by_user_id = w.requester_user_id`,
    agent: sql`CASE WHEN ${inDirectMessage}
      THEN ${inside(sql`w.requester_user_id`)}
        AND (s.created_by_user_id IS NULL OR ${inside(sql`s.created_by_user_id`)})
      ELSE ${inChannel(sql`${agentAccountOn()}
        AND surface_bindings.agent_account_guest_paused_at IS NULL`)} END`,
    workspace: sql`(${inDirectMessage}
      OR NOT ${inChannel(sql`surface_bindings.external_shared`)})`,
  }[account];
  return sql`(coalesce(w.account, ${named}) = ${named}
    AND (sv.connection_layers IS NULL OR ${layer} = ANY(sv.connection_layers))
    AND ${used})`;
};

/** Whether `w` waits still, and its work would go on with an account. */
export const waitGoesOn = (db: Database) => sql`(
  w.state = 'waiting' AND w.expires_at > now() AND w.needs_person IS NULL
  AND ${memberSignsIn(sql`l.workspace_id`, sql`w.requester_user_id`)}
  AND NOT ${waitWorkOver()} AND NOT ${waitMovedOn()}
  AND (${waitMendedBy(db, "own")} OR ${waitMendedBy(db, "agent")}
    OR ${waitMendedBy(db, "workspace")}))`;

/** The same of wait `id`, which names no row of `w`. */
export const connectionWaitGoesOn = (db: Database, id: SQL) => sql`EXISTS (
  SELECT 1 ${fromWaits()} WHERE w.id = ${id} AND ${waitGoesOn(db)})`;

/**
 * Whether wait `id`, taken up, may still be gone on with: neither stopped nor
 * overtaken by other work since.
 */
export async function takenUpStands(
  db: Database,
  id: string,
): Promise<boolean> {
  const stands = await db.execute(sql`
    SELECT 1 ${fromWaits()} WHERE w.id = ${id}::uuid AND w.state = 'going_on'
      AND NOT ${waitWorkOver()} AND NOT ${waitMovedOn()}`);
  return rowsOf(stands).length > 0;
}

/**
 * The part work that waits for an account has in a stop: what is taken up by
 * then is not queued either (`takenUpStands`). The stop itself would have the
 * session rest, and nothing go on: so how many would have is read before it.
 */
export const stopsAccountWaits: AccountWaitsParticipation = {
  accountWaitsStopped,
};

async function accountWaitsStopped(
  tx: Database,
  stop: { sessionId: string; askedBy: string | null },
): Promise<number> {
  const { sessionId, askedBy } = stop;
  const ofStop = (w: SQL) => sql`(${w}.session_id = ${sessionId}::uuid
    AND ${w}.state IN ('waiting', 'going_on')
    ${askedBy === null ? sql`` : sql`AND ${w}.requester_user_id = ${askedBy}::uuid`})`;
  const rows = rowsOf<{ stopped: boolean }>(
    await tx.execute(sql`
      WITH going AS (
        SELECT w.id ${fromWaits()} WHERE ${ofStop(sql`w`)}
          AND (${waitGoesOn(tx)}
            OR (w.state = 'going_on' AND NOT ${waitWorkOver()})))
      UPDATE mcp_connection_waits kept SET needs_person = 'stopped'
      WHERE ${ofStop(sql`kept`)}
      RETURNING kept.id IN (SELECT going.id FROM going) AS stopped`),
  );
  return rows.filter(({ stopped }) => stopped).length;
}
