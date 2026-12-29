import { bigint, pgTable } from "drizzle-orm/pg-core";
import { turns } from "./schema.ts";

// The turn that carries a parked one on with its answers, delivered ahead of
// the session's other queued turns. Its own table, so turns rows stay as
// narrow as the plans over them were tuned for.
export const turnContinuations = pgTable("turn_continuations", {
  turnId: bigint("turn_id", { mode: "number" })
    .primaryKey()
    .references(() => turns.id, { onDelete: "cascade" }),
  parkedTurnId: bigint("parked_turn_id", { mode: "number" })
    .notNull()
    .unique()
    .references(() => turns.id, { onDelete: "cascade" }),
});
