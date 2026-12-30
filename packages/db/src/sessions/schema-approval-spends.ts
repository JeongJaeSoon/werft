import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { pendingRequests, sessions } from "./schema.ts";

// A person's one-time allow the built-in GitHub server ran a call on. The
// server judges merge, review and workflow calls against the allows on
// record again, so one allow runs one call, however the worker asks.
export const approvalSpends = pgTable(
  "approval_spends",
  {
    requestId: text("request_id")
      .primaryKey()
      .references(() => pendingRequests.requestId, { onDelete: "cascade" }),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    spentAt: timestamp("spent_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("approval_spends_session_idx").on(table.sessionId)],
);
