import type { AccessEndedBy } from "@werft-ai/contracts";
import type { MemberDeparture } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * Of those of the members who are off, by user id: what turned them off, and
 * whether their Slack account is off too. What nobody kept is null. For an
 * owner only.
 */
export async function departuresOf(
  db: Database,
  workspaceId: string,
  userIds: string[],
): Promise<Map<string, MemberDeparture>> {
  if (userIds.length === 0) return new Map();
  // A Slack account of theirs is one linked until they were turned off.
  const rows = rowsOf<{
    user_id: string;
    via: AccessEndedBy | null;
    by_name: string | null;
    slack_off: boolean;
  }>(
    await db.execute(sql`
      SELECT m.user_id,
        CASE WHEN m.disabled_at IS NULL THEN 'manager' ELSE m.disabled_via END AS via,
        presser.display_name AS by_name,
        coalesce((
          SELECT bool_and(s.deactivated IS TRUE)
          FROM linked_accounts la
          LEFT JOIN slack_account_states s
            ON s.workspace_id = la.workspace_id
              AND s.team_id = la.external_tenant
              AND s.slack_user_id = la.external_user_id
          WHERE la.workspace_id = m.workspace_id AND la.user_id = m.user_id
            AND la.provider = 'slack'
            AND (la.status <> 'revoked' OR la.revoked_reason = 'offboarded')
        ), false) AS slack_off
      FROM memberships m
      JOIN users u ON u.id = m.user_id
      LEFT JOIN users presser ON presser.id = CASE
        WHEN m.disabled_at IS NOT NULL THEN
          CASE WHEN m.disabled_by_at = m.disabled_at THEN m.disabled_by END
        WHEN u.disabled_by_at = u.disabled_at THEN u.disabled_by END
      WHERE m.workspace_id = ${workspaceId}::uuid
        AND m.user_id = ANY(${sql.param(userIds)}::uuid[])
        AND (m.disabled_at IS NOT NULL OR u.disabled_at IS NOT NULL)`),
  );
  return new Map(
    rows.map((row) => [
      row.user_id,
      {
        via: row.via,
        byName: row.by_name,
        slackOff: row.slack_off,
      },
    ]),
  );
}
