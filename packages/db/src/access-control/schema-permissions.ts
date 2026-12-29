import type { StoredPermissionPolicy } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  check,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { users, workspaces } from "./schema.ts";

/** No row means revision zero, with the workspace's original membership rights. */
export const workspacePermissionPolicies = pgTable(
  "workspace_permission_policies",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    revision: integer().notNull(),
    policy: jsonb().$type<StoredPermissionPolicy>().notNull(),
    changedBy: uuid("changed_by")
      .notNull()
      .references(() => users.id),
    changedAt: timestamp("changed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.revision] }),
    check(
      "workspace_permission_policies_revision_check",
      sql`${table.revision} > 0`,
    ),
    check(
      "workspace_permission_policies_workspace_check",
      sql`(${table.policy} ->> 'workspace_id') IS NOT DISTINCT FROM ${table.workspaceId}::text`,
    ),
  ],
);
