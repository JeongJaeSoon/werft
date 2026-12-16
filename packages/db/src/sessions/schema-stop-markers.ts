import { jsonb, text, timestamp } from "drizzle-orm/pg-core";

// The sessions columns that stop a session apart from admission_state, spread
// into the sessions table in this order.
export const sessionStopMarkerColumns = {
  // Revoked by the operator or an admin (by; null from before is the
  // operator, and only the operator lifts that). Apart from admission_state:
  // resume, start_fresh and a claim refuse while it is set.
  executionRevokedAt: timestamp("execution_revoked_at", {
    withTimezone: true,
  }),
  executionRevokedReason: text("execution_revoked_reason"),
  executionRevokedBy: text("execution_revoked_by"),
  // A Slack message among the sources of one of the session's turns was
  // deleted (stopOnDeletedSource). Like executionRevokedAt it is apart
  // from admission_state: the session stops, and resume, start_fresh and
  // every new message refuse while it is set. Nothing clears it; a close
  // ends the session.
  sourceDeletedAt: timestamp("source_deleted_at", { withTimezone: true }),
  adminStop: jsonb("admin_stop").$type<Record<"at" | "reason", string>>(),
};
