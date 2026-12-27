import {
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { slackInstallations } from "./schema.ts";

// Slack's rate limits, as its 429s told them, and the spacing of an install's
// progress edits: until `blocked_until` the outbox sends nothing an install's
// `scope` covers, from any replica. `scope` is `channel:<id>` (posts into one
// channel) or a method (`chat.update`, `reactions.add`), whose limit is
// the install's.
export const slackOutboxRateBlocks = pgTable(
  "slack_outbox_rate_blocks",
  {
    installationId: uuid("installation_id")
      .notNull()
      .references(() => slackInstallations.id, { onDelete: "cascade" }),
    scope: text().notNull(),
    blockedUntil: timestamp("blocked_until", { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.installationId, table.scope] })],
);
