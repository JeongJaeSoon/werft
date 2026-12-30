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

export const addressRequestOf = ({
  host,
  port,
  state,
  decided_at,
}: StoredAddressRequest): AddressRequest => ({
  address: `${host}:${port}`,
  state,
  decidedAt: decided_at === null ? null : new Date(decided_at),
});

export async function addressRequestsIn(
  db: Database,
  sessionId: string,
  agent: { workspaceId: string; agentId: string },
): Promise<AddressRequest[]> {
  const [row] = rowsOf<{ requests: StoredAddressRequest[] | null }>(
    await db.execute(
      sql`SELECT ${addressRequestsOf(sql`${sessionId}::uuid`, agent)} AS requests`,
    ),
  );
  return (row?.requests ?? []).map(addressRequestOf);
}
