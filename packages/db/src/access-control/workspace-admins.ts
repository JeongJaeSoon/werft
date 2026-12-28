import type { BudgetZeroReader, NamedAdmins } from "@werft-ai/contracts";
import { type SQL, type SQLWrapper, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { memberships, users } from "../schema.ts";
import { hasAgentRelation } from "./relations.ts";

/** How many workspace owners a notice names; the rest are counted. */
const NAMED_ADMINS = sql.raw("2");

/** The workspace's live owners, the longest-standing named first. */
export const namedWorkspaceAdmins = (workspaceId: SQLWrapper) =>
  sql<NamedAdmins>`(
  SELECT jsonb_build_object(
    'owners', coalesce(jsonb_agg(a.name ORDER BY a.place)
      FILTER (WHERE a.place <= ${NAMED_ADMINS}), '[]'::jsonb),
    'more_owners', greatest(count(*) - ${NAMED_ADMINS}, 0))
  FROM (
    SELECT u.display_name AS name,
      row_number() OVER (ORDER BY m.created_at, u.id) AS place
    FROM ${memberships} m JOIN ${users} u ON u.id = m.user_id
    WHERE m.workspace_id = ${workspaceId} AND m.role = 'owner'
      AND m.disabled_at IS NULL AND u.disabled_at IS NULL) a)`;

/**
 * What `userId` is to an agent with no budget, and whom they can ask for one;
 * null when they are no live member of the workspace.
 */
export const budgetZeroReader = (
  db: Database,
  workspaceId: SQL,
  agentId: SQL,
  userId: SQL,
) => sql<BudgetZeroReader | null>`(
  SELECT ${namedWorkspaceAdmins(workspaceId)} || jsonb_build_object('role',
    CASE WHEN rm.role = 'owner' THEN 'owner'
      WHEN ${hasAgentRelation(db, workspaceId, userId, agentId, "manager")} THEN 'agent_manager'
      ELSE 'member' END)
  FROM ${memberships} rm JOIN ${users} ru ON ru.id = rm.user_id
  WHERE rm.workspace_id = ${workspaceId} AND rm.user_id = ${userId}
    AND rm.disabled_at IS NULL AND ru.disabled_at IS NULL)`;
