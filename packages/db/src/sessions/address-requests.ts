import type { AddressRequest } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

export type StoredAddressRequest = {
  host: string;
  port: number;
  state: AddressRequest["state"];
  decided_at: string | null;
};

/**
 * What became of the agent's last request for each address the session was
 * refused, as a JSON array; null for none. One decided before the session was
 * first refused the address was not about its work. Neither who decided it nor
 * why is in it: those are for the agent's managers.
 */
export const addressRequestsOf = (
  session: SQL,
  { workspaceId, agentId }: { workspaceId: string; agentId: string },
) => sql`(
  SELECT jsonb_agg(jsonb_build_object('host', d.host, 'port', d.port,
      'state', CASE r.state WHEN 'open' THEN 'waiting'
        WHEN 'returned' THEN 'turned_down' ELSE r.state END,
      'decided_at', r.decided_at) ORDER BY d.host, d.port)
  FROM (SELECT ed.host, ed.port, min(ed.created_at) AS since
    FROM egress_denials ed WHERE ed.session_id = ${session}
    GROUP BY ed.host, ed.port) d
  CROSS JOIN LATERAL (SELECT er.state, er.decided_at
    FROM egress_allow_requests er
    JOIN egress_allow_request_agents ra ON ra.request_id = er.id
    WHERE er.workspace_id = ${workspaceId}::uuid
      AND ra.agent_id = ${agentId}::uuid
      AND er.host = d.host AND er.port = d.port
    ORDER BY er.created_at DESC, er.id DESC LIMIT 1) r
  WHERE r.decided_at IS NULL OR r.decided_at >= d.since)`;

/**
 * Each address these sessions were refused, once for every turn it was refused
 * in. A refusal of no known turn is left out: nobody is known to have asked.
 */
export const refusedInTurns = (sessionIds: readonly string[]) => sql`(
  SELECT DISTINCT ed.host || ':' || ed.port AS address, ed.turn_id
  FROM egress_denials ed
  WHERE ed.session_id = ANY(${sql.param([...sessionIds])}::uuid[])
    AND ed.turn_id IS NOT NULL)`;

/**
 * What the session's agent was told was stopped, each with the turn it was last
 * told so in; none for a turn that is not known.
 */
export const toldInTurns = (sessionId: string) => sql`(
  SELECT te.error, te.names, tt.id AS turn_id
  FROM told_errors te
  CROSS JOIN LATERAL (SELECT rt.id FROM turns rt
    WHERE rt.session_id = te.session_id AND rt.attempt_id = te.attempt_id
      AND rt.delivery_started_at <= te.at
    ORDER BY rt.sequence DESC LIMIT 1) tt
  WHERE te.session_id = ${sessionId}::uuid)`;

export const addressRequestOf = ({
  host,
  port,
  state,
  decided_at,
}: StoredAddressRequest): AddressRequest & { address: string } => ({
  address: `${host}:${port}`,
  state,
  decidedAt: decided_at === null ? null : new Date(decided_at),
});

export async function addressRequestsIn(
  db: Database,
  sessionId: string,
  agent: { workspaceId: string; agentId: string },
): Promise<ReturnType<typeof addressRequestOf>[]> {
  const [row] = rowsOf<{ requests: StoredAddressRequest[] | null }>(
    await db.execute(
      sql`SELECT ${addressRequestsOf(sql`${sessionId}::uuid`, agent)} AS requests`,
    ),
  );
  return (row?.requests ?? []).map(addressRequestOf);
}
