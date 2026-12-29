import { randomUUID } from "node:crypto";
import type { MemberAccessNotice } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { enqueueMemberNotice } from "./member-notices.ts";

/** Tells the workspace's other owners what Slack did to a member's access. */
export async function tellOwnersOfAccess(
  tx: Database,
  { workspaceId, userId }: { workspaceId: string; userId: string },
  notice: MemberAccessNotice,
): Promise<void> {
  const owners = rowsOf<{ id: string; member_name: string }>(
    await tx.execute(sql`
      SELECT m.user_id::text AS id,
        (SELECT p.display_name FROM users p WHERE p.id = ${userId}::uuid) AS member_name
      FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.workspace_id = ${workspaceId}::uuid AND m.role = 'owner'
        AND m.user_id <> ${userId}::uuid AND m.blocked_at IS NULL
        AND m.disabled_at IS NULL AND u.disabled_at IS NULL
      ORDER BY m.user_id`),
  );
  const sourceKey = `member_access:${randomUUID()}`;
  for (const owner of owners) {
    await enqueueMemberNotice(tx, {
      workspaceId,
      userId: owner.id,
      sourceKey,
      kind: "member_access_ended",
      facts: { ...notice, member_name: owner.member_name },
    });
  }
}
