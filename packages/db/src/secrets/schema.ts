import type { SecretOwnerRef } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaces } from "../schema.ts";
import { bytea } from "../schema-shared.ts";

// Runtime secrets (Slack config token, app secrets), AES-256-GCM under the
// API's master key.
export const secretValues = pgTable(
  "secret_values",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    ownerRef: text("owner_ref").$type<SecretOwnerRef>().notNull(),
    purpose: text().notNull(),
    secretVersion: integer("secret_version").notNull(),
    keyVersion: integer("key_version").notNull(),
    nonce: bytea().notNull(),
    ciphertext: bytea().notNull(),
    /** The value's own key, wrapped by `key_ref`; both null under the master key. */
    wrappedKey: text("wrapped_key"),
    keyRef: text("key_ref"),
    last4: text().notNull(),
    /** No foreign key: the row outlives the account; null for a server write. */
    updatedBy: uuid("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("secret_values_slot_uniq").on(
      table.workspaceId,
      table.ownerRef,
      table.purpose,
    ),
    check(
      "secret_values_versions_check",
      sql`${table.secretVersion} > 0 AND ${table.keyVersion} > 0`,
    ),
    check("secret_values_last4_check", sql`length(${table.last4}) = 4`),
    check(
      "secret_values_wrapped_key_check",
      sql`(${table.wrappedKey} IS NULL) = (${table.keyRef} IS NULL)`,
    ),
  ],
);

/**
 * How the installation's values are sealed now, in one row: none while only
 * the master key has sealed them. `key_ref` is the outside key's address and
 * `work_key` the key every other use is derived from, wrapped by it; both are
 * null for the master key. While `moving`, values are under either side, and
 * no server starts. The side a move left stays, so what was sealed under it
 * late can still be moved. Read and written by secrets/key-custody.ts alone.
 */
export const keyCustody = pgTable(
  "key_custody",
  {
    id: integer().primaryKey().default(1),
    keyRef: text("key_ref"),
    workKey: text("work_key"),
    moving: boolean().notNull().default(false),
    /** What the values are being moved to; with no move, what the last one left. */
    nextKeyRef: text("next_key_ref"),
    nextWorkKey: text("next_work_key"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check("key_custody_one_row_check", sql`${table.id} = 1`),
    check(
      "key_custody_keys_check",
      sql`(${table.keyRef} IS NULL) = (${table.workKey} IS NULL) AND (${table.nextKeyRef} IS NULL) = (${table.nextWorkKey} IS NULL) AND (${table.keyRef} IS NOT NULL OR ${table.nextKeyRef} IS NOT NULL)`,
    ),
  ],
);
