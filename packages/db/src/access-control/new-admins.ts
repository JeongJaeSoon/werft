import type { MembershipRole, NewAdmin } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * What the receipt that gave somebody `role` adds to its `result` when that
 * made them an owner: the only thing a notice of it is read from, so a receipt
 * that left their role as it was adds none. `byUserId` is null for the
 * server's operator.
 */
export const newAdminResult = (
  role: MembershipRole,
  userId: string,
  byUserId: string | null,
) =>
  role === "owner"
    ? { new_admin: { user_id: userId, by_user_id: byUserId } }
    : {};

// Function declarations: `surface` calls these as its modules load, in a cycle
// with this one.

/** Written out for the partial index over the receipts a person is told of. */
function makesAdmin() {
  return sql.raw(
    "('change_member_role', 'accept_invite', 'recover_admin', 'recover_owner')",
  );
}

/**
 * Of receipt `r`: each owner told of the owner it made, and what they are
 * told. That is everyone who is an owner now, whether or not they can be
 * reached, but whoever did it (changed the role, or joined by an invite) and
 * those made an owner after it.
 */
export function newAdminTold() {
  return sql`
    SELECT m.user_id, jsonb_build_object(
        'owner_name', made.display_name, 'owner_id', made.id,
        'by_name', maker.display_name, 'by_id', maker.id,
        'via', CASE WHEN made.id = m.user_id THEN
            CASE WHEN maker.id IS NULL THEN 'you_by_operator'
              ELSE 'you_by_role_change' END
          WHEN maker.id IS NULL THEN 'operator'
          WHEN r.operation <> 'accept_invite' THEN 'role_change'
          WHEN maker.id = m.user_id THEN 'own_invite'
          ELSE 'invite' END) AS facts
    FROM memberships m
    JOIN users made ON made.id::text = r.result #>> '{new_admin,user_id}'
    LEFT JOIN users maker
      ON maker.id::text = r.result #>> '{new_admin,by_user_id}'
    WHERE r.operation IN ${makesAdmin()}
      AND m.workspace_id::text = r.owner_id AND m.role = 'owner'
      AND m.user_id::text IS DISTINCT FROM
        CASE r.operation WHEN 'accept_invite'
          THEN r.result #>> '{new_admin,user_id}'
          ELSE r.result #>> '{new_admin,by_user_id}' END
      AND NOT EXISTS (
        SELECT 1 FROM receipts later
        WHERE later.owner_id = r.owner_id
          AND later.operation IN ${makesAdmin()}
          AND later.created_at > r.created_at
          AND later.result #>> '{new_admin,user_id}' = m.user_id::text)`;
}

/** The owners made after `since` that this person is told of, newest first. */
export async function newAdminsToldTo(
  db: Database,
  workspaceId: string,
  userId: string,
  since: Date,
): Promise<NewAdmin[]> {
  const rows = rowsOf<{ at: string; facts: Omit<NewAdmin, "at"> }>(
    await db.execute(sql`
      SELECT to_json(r.created_at) AS at, told.facts
      FROM receipts r CROSS JOIN LATERAL (${newAdminTold()}) told
      WHERE r.owner_id = ${workspaceId} AND r.operation IN ${makesAdmin()}
        AND r.created_at > ${since.toISOString()}::timestamptz
        AND told.user_id = ${userId}::uuid
      ORDER BY r.created_at DESC, r.id DESC`),
  );
  return rows.map(({ at, facts }) => ({ ...facts, at: new Date(at) }));
}
