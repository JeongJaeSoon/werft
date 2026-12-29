import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  type SlackMessageRef,
  slackMcpWaitText,
  TERMINAL_TURN_STATUS_VALUES,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type ConnectionWaitDue,
  type ConnectionWaitStore,
  surfaceOutboxSaid,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  endConnectionWait,
  endOldConnectionWaits,
  takeUpConnectionWait,
} from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import { slackOutbox } from "../schema.ts";
import { ownTurn, sessionCleanedUp } from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { linkDetached } from "./detached-threads.ts";
import { agentAccountOn } from "./surface-binding-record.ts";

const inDirectMessage = sql`l.channel_id LIKE 'D%'`;

// Wait `w` with its turn, its session, the thread that answers in and its
// server.
const fromWaits = sql`
  FROM mcp_connection_waits w
  JOIN workspace_mcp_servers sv ON sv.id = w.server_id
    AND sv.deleted_at IS NULL
  JOIN turns t ON t.session_id = w.session_id AND t.sequence = w.turn_sequence
  JOIN sessions s ON s.id = w.session_id
  JOIN agent_releases r ON r.id = s.agent_release_id
  JOIN session_links l ON l.session_id = w.session_id AND l.role = 'primary'
    AND l.closed_at IS NULL AND NOT ${linkDetached()}
  JOIN slack_installations i ON i.id = l.installation_id
    AND i.status <> 'revoked'
  JOIN slack_apps sa ON sa.app_id = i.app_id
  JOIN linked_accounts la ON la.workspace_id = l.workspace_id
    AND la.user_id = w.requester_user_id AND la.provider = 'slack'
    AND la.external_tenant = i.team_id AND la.status = 'active'
  JOIN users u ON u.id = la.user_id`;

/**
 * Whether the account wait `w` is for was connected since it began: the one
 * that had ended, or, where there was none, any its thread may use.
 */
const connectedSince = sql`EXISTS (
  SELECT 1 FROM workspace_mcp_connections c
  WHERE c.server_id = w.server_id AND c.state = 'active'
    AND c.connected_at > w.since
    AND CASE c.subject
      WHEN 'user:' || w.requester_user_id
        THEN ${inDirectMessage} AND coalesce(w.account, 'own') = 'own'
      WHEN 'agent:' || r.agent_id
        THEN coalesce(w.account, 'agent') = 'agent' AND (${inDirectMessage}
          OR w.account IS NOT NULL
          OR EXISTS (SELECT 1 FROM surface_bindings
            WHERE surface_bindings.id = l.surface_binding_id
              AND ${agentAccountOn()}))
      WHEN 'workspace' THEN coalesce(w.account, 'workspace') = 'workspace'
      ELSE false END)`;

/** The work that waits for an account, for the pass that goes on with it. */
export function createPostgresConnectionWaitStore(
  db: Database,
): ConnectionWaitStore {
  return {
    async due(limit) {
      await endOldConnectionWaits(db);
      return rowsOf<{ id: string }>(
        await db.execute(sql`
          SELECT w.id ${fromWaits}
          WHERE w.state = 'going_on' OR (w.state = 'waiting'
            AND t.status IN (${sqlLiterals(TERMINAL_TURN_STATUS_VALUES)})
            AND ${connectedSince})
          ORDER BY w.since, w.id LIMIT ${limit}`),
      ).map(({ id }) => id);
    },

    takeUp: (id) =>
      db.transaction(async (tx) => {
        const [row] = rowsOf<
          Omit<ConnectionWaitDue, "message" | "locale"> & {
            message: unknown;
            locale: UserLocale | null;
            turn: number;
            state: "waiting" | "going_on" | "ended";
            over: boolean;
            done: boolean;
            otherWork: boolean;
          }
        >(
          await tx.execute(sql`
            SELECT w.id, l.workspace_id AS "workspaceId",
              l.agent_id AS "agentId", sv.name AS "serverName",
              w.requester_user_id AS "requesterUserId",
              la.external_user_id AS "requesterSlackUserId",
              sa.id AS "slackAppId", sa.app_id AS "appId",
              i.id AS "installationId", i.team_id AS "teamId",
              l.id AS "linkId", l.channel_id AS "channelId",
              l.thread_id AS "threadTs", w.session_id AS "sessionId",
              w.turn_sequence AS turn,
              (SELECT ag.active_release_id FROM agents ag
                WHERE ag.id = l.agent_id) AS "releaseId",
              t.slack_message AS message, u.locale,
              w.account IS NOT NULL AS again, w.state,
              (s.admission_state IN ('closing', 'closed')
                OR t.status IN ('interrupted', 'cancelled')
                OR ${sessionCleanedUp(sql`w.session_id`)}) AS over,
              EXISTS (
                SELECT 1 FROM receipts rc
                WHERE rc.owner_id = s.owner_id AND rc.created_at > w.since
                  AND rc.operation = 'call_mcp' AND rc.status = 'accepted'
                  AND rc.target_ref->>'session_id' = w.session_id::text
                  AND rc.target_ref->>'turn_id' = w.turn_sequence::text
                  AND rc.result->>'workspace_server_id' = w.server_id::text
              ) AS done,
              EXISTS (
                SELECT 1 FROM turns lt
                WHERE lt.session_id = w.session_id
                  AND lt.sequence > w.turn_sequence
                  AND ${ownTurn(sql`lt`)}) AS "otherWork"
            ${fromWaits}
            WHERE w.id = ${id}::uuid AND w.state IN ('waiting', 'going_on')
            FOR UPDATE OF w`),
        );
        if (row === undefined) {
          await endConnectionWait(tx, id);
          return null;
        }
        const { turn, state, over, done, otherWork, ...wait } = row;
        if (over || done) {
          // Done: the turn itself went on once the account was there.
          await endConnectionWait(tx, id, over ? "ended" : "went_on");
          return null;
        }
        // Taken up before, a later turn may be its own.
        if (state === "waiting" && otherWork) {
          await endConnectionWait(tx, id);
          await tellPassed(tx, wait);
          return null;
        }
        if (state === "waiting") {
          await takeUpConnectionWait(tx, {
            id,
            sessionId: wait.sessionId,
            turn,
          });
        }
        return { ...wait, message: wait.message as SlackMessageRef };
      }),

    end: (id, as) => endConnectionWait(db, id, as),
  };
}

/** Tells the person alone that the talk had moved on, so nothing goes on. */
async function tellPassed(
  tx: Database,
  wait: Omit<ConnectionWaitDue, "message">,
): Promise<void> {
  const locale = wait.locale ?? DEFAULT_USER_LOCALE;
  const direct = wait.channelId.startsWith("D");
  await tx
    .insert(slackOutbox)
    .values({
      id: randomUUID(),
      workspaceId: wait.workspaceId,
      agentId: wait.agentId,
      slackAppId: wait.slackAppId,
      installationId: wait.installationId,
      ...surfaceOutboxSaid({
        kind: direct ? "failure_notice" : "notice",
        body: {
          tells: "tool.passed",
          text: slackMcpWaitText(locale, "passed", {
            server: wait.serverName,
            again: wait.again,
          }),
          locale,
        },
      }),
      channelId: wait.channelId,
      threadTs: wait.threadTs,
      slackUserId: direct ? null : wait.requesterSlackUserId,
      sessionId: wait.sessionId,
      sessionLinkId: wait.linkId,
      dedupeKey: `mcp_passed:${wait.id}`,
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey });
  await wakeSlack(tx, "outbox");
}
