import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// One GitHub rate-limit unit the outcome refresher spends from, shared by
// every API replica: an App installation, or the user behind a PAT.
export const outcomeRefreshQuotas = pgTable("outcome_refresh_quotas", {
  quotaKey: text("quota_key").primaryKey(),
  // The last x-ratelimit-limit seen; null before the first.
  rateLimit: integer("rate_limit"),
  windowStart: timestamp("window_start", { withTimezone: true })
    .notNull()
    .defaultNow(),
  used: integer().notNull().default(0),
  pausedUntil: timestamp("paused_until", { withTimezone: true }),
});
