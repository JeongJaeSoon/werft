import {
  SLACK_USER_KIND_VALUES,
  type SlackUserKind,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaces } from "../schema.ts";
import { sqlList } from "../schema-shared.ts";
import { slackInstallations } from "./schema.ts";

/**
 * Who each person of an install's Slack team is to it (`slackUserKindOf`):
 * a member, a guest, or of another organization. Ids and kinds only, never a
 * name or anything else of the profile. `seen_at` is when Slack said so: the
 * start of the whole read that listed them, or the end of the event's second;
 * an older word never replaces a newer one, and within a second a guest or
 * external wins.
 */
export const slackPeopleKinds = pgTable(
  "slack_people_kinds",
  {
    installationId: uuid("installation_id").notNull(),
    slackUserId: text("slack_user_id").notNull(),
    kind: text().$type<SlackUserKind>().notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "slack_people_kinds_pk",
      columns: [table.installationId, table.slackUserId],
    }),
    foreignKey({
      name: "slack_people_kinds_installation_fk",
      columns: [table.installationId],
      foreignColumns: [slackInstallations.id],
    }).onDelete("cascade"),
    check(
      "slack_people_kinds_kind_check",
      sql`${table.kind} IN (${sql.raw(sqlList(SLACK_USER_KIND_VALUES))})`,
    ),
  ],
);

/**
 * Whether Slack last said a linked account is deactivated, and when it last
 * spoke of it (`seen_at` as above), the same thing again too: an older word
 * changes nothing. Deactivated on a row that said it already is the same
 * deactivation, which was acted on once, unless the account was linked since.
 * Kept past the link and the install.
 */
export const slackAccountStates = pgTable(
  "slack_account_states",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    teamId: text("team_id").notNull(),
    slackUserId: text("slack_user_id").notNull(),
    deactivated: boolean().notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "slack_account_states_pk",
      columns: [table.workspaceId, table.teamId, table.slackUserId],
    }),
  ],
);

/**
 * When the install's latest whole read of its people began; the kinds answer
 * only while it is younger than `SLACK_PEOPLE_KINDS_MAX_AGE_MS`.
 */
export const slackPeopleReads = pgTable(
  "slack_people_reads",
  {
    installationId: uuid("installation_id").primaryKey(),
    readAt: timestamp("read_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "slack_people_reads_installation_fk",
      columns: [table.installationId],
      foreignColumns: [slackInstallations.id],
    }).onDelete("cascade"),
  ],
);
