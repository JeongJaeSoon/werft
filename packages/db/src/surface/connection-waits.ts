import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  type SessionId,
  type SlackMessageRef,
  slackMcpWaitText,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type ConnectionWaitDue,
  type ConnectionWaitStore,
  type StatusAsk,
  type StatusWait,
  surfaceOutboxSaid,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  connectionWaitsToJudge,
  endConnectionWait,
  endOldConnectionWaits,
  judgedConnectionWait,
  takeUpConnectionWait,
} from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import { slackOutbox } from "../schema.ts";
import { holdSessionKey } from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { accountsOfWork } from "./account-use.ts";
import {
  fromWaits,
  type McpAccountOwner,
  waitGoesOn,
  waitMendedBy,
  waitMovedOn,
  waitWorkGoing,
  waitWorkOver,
  workHeardOutside,
} from "./connection-wait-rule.ts";

// Whose accounts were connected since `w` began that its work goes on with.
const connectedSince = (db: Database) => sql`ARRAY(
  SELECT split_part(replace(c.subject, 'user:', 'own:'), ':', 1)
  FROM workspace_mcp_connections c
  WHERE c.server_id = w.server_id AND c.state = 'active'
    AND c.connected_at >= w.since
    AND CASE c.subject
      WHEN 'user:' || w.requester_user_id THEN ${waitMendedBy(db, "own")}
      WHEN 'agent:' || r.agent_id THEN ${waitMendedBy(db, "agent")}
      WHEN 'workspace' THEN ${waitMendedBy(db, "workspace")}
      ELSE false END)`;

/**
 * What of the session's work goes on by itself once a server is connected. The
 * server is named to its person alone, whom Slack told of it.
 */
export async function connectionWaitsOf(
  db: Database,
  { workspaceId, agentId, sessionId, alone }: StatusAsk,
): Promise<StatusWait[]> {
  if (sessionId === null) return [];
  const rows = rowsOf<{
    server: string;
    userId: string;
    since: string | Date;
    until: string | Date;
  }>(
    await db.execute(sql`
      SELECT sv.name AS server, w.requester_user_id AS "userId", w.since,
        w.expires_at AS until
      ${fromWaits()}
      WHERE w.session_id = ${sessionId}::uuid
        AND l.workspace_id = ${workspaceId}::uuid
        AND r.agent_id = ${agentId}::uuid AND ${waitGoesOn(db)}
      ORDER BY w.since, w.id`),
  );
  return rows.map((row) => ({
    for: "mcp_connection",
    on: row.userId === alone ? row.server : null,
    note: null,
    state: "waiting",
    since: new Date(row.since),
    until: new Date(row.until),
  }));
}

/** The work that waits for an account, for the pass that goes on with it. */
export function createPostgresConnectionWaitStore(
  db: Database,
): ConnectionWaitStore {
  return {
    async due(limit) {
      await endOldConnectionWaits(db);
      for (const { at, ...wait } of await connectionWaitsToJudge(db, limit)) {
        const outside = await workHeardOutside(db, wait);
        await judgedConnectionWait(db, { id: wait.id, at, outside });
      }
      return rowsOf<{ id: string }>(
        await db.execute(sql`
          SELECT w.id ${fromWaits()}
          WHERE w.state = 'going_on' OR (w.state = 'waiting'
            AND NOT ${waitWorkGoing()}
            AND cardinality(${connectedSince(db)}) > 0)
          ORDER BY w.since, w.id LIMIT ${limit}`),
      ).map(({ id }) => id);
    },

    takeUp: (id) =>
      db.transaction(async (tx) => {
        // The session, then the wait: as a stop takes them.
        const [of] = rowsOf<{ sessionId: string }>(
          await tx.execute(sql`
            SELECT session_id AS "sessionId" FROM mcp_connection_waits
            WHERE id = ${id}::uuid`),
        );
        if (of === undefined) return null;
        await holdSessionKey(tx, of.sessionId as SessionId);
        const [row] = rowsOf<
          Omit<ConnectionWaitDue, "message" | "locale"> & {
            message: unknown;
            locale: UserLocale | null;
            asked: number;
            serverId: string;
            state: "waiting" | "going_on";
            going: boolean;
            over: boolean;
            queued: boolean;
            done: boolean;
            movedOn: boolean;
            connected: McpAccountOwner[];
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
              w.turn_sequence AS asked, w.server_id AS "serverId",
              (SELECT ra.active_release_id FROM agents ra
                WHERE ra.id = l.agent_id) AS "releaseId",
              t.slack_message AS message, u.locale,
              w.account IS NOT NULL AS again, w.state,
              ${waitWorkGoing()} AS going, ${waitWorkOver()} AS over,
              EXISTS (
                SELECT 1 FROM idempotency_keys ik
                WHERE ik.principal = s.owner_id
                  AND ik.operation = 'append_message'
                  AND ik.resource = w.session_id::text
                  AND ik.key = 'mcp_connected:' || w.id) AS queued,
              EXISTS (
                SELECT 1 FROM receipts rc
                JOIN turns wt ON wt.session_id = w.session_id
                  AND wt.sequence::text = rc.target_ref->>'turn_id'
                  AND coalesce(wt.asked_sequence, wt.sequence) = w.turn_sequence
                WHERE rc.owner_id = s.owner_id AND rc.created_at > w.since
                  AND rc.operation = 'call_mcp' AND rc.status = 'accepted'
                  AND rc.target_ref->>'session_id' = w.session_id::text
                  AND rc.result->>'workspace_server_id' = w.server_id::text
              ) AS done,
              ${waitMovedOn()} AS "movedOn",
              to_json(${connectedSince(tx)}) AS connected
            ${fromWaits()}
            WHERE w.id = ${id}::uuid AND w.state IN ('waiting', 'going_on')
            FOR UPDATE OF w`),
        );
        if (row === undefined) {
          await endConnectionWait(tx, id);
          return null;
        }
        const {
          asked,
          serverId,
          state,
          going,
          over,
          queued,
          done,
          movedOn,
          connected,
          ...wait
        } = row;
        const { sessionId } = wait;
        // Queued by a process that ended before it could say so.
        if (state === "going_on" && queued) {
          await endConnectionWait(tx, id, "went_on");
          return null;
        }
        // The platform carried it on since it was found due: it waits on.
        if (state === "waiting" && going) return null;
        if (over || done) {
          // Done: the work itself went on once the account was there.
          await endConnectionWait(tx, id, over ? "ended" : "went_on");
          return null;
        }
        if (movedOn) {
          await endConnectionWait(tx, id);
          await tellPassed(tx, wait);
          return null;
        }
        if (await workHeardOutside(tx, { sessionId, asked })) {
          await endConnectionWait(tx, id);
          return null;
        }
        const used = (await accountsOfWork(tx, { sessionId, asked })).get(
          serverId,
        );
        if (!connected.some((account) => used?.includes(account))) {
          await endConnectionWait(tx, id);
          return null;
        }
        if (state === "waiting") {
          await takeUpConnectionWait(tx, { id, sessionId, asked });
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
