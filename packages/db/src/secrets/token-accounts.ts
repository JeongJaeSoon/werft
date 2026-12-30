import { sameIssuer } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import type { mcpTokenRevocations } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * Whether revoking could end another live connection of the workspace. By the
 * account where both name one. Else one to the same server is taken for the
 * same account when the same person connected it, or nobody knows who did.
 * Ask once the connection the token was of is gone.
 */
export async function accountStillUsed(
  tx: Database,
  row: Pick<
    typeof mcpTokenRevocations.$inferSelect,
    "workspaceId" | "serverId" | "accountEmail" | "connectedByUserId"
  >,
  issuer: string | null,
): Promise<boolean> {
  const email = sql`CASE WHEN (c.account ->> 'generation')::int = c.generation
    THEN lower(c.account ->> 'email') END`;
  const unnamed = sql`(lower(${row.accountEmail}::text) IS NULL OR ${email} IS NULL)`;
  const found = rowsOf<{ unnamed: boolean; issuer: string | null }>(
    await tx.execute(sql`
      SELECT DISTINCT ${unnamed} AS unnamed, s.oauth ->> 'issuer' AS issuer
      FROM workspace_mcp_connections c
      JOIN workspace_mcp_servers s ON s.id = c.server_id
      WHERE s.workspace_id = ${row.workspaceId}::uuid AND s.deleted_at IS NULL
        AND c.state = 'active' AND coalesce(c.auth_kind, s.auth_kind) = 'oauth'
        AND CASE WHEN ${unnamed}
          THEN s.id = ${row.serverId}::uuid
            AND (c.connected_by_user_id = ${row.connectedByUserId}::uuid) IS NOT FALSE
          ELSE ${email} = lower(${row.accountEmail}::text) END`),
  );
  return found.some(
    (one) =>
      one.unnamed ||
      (one.issuer !== null &&
        issuer !== null &&
        sameIssuer(one.issuer, issuer)),
  );
}
