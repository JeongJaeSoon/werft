import type { DirectoryBrokenReason, DirectoryKind } from "@werft-ai/contracts";
import type { DirectoryProfile } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { bytea } from "../schema-shared.ts";
import { loginProviders, users } from "./schema.ts";

/**
 * How a sign-in provider tells which of its accounts are off: it calls here
 * (`scim`), or is asked every hour (`google`). No row: it is not followed. The
 * refresh token of a `google` one is a `secret_values` row of the provider's.
 */
export const loginDirectories = pgTable(
  "login_directories",
  {
    providerId: uuid("provider_id")
      .primaryKey()
      .references(() => loginProviders.id),
    kind: text().$type<DirectoryKind>().notNull(),
    /**
     * Since when what it says changes anybody's access. Null while an owner has
     * yet to agree to the first check, which found people already off.
     */
    actsSince: timestamp("acts_since", { withTimezone: true }),
    connectedBy: uuid("connected_by")
      .notNull()
      .references(() => users.id),
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull(),
    /** `scim`: sha256 of the token it calls with; the token is never stored. */
    tokenHash: bytea("token_hash"),
    /** `google`: the administrator whose consent the checks run on. */
    accountEmail: text("account_email"),
    /** `google`: Google's id of the company whose accounts those are. */
    companyId: text("company_id"),
    /** The last call it made, or the last check that read every account. */
    heardAt: timestamp("heard_at", { withTimezone: true }),
    /** `google`: when it is asked next; put off by whoever takes the check. */
    nextCheckAt: timestamp("next_check_at", { withTimezone: true }),
    /** Since when the checks fail for a reason the owners were told of. */
    brokenAt: timestamp("broken_at", { withTimezone: true }),
    brokenReason: text("broken_reason").$type<DirectoryBrokenReason>(),
  },
  (table) => [
    check(
      "login_directories_kind_check",
      sql`CASE ${table.kind} WHEN 'scim' THEN ${table.tokenHash} IS NOT NULL AND ${table.nextCheckAt} IS NULL WHEN 'google' THEN ${table.tokenHash} IS NULL AND ${table.nextCheckAt} IS NOT NULL ELSE false END`,
    ),
    check(
      "login_directories_broken_check",
      sql`(${table.brokenAt} IS NULL) = (${table.brokenReason} IS NULL)`,
    ),
  ],
);

/**
 * The accounts a provider told of. It is the provider's list, not the
 * workspace's: a row makes nobody a member, and what SCIM reads and changes is
 * this. Kept when the directory is turned off, since a SCIM service remembers
 * the ids it was given.
 */
export const loginDirectoryPeople = pgTable(
  "login_directory_people",
  {
    /** The id a SCIM service is given for the account. */
    id: uuid().primaryKey(),
    providerId: uuid("provider_id")
      .notNull()
      .references(() => loginProviders.id),
    /** The provider's own id of the account, as it signs people in by. */
    externalId: text("external_id"),
    /** The one it had before the provider took it away and gave none. */
    formerExternalId: text("former_external_id"),
    /** `google`: the company whose account it is. */
    companyId: text("company_id"),
    userName: text("user_name").notNull(),
    /** What SCIM is answered with besides; nothing of it reaches a member. */
    profile: jsonb().$type<DirectoryProfile>().notNull().default({}),
    /** The account's own addresses, lower-cased: what a member is found by. */
    addresses: text().array().notNull().default([]),
    /** The member it was found to be. */
    userId: uuid("user_id").references(() => users.id),
    /** What the provider last said; null since the directory was turned on. */
    active: boolean(),
    /** The `active` that was last acted on: another one is news. */
    acted: boolean(),
    /**
     * The addresses the member's account had as it went off, or its name where
     * it had none. Cleared once it is on with the same ones, or an owner turned
     * the member on: left on an account that is on, it came back as another.
     * Empty where the provider's list had no id for it as it went off or was
     * turned on again (`listedIdOf`): nothing then says that it is the same.
     */
    offAs: text("off_as").array(),
    /**
     * Found by its address alone while the member was off: what it says keeps
     * them off, and it is not theirs once they come back.
     */
    linkedWhileOff: boolean("linked_while_off").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** Deleted at the provider: off, and no longer listed to it. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("login_directory_people_name_uniq")
      .on(table.providerId, sql`lower(${table.userName})`)
      .where(sql`${table.deletedAt} IS NULL`),
    uniqueIndex("login_directory_people_user_uniq")
      .on(table.providerId, table.userId)
      .where(sql`${table.deletedAt} IS NULL`),
    index("login_directory_people_user_idx").on(table.userId),
    index("login_directory_people_news_idx")
      .on(table.providerId)
      .where(sql`${table.active} IS DISTINCT FROM ${table.acted}`),
    check(
      "login_directory_people_deleted_check",
      sql`${table.deletedAt} IS NULL OR ${table.active} IS NOT TRUE`,
    ),
  ],
);

/**
 * Members whose account at the provider is theirs no more, and those whose
 * address is held by what became of it. Kept when the provider is turned off
 * or deleted: it is the person's state, not the list's.
 */
export const unlinkedMembers = pgTable(
  "unlinked_members",
  {
    providerId: uuid("provider_id")
      .notNull()
      .references(() => loginProviders.id),
    // No key to `users`, as below.
    userId: uuid("user_id").notNull(),
    /**
     * Since when what the provider says of anybody changes nothing for them.
     * Null where one of its accounts is theirs, or was until it was deleted,
     * and only the address is held.
     */
    unlinkedAt: timestamp("unlinked_at", { withTimezone: true }),
    /**
     * No account of any provider's is theirs by the address alone, and nobody
     * signs in as them by it: only one they connect themselves is, by its id.
     */
    addressHeld: boolean("address_held").notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.providerId, table.userId] }),
    index("unlinked_members_user_idx").on(table.userId),
    check(
      "unlinked_members_says_check",
      sql`${table.unlinkedAt} IS NOT NULL OR ${table.addressHeld}`,
    ),
  ],
);

/**
 * Whose address the owners were told another company account has. It stands
 * until the member is let back in, whatever became of the message.
 */
export const heldAddressNotices = pgTable("held_address_notices", {
  // No key to `users`: it is written with an account locked, which whoever
  // changes that person's access takes after the person.
  userId: uuid("user_id").primaryKey(),
  address: text().notNull(),
  /** What they were told of it, as `HeldAs` names it. */
  toldAs: text("told_as").notNull(),
  toldAt: timestamp("told_at", { withTimezone: true }).notNull(),
});
