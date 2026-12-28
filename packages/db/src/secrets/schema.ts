import {
  MASKING_FILE_STATE_VALUES,
  type MaskingFileState,
  type MaskingRuleFileIssue,
} from "@werft-ai/contracts";
import type { SecretOwnerRef } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaces } from "../schema.ts";
import { bytea } from "../schema-shared.ts";
import { sqlLiterals } from "../sql-literals.ts";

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
 * The masking rules a workspace added on the settings screen. Those of its
 * company repository are in `masking_rule_sets`, as the file itself.
 */
export const maskingRules = pgTable(
  "masking_rules",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text().notNull(),
    regex: text().notNull(),
    /** A key's rule: what it finds is held back from pushes and files too. */
    blocksPush: boolean("blocks_push").notNull(),
    revision: integer().notNull().default(1),
    /** No foreign key: the row outlives the account. */
    updatedBy: uuid("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("masking_rules_name_uniq").on(table.workspaceId, table.name),
    check("masking_rules_revision_check", sql`${table.revision} > 0`),
  ],
);

/**
 * One row per workspace: which state its masking rules are in, and the rule
 * file of its company repository as it was last good. A read that failed, or
 * found a file that cannot be used, leaves `file`, which stays in use.
 */
export const maskingRuleSets = pgTable(
  "masking_rule_sets",
  {
    workspaceId: uuid("workspace_id")
      .primaryKey()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** Moves with every change of either source: what a reader's copy is held to. */
    revision: integer().notNull().default(1),
    /** The company repository; all null until one was found. */
    repositoryId: bigint("repository_id", { mode: "number" }),
    repositoryOwnerId: bigint("repository_owner_id", { mode: "number" }),
    repositoryName: text("repository_name"),
    branch: text(),
    state: text().$type<MaskingFileState>(),
    issues: jsonb()
      .$type<MaskingRuleFileIssue[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    file: text(),
    fileCommit: text("file_commit"),
    fileAppliedAt: timestamp("file_applied_at", { withTimezone: true }),
    /** When the last read that wrote here started. */
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    /**
     * The daily pass's hold, so one replica reads it. Kept by a read that saw
     * no file: once over, the repository is asked for again.
     */
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
  },
  (table) => [
    check("masking_rule_sets_revision_check", sql`${table.revision} > 0`),
    check(
      "masking_rule_sets_state_check",
      sql`${table.state} IN (${sqlLiterals(MASKING_FILE_STATE_VALUES)})`,
    ),
    check(
      "masking_rule_sets_repository_check",
      sql`num_nonnulls(${table.repositoryId}, ${table.repositoryOwnerId}, ${table.repositoryName}, ${table.branch}, ${table.state}) IN (0, 5)`,
    ),
    check(
      "masking_rule_sets_file_check",
      sql`num_nonnulls(${table.file}, ${table.fileCommit}, ${table.fileAppliedAt}) IN (0, 3) AND (${table.file} IS NULL OR ${table.state} IS NOT NULL)`,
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
