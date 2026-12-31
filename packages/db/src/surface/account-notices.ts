import type { AgentId, SessionId, SlackNoticeName } from "@werft-ai/contracts";
import type { AccountNotice, AccountNoticeStore } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  agentsNamedInSessions,
  sessionShownTo,
} from "../access-control/index.ts";
import { agentNameOfRelease } from "../agents/index.ts";
import { servedTitle } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf, withoutJit } from "../statement-rows.ts";
import { connectionWaitOffers } from "./connection-wait-offers.ts";
import { idAtEnd, rowStands, turnNumberOf } from "./standing-rows.ts";

/**
 * What each notice needs of its person, and whether it is of an account of
 * their own, which they always can connect. An answer held for them is a
 * request, listed with the others (`createRequestsWaitingOn`).
 */
const NEEDS = {
  "account.ask": { need: "choose", own: true },
  "account.connect": { need: "connect", own: true },
  "tool.connect_own": { need: "connect", own: true },
  "tool.reconnect_own": { need: "reconnect", own: true },
  "tool.unconnected": { need: "connect", own: false },
  "tool.reconnect": { need: "reconnect", own: false },
} as const satisfies Partial<
  Record<SlackNoticeName, { need: AccountNotice["need"]; own: boolean }>
>;

/**
 * The accounts Slack asked a person about, read off the notices themselves by
 * the rule their posts come down by (`rowStands`), so what is listed and what
 * still has its buttons are one.
 */
export function createPostgresAccountNoticeStore(
  db: Database,
): AccountNoticeStore {
  return {
    async list({ workspaceId, userId, viewer, agentId, limit }) {
      const o = sql`o`;
      const turnOf = turnNumberOf("o");
      const rows = rowsOf<{
        id: string;
        tells: keyof typeof NEEDS;
        wait_id: string | null;
        offered: string[] | null;
        server_name: string;
        session_id: SessionId;
        session_title: string | null;
        agent_id: AgentId;
        agent_name: string | null;
        channel_id: string;
        thread_ts: string;
        asked_at: Date | string;
        expires_at: Date | string | null;
      }>(
        await withoutJit(db, (tx) =>
          tx.execute(sql`
          SELECT coalesce(a.id, w.id, o.id) AS id,
            o.body ->> 'tells' AS tells, w.id AS wait_id,
            a.offered, o.session_id, o.agent_id, o.channel_id, o.thread_ts,
            coalesce(sv.name, split_part(o.dedupe_key, ':', 4)) AS server_name,
            ${servedTitle("sessions", { db, viewer })} AS session_title,
            ${agentNameOfRelease(sql`${sessions}.agent_release_id`)} AS agent_name,
            o.created_at AS asked_at,
            CASE WHEN o.body ->> 'tells' <> 'account.ask' THEN
              coalesce(a.expires_at, w.expires_at, o.created_at + interval '1 day')
              END AS expires_at
          FROM (
            SELECT session_id FROM mcp_account_asks
            WHERE requester_user_id = ${userId}::uuid AND state = 'open'
            UNION
            SELECT session_id FROM mcp_connection_waits
            WHERE requester_user_id = ${userId}::uuid AND state = 'waiting'
            UNION
            SELECT p.session_id FROM thread_personal_sessions p
            JOIN sessions ps ON ps.id = p.session_id
            WHERE ps.created_by_user_id = ${userId}::uuid
          ) asked
          JOIN slack_outbox o ON o.session_id = asked.session_id
          JOIN ${sessions} ON ${sessions}.id = o.session_id
          LEFT JOIN mcp_account_asks a ON a.id = ${idAtEnd(o)}
          LEFT JOIN mcp_connection_waits w ON w.id = ${idAtEnd(o)}
          LEFT JOIN workspace_mcp_servers sv
            ON sv.id = coalesce(a.server_id, w.server_id)
          WHERE o.workspace_id = ${workspaceId}::uuid
            ${agentId === undefined ? sql`` : sql`AND o.agent_id = ${agentId}::uuid`}
            AND o.body ->> 'tells' IN (${sqlLiterals(Object.keys(NEEDS))})
            -- Its copy in a direct message is the same notice.
            AND NOT (o.body ? 'by_dm')
            -- Asked of them, not of another who asked in the same thread.
            AND CASE WHEN w.id IS NOT NULL
                THEN w.requester_user_id = ${userId}::uuid
              WHEN o.dedupe_key LIKE 'mcp_refused:%' THEN EXISTS (
                SELECT 1 FROM turns t
                WHERE t.session_id = o.session_id AND t.sequence = ${turnOf}
                  AND t.requester_kind = 'user'
                  AND t.requester_id = ${userId}::text)
              ELSE a.requester_user_id = ${userId}::uuid END
            AND ${rowStands(db, "o")}
            AND ${sessionShownTo(db, viewer)}
          ORDER BY o.created_at, o.id LIMIT ${limit}`),
        ),
      );
      const named = await agentsNamedInSessions(
        db,
        viewer,
        rows.map((row) => row.agent_id),
      );
      const offers = await connectionWaitOffers(
        db,
        rows.flatMap(({ wait_id }) => wait_id ?? []),
      );
      return rows.map((row): AccountNotice => {
        const { need, own } = NEEDS[row.tells];
        const { offered } = row;
        return {
          id: row.id,
          need,
          account:
            row.wait_id === null
              ? own
                ? "own"
                : null
              : (offers.get(row.wait_id)?.account ?? null),
          answers: [
            ...(offered?.includes("review") ? (["use"] as const) : []),
            ...(offered?.includes("decline") ? (["decline"] as const) : []),
          ],
          serverName: row.server_name,
          sessionId: row.session_id,
          sessionTitle: row.session_title,
          agentId: row.agent_id,
          agentName: named.has(row.agent_id) ? row.agent_name : null,
          channelId: row.channel_id,
          threadTs: row.thread_ts,
          askedAt: new Date(row.asked_at),
          expiresAt: row.expires_at === null ? null : new Date(row.expires_at),
        };
      });
    },
  };
}
