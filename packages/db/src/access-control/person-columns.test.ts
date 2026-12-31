import { expect, test } from "bun:test";
import { is } from "drizzle-orm";
import {
  getTableConfig,
  PgTable,
  pgTable,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import * as schema from "../schema.ts";
import { PERSON_COLUMNS } from "./person-columns.ts";

/** Names a person takes where no foreign key says so. */
const NAMES_A_PERSON =
  /(^|_)(user_id|actor|actor_id|by|by_user_id|by_id|requester_id|personal_subjects)$/;

/** Columns that read like a person's and hold none. */
const NOBODY = [
  "achievement_rules.superseded_by",
  // Whether an agent or a person did, not which.
  "conversation_message_threads.placed_by",
  // Which rule let it through.
  "egress_accesses.allowed_by",
  // A price list.
  "conversation_calls.priced_by",
  "conversation_calls.reserve_priced_by",
  "provider_exchanges.priced_by",
  "provider_usage.priced_by",
  "provider_usage_totals.priced_by",
  "conversation_turn_permits.refused_by",
  // A time.
  "conversation_turn_queue.take_by",
  "conversation_turn_queue.lease_ends_by",
  "conversation_turns.limit_reached_by",
  "conversation_turns.given_up_by",
  "deletion_replay.served_by",
  // How a session came to work on it: it opened it, or took it over.
  "github_work.started_by",
  "queue_messages.claimed_by",
  "session_achievements.superseded_by",
  "sessions.execution_revoked_by",
  // The app's own.
  "slack_installations.bot_user_id",
  "turns.taken_along_by",
];

function personColumnsOf(table: PgTable): string[] {
  const config = getTableConfig(table);
  const keyed = config.foreignKeys.flatMap((key) => {
    const { columns, foreignTable } = key.reference();
    return ["users", "memberships"].includes(getTableConfig(foreignTable).name)
      ? columns.map(({ name }) => name)
      : [];
  });
  return config.columns
    .map(({ name }) => name)
    .filter(
      (name) =>
        name !== "workspace_id" &&
        (keyed.includes(name) || NAMES_A_PERSON.test(name)),
    )
    .map((name) => `${config.name}.${name}`);
}

const inSchema = Object.values(schema)
  .filter((value) => is(value, PgTable))
  .flatMap((value) => personColumnsOf(value as PgTable));

const answered = Object.entries(PERSON_COLUMNS).flatMap(([table, columns]) =>
  Object.keys(columns).map((column) => `${table}.${column}`),
);

const unanswered = (columns: readonly string[]) =>
  columns.filter((one) => !answered.includes(one) && !NOBODY.includes(one));

test("every column that names a person says what becomes of it as they leave", () => {
  expect(unanswered(inSchema)).toEqual([]);
});

test("a column added without an answer is told, by its key or by its name", () => {
  const added = pgTable("notes", {
    keeper: uuid().references(() => schema.users.id),
    pinnedBy: text("pinned_by"),
    title: text(),
  });
  expect(unanswered(personColumnsOf(added))).toEqual([
    "notes.keeper",
    "notes.pinned_by",
  ]);
});

test("no answer is left of a column that is gone", () => {
  const all = Object.values(schema)
    .filter((value) => is(value, PgTable))
    .map((value) => getTableConfig(value as PgTable))
    .flatMap(({ name, columns }) =>
      columns.map((one) => `${name}.${one.name}`),
    );
  expect([...answered, ...NOBODY].filter((one) => !all.includes(one))).toEqual(
    [],
  );
});
