import type { SecretOwnerRef, WorkspaceMcpOAuthPin } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { users, workspaceMcpServers, workspaces } from "../schema.ts";
import { bytea } from "../schema-shared.ts";

/**
 * A token taken out of an MCP connection that its service is still to be
 * told to revoke. It moves here, sealed as it was, in the transaction that
 * takes it out: no connection reads this table, and the row goes once the
 * service took it. One that came to nothing keeps no token, and stays only
 * for a disabled member (`member_user_id`), until an owner says it was cut
 * off by hand.
 */
export const mcpTokenRevocations = pgTable(
  "mcp_token_revocations",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    serverId: uuid("server_id")
      .notNull()
      .references(() => workspaceMcpServers.id, { onDelete: "cascade" }),
    /** Whose connection it was, as `workspace_mcp_connections` names it. */
    subject: text().notNull(),
    memberUserId: uuid("member_user_id").references(() => users.id),
    /** No foreign key: the row outlives the account. */
    connectedByUserId: uuid("connected_by_user_id"),
    /** The service's account, where the service said it. */
    accountEmail: text("account_email"),
    /** The server's OAuth settings as they were; null for a static token. */
    oauth: jsonb().$type<WorkspaceMcpOAuthPin>(),
    /** The `secret_values` row as it was sealed; null once it is dropped. */
    token: jsonb().$type<{
      id: string;
      ownerRef: SecretOwnerRef;
      purpose: "mcp_access_token" | "mcp_refresh_token";
      secretVersion: number;
      keyVersion: number;
    }>(),
    nonce: bytea(),
    ciphertext: bytea(),
    wrappedKey: text("wrapped_key"),
    keyRef: text("key_ref"),
    /** Tries begun. A try writes its outcome only while this is its own. */
    attempts: integer().notNull().default(0),
    /** When the next try may begin; null while it waits for an owner. */
    nextAt: timestamp("next_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("mcp_token_revocations_due_idx")
      .on(table.nextAt)
      .where(sql`${table.nextAt} IS NOT NULL`),
    index("mcp_token_revocations_member_idx")
      .on(table.workspaceId, table.memberUserId)
      .where(sql`${table.memberUserId} IS NOT NULL`),
    // What waits for an owner holds no token, and is a member's.
    check(
      "mcp_token_revocations_token_check",
      sql`num_nonnulls(${table.token}, ${table.nonce}, ${table.ciphertext}, ${table.nextAt}) IN (0, 4)
        AND (${table.nextAt} IS NOT NULL OR ${table.memberUserId} IS NOT NULL)
        AND (${table.wrappedKey} IS NULL) = (${table.keyRef} IS NULL)`,
    ),
  ],
);
