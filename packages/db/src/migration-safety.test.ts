import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { getTableName, isTable } from "drizzle-orm";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import {
  changelogReleases,
  contractProblems,
  GROWING_TABLES,
  migrationSafetyProblems,
  SMALL_TABLES,
} from "./migration-safety.ts";
import * as schema from "./schema.ts";
import { addMigration, migrationsWhere } from "./testing/migrations-through.ts";

const copies: string[] = [];

afterEach(() => {
  for (const folder of copies.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

// The packaged folder plus one migration after its newest.
function withMigration(sql: string): string {
  const folder = migrationsWhere(() => true);
  copies.push(folder);
  addMigration(folder, "under_test", sql);
  return folder;
}

// The file's time is left out.
const problemsOf = (...statements: string[]) =>
  migrationSafetyProblems(
    withMigration(statements.join("--> statement-breakpoint\n")),
  )
    .filter((problem) => /^\d+_under_test/.test(problem))
    .map((problem) => problem.replace(/^\d+_under_test/, "under_test"));

// Released before their table was on GROWING_TABLES, and a released migration
// does not change. Nothing is added: a new migration follows the rules.
const RELEASED = [
  "0203_worker_credentials_packages.sql: a new constraint on worker_credentials",
  "0240_push_intent_superseded_reason.sql: a new constraint on push_intents",
  "0270_remove_profiles.sql: the INSERT of slack_outbox rows",
  "0270_remove_profiles.sql: a NOT NULL column without a DEFAULT fails on a non-empty agent_releases",
  "0270_remove_profiles.sql: SET NOT NULL scans agent_releases",
  "0270_remove_profiles.sql: SET NOT NULL scans agent_releases",
  "0270_remove_profiles.sql: SET NOT NULL scans agent_releases",
  "0270_remove_profiles.sql: SET NOT NULL scans agent_releases",
  "0288_remove_external_credentials.sql: UPDATE on worker_credentials",
  "0322_budget_root_slack_bot.sql: a new constraint on budget_reservations",
  "0392_egress_denials.sql: a new constraint on worker_credentials",
  "0510_release_instructions_length.sql: VALIDATE CONSTRAINT agent_releases_instructions_length_check",
  "0518_routine_run_end_tokens.sql: a new constraint on routine_runs",
];

describe("migration safety", () => {
  test("the packaged migrations after the baseline follow the rules", () => {
    const problems = migrationSafetyProblems(MIGRATIONS_FOLDER);
    expect(
      problems.map((problem, i) =>
        problem.startsWith(RELEASED[i] ?? "\n") ? RELEASED[i] : problem,
      ),
    ).toEqual(RELEASED);
  });

  test("every table of the schema is told to grow or to stay small, once", () => {
    const tables: string[] = Object.values(schema)
      .filter((value) => isTable(value))
      .map((table) => getTableName(table));
    expect(
      [...GROWING_TABLES, ...Object.values(SMALL_TABLES).flat()].sort(),
    ).toEqual(tables.sort());
  });

  test.each([
    [
      "an index on a growing table outside a no-transaction migration is caught",
      [`CREATE INDEX "turns_status_idx" ON "turns" USING btree ("status");`],
      [
        "under_test.sql: index turns_status_idx on turns must be built CONCURRENTLY in a no-transaction migration",
      ],
    ],
    [
      "a concurrent build without the marker, or without dropping a failed build first, is caught",
      [`CREATE INDEX CONCURRENTLY "turns_status_idx" ON "turns" ("status");`],
      [
        'under_test.sql: CONCURRENTLY needs the migration\'s first line to be "-- migrate:no-transaction"',
        "under_test.sql: CREATE INDEX CONCURRENTLY turns_status_idx needs DROP INDEX CONCURRENTLY IF EXISTS turns_status_idx before it",
      ],
    ],
    [
      "a rerunnable concurrent build passes",
      [
        `-- migrate:no-transaction\nDROP INDEX CONCURRENTLY IF EXISTS "turns_status_idx";`,
        `CREATE INDEX CONCURRENTLY "turns_status_idx" ON "turns" ("status") WHERE "turns"."status" IN ('queued', 'running');`,
      ],
      [],
    ],
    [
      "DDL on a table the same migration creates is not checked",
      [
        `CREATE TABLE "session_event_archives" ("id" bigserial PRIMARY KEY NOT NULL, "session_id" uuid NOT NULL);`,
        `CREATE INDEX "session_event_archives_session_idx" ON "session_event_archives" ("session_id");`,
      ],
      [],
    ],
    [
      "an INSERT that goes by the order of the columns is caught",
      [
        `INSERT INTO "teams" SELECT * FROM "teams_old";`,
        `INSERT INTO teams VALUES ('a');`,
        `INSERT INTO teams AS t (SELECT 1);`,
        `DO $$ BEGIN INSERT INTO public.teams VALUES ('a'); END $$;`,
        `INSERT INTO teams ("id") SELECT "id" FROM "teams_old";`,
        `INSERT INTO teams ("id") VALUES ('a');`,
        `INSERT INTO teams DEFAULT VALUES;`,
      ],
      Array(4).fill(
        "under_test.sql: the INSERT of teams rows goes by the order of the columns, which can differ between databases; name them",
      ),
    ],
    [
      "a constraint validated in the migration that adds it is caught",
      [
        `ALTER TABLE "events" ADD CONSTRAINT "events_turn_fk" FOREIGN KEY ("turn_id") REFERENCES "turns"("id") NOT VALID;`,
        `ALTER TABLE "events" VALIDATE CONSTRAINT "events_turn_fk";`,
      ],
      [
        "under_test.sql: VALIDATE CONSTRAINT events_turn_fk runs under the lock its ADD took; validate it in a later migration",
      ],
    ],
    [
      "an unnamed concurrent index and statements without a breakpoint between them are caught",
      [
        `-- migrate:no-transaction\nCREATE INDEX CONCURRENTLY ON "turns" ("status");`,
        `DROP INDEX CONCURRENTLY IF EXISTS "a";\nCREATE INDEX CONCURRENTLY "a" ON "turns" ("status");`,
      ],
      [
        "under_test.sql: CREATE INDEX CONCURRENTLY on turns needs a name, so a failed build can be dropped before the next try",
        'under_test.sql: more than one statement between breakpoints; put "--> statement-breakpoint" after each',
      ],
    ],
    [
      "the safe forms of the same changes pass",
      [
        `ALTER TABLE "events" ADD COLUMN "kind" text DEFAULT 'event' NOT NULL;`,
        `ALTER TABLE "events" ADD COLUMN "seen_at" timestamp with time zone DEFAULT now();`,
        `ALTER TABLE "sessions" ADD CONSTRAINT "sessions_x_check" CHECK ("sessions"."x" >= 0) NOT VALID;`,
        `ALTER TABLE "turns" VALIDATE CONSTRAINT "turns_y_check";`,
        `ALTER TABLE "events" ADD COLUMN "unique_ref" text;`,
        `UPDATE "slack_apps" SET "x" = 1;`,
        `CREATE FUNCTION f() RETURNS void AS $$ BEGIN PERFORM 1; PERFORM 2; END $$ LANGUAGE plpgsql;`,
        `CREATE FUNCTION g() RETURNS void AS $fn$ BEGIN PERFORM 1; PERFORM 2; END $fn$ LANGUAGE plpgsql;`,
        `ALTER TABLE "events" ADD COLUMN "sep" text DEFAULT ';x'; -- a note`,
        `ALTER TABLE "events" ADD COLUMN "generated" text;`,
        `ALTER TABLE "events" ADD COLUMN "references" text;`,
      ],
      [],
    ],
    [
      "the rerunnable forms pass in a no-transaction migration",
      [
        `${"-- migrate:no-transaction\n"}CREATE TABLE IF NOT EXISTS "widgets" ("id" uuid);`,
        `DROP INDEX CONCURRENTLY IF EXISTS "widgets_id_idx";`,
        `CREATE INDEX CONCURRENTLY "widgets_id_idx" ON "widgets" ("id");`,
        `CREATE INDEX IF NOT EXISTS "widgets_kind_idx" ON "widgets" ("kind");`,
        `ALTER TABLE "widgets" ADD COLUMN IF NOT EXISTS "kind" text;`,
        `ALTER TABLE "widgets" DROP CONSTRAINT IF EXISTS "widgets_kind_check";`,
        `ALTER TABLE "widgets" ADD CONSTRAINT "widgets_kind_check" CHECK ("kind" <> '') NOT VALID;`,
        `ALTER TABLE "widgets" DROP COLUMN IF EXISTS "old";`,
        `CREATE OR REPLACE FUNCTION f() RETURNS void AS $$ BEGIN END $$ LANGUAGE plpgsql;`,
        `DROP TRIGGER IF EXISTS "widgets_t" ON "widgets";`,
        `CREATE TRIGGER "widgets_t" BEFORE UPDATE ON "widgets" FOR EACH ROW EXECUTE FUNCTION f();`,
        `DO $$ BEGIN CREATE TYPE "widget_kind" AS ENUM ('a'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;`,
        `ALTER TYPE "widget_kind" ADD VALUE IF NOT EXISTS 'b';`,
        `CREATE SEQUENCE IF NOT EXISTS "widgets_seq";`,
        `DROP TABLE IF EXISTS "gadgets";`,
        `UPDATE "widgets" SET "kind" = 'a' WHERE "kind" IS NULL;`,
      ],
      [],
    ],
    [
      "a migration in a transaction rolls back whole, so it is not checked for a second run",
      [
        `CREATE TABLE "widgets" ("id" uuid);`,
        `ALTER TABLE "widgets" ADD COLUMN "kind" text;`,
      ],
      [],
    ],
  ])("%s", (_name, statements, expected) => {
    expect(problemsOf(...statements)).toEqual(expected);
  });

  test("rewrites, locked scans and in-transaction backfills of a growing table are caught", () => {
    expect(
      problemsOf(
        `ALTER TABLE "events" ADD COLUMN "token" uuid DEFAULT gen_random_uuid();`,
        `ALTER TABLE "events" ADD COLUMN "kind" text NOT NULL;`,
        `ALTER TABLE "turns" ALTER COLUMN "message" SET DATA TYPE varchar(100);`,
        `ALTER TABLE "turns" ALTER COLUMN "actor_id" SET NOT NULL;`,
        `ALTER TABLE "sessions" ADD CONSTRAINT "sessions_x_check" CHECK ("sessions"."x" >= 0);`,
        `ALTER TABLE "sessions" ADD CONSTRAINT "sessions_x_uniq" UNIQUE("x");`,
        `UPDATE "turns" SET "x" = 1;`,
      ).map((problem) => problem.split(": ")[1]?.split(";")[0]),
    ).toEqual([
      "a volatile DEFAULT on a new column rewrites events",
      "a NOT NULL column without a DEFAULT fails on a non-empty events",
      "changing a column type rewrites turns under an exclusive lock",
      "SET NOT NULL scans turns under an exclusive lock",
      "a new constraint on sessions scans it under a lock that blocks writes",
      "a new UNIQUE or PRIMARY KEY constraint builds its index on sessions under an exclusive lock",
      "UPDATE on turns inside the migration holds its row locks until the whole migration commits",
    ]);
  });

  test("the shorter spellings of the same changes are caught", () => {
    expect(
      problemsOf(
        `ALTER TABLE "events" ADD "token" uuid DEFAULT gen_random_uuid();`,
        `ALTER TABLE "events" ADD COLUMN "n" serial NOT NULL;`,
        `ALTER TABLE "events" ADD COLUMN "n" bigint GENERATED ALWAYS AS IDENTITY;`,
        `ALTER TABLE "events" ADD COLUMN "ref" text UNIQUE;`,
        `ALTER TABLE "events" ADD COLUMN "turn" uuid REFERENCES "turns"("id");`,
        `ALTER TABLE "events" ADD FOREIGN KEY ("turn_id") REFERENCES "turns"("id");`,
        `ALTER TABLE "events" ADD UNIQUE ("ref");`,
        `WITH old AS (SELECT 1) UPDATE "turns" SET "x" = 1;`,
      ).map((problem) => problem.split(": ")[1]?.split(";")[0]),
    ).toEqual([
      "a volatile DEFAULT on a new column rewrites events",
      "a serial, identity or generated column rewrites events",
      "a serial, identity or generated column rewrites events",
      "a UNIQUE, PRIMARY KEY or REFERENCES clause on a new column locks events while it builds or checks",
      "a UNIQUE, PRIMARY KEY or REFERENCES clause on a new column locks events while it builds or checks",
      "a new constraint on events scans it under a lock that blocks writes",
      "a new UNIQUE or PRIMARY KEY constraint builds its index on events under an exclusive lock",
      "UPDATE on turns inside the migration holds its row locks until the whole migration commits",
    ]);
  });

  test("a no-transaction migration that a failure part way would stop from running again is caught", () => {
    const again = " to run again after a failure part way";
    expect(
      problemsOf(
        `${"-- migrate:no-transaction\n"}CREATE TABLE "widgets" ("id" uuid);`,
        `CREATE INDEX "widgets_id_idx" ON "widgets" ("id");`,
        `ALTER TABLE "widgets" ADD COLUMN "kind" text;`,
        `ALTER TABLE "widgets" ADD CONSTRAINT "widgets_kind_check" CHECK ("kind" <> '') NOT VALID;`,
        `ALTER TABLE "widgets" ADD CHECK ("kind" <> '') NOT VALID;`,
        `ALTER TABLE "widgets" DROP COLUMN "old";`,
        `ALTER TABLE "widgets" RENAME COLUMN "a" TO "b";`,
        `CREATE FUNCTION f() RETURNS void AS $$ BEGIN END $$ LANGUAGE plpgsql;`,
        `CREATE TRIGGER "widgets_t" BEFORE UPDATE ON "widgets" FOR EACH ROW EXECUTE FUNCTION f();`,
        `CREATE TYPE "widget_kind" AS ENUM ('a');`,
        `ALTER TYPE "widget_kind" ADD VALUE 'b';`,
        `CREATE SEQUENCE "widgets_seq";`,
        `DROP TABLE "gadgets";`,
      ).map((problem) => problem.replace(again, "")),
    ).toEqual([
      "under_test.sql: CREATE TABLE needs IF NOT EXISTS",
      "under_test.sql: index widgets_id_idx needs IF NOT EXISTS, or DROP INDEX IF EXISTS before it",
      "under_test.sql: column kind needs ADD COLUMN IF NOT EXISTS",
      "under_test.sql: constraint widgets_kind_check needs DROP CONSTRAINT IF EXISTS before it",
      "under_test.sql: a constraint needs a name, so a second run can drop it first",
      "under_test.sql: DROP COLUMN and DROP CONSTRAINT need IF EXISTS",
      "under_test.sql: a rename fails once done; do it in a DO block that checks the name",
      "under_test.sql: CREATE FUNCTION and CREATE VIEW need OR REPLACE",
      "under_test.sql: trigger widgets_t needs DROP TRIGGER IF EXISTS before it",
      "under_test.sql: CREATE TYPE has no IF NOT EXISTS; create it in a DO block that checks pg_type",
      "under_test.sql: ALTER TYPE ... ADD VALUE needs IF NOT EXISTS",
      "under_test.sql: CREATE SEQUENCE, SCHEMA and EXTENSION need IF NOT EXISTS",
      "under_test.sql: DROP needs IF EXISTS",
    ]);
  });
});

describe("contract migrations", () => {
  // Newest first, as CHANGELOG.md lists them.
  const releases = ["v0.1.3", "v0.1.2", "v0.1.1", "v0.1.0"];
  // Only the migration under test: the packaged ones name real releases,
  // which the test above checks against CHANGELOG.md.
  const packagedHead = readJournal(MIGRATIONS_FOLDER).at(-1)?.idx ?? -1;
  const contractsOf = (...statements: string[]) =>
    contractProblems(
      withMigration(statements.join("--> statement-breakpoint\n")),
      releases,
      packagedHead,
    ).map((problem) => problem.replace(/^\d+_under_test/, "under_test"));
  const unmarked = (how: string, target: string) =>
    `under_test.sql: ${how} ${target} while a release in the support window may still use it; ` +
    `name the last release that did with "-- contract: ${target} last used by vX.Y.Z"`;

  test("the packaged migrations follow the rule", () => {
    expect(contractProblems(MIGRATIONS_FOLDER)).toEqual([]);
  });

  test("CHANGELOG.md lists its releases newest first", () => {
    const listed = changelogReleases();
    expect(listed).toContain("v0.1.0");
    expect(listed.at(-1)).toBe("v0.1.0");
  });

  test.each([
    [
      "a drop or rename without the last release that used it is caught",
      [
        `ALTER TABLE "sessions" DROP COLUMN "title";`,
        `ALTER TABLE "public"."sessions" DROP COLUMN IF EXISTS "note", DROP "kind";`,
        `DROP TABLE "events", "turns";`,
        `ALTER TABLE "agents" RENAME COLUMN "name" TO "label";`,
        `ALTER TABLE "agents" RENAME TO "assistants";`,
      ],
      [
        unmarked("DROP COLUMN", "sessions.title"),
        unmarked("DROP COLUMN", "sessions.note"),
        unmarked("DROP COLUMN", "sessions.kind"),
        unmarked("DROP TABLE", "events"),
        unmarked("DROP TABLE", "turns"),
        unmarked("RENAME COLUMN", "agents.name"),
        unmarked("RENAME TO", "agents"),
      ],
    ],
    [
      "changes that keep the data, and tables the migration creates, pass",
      [
        `ALTER TABLE "sessions" DROP CONSTRAINT "sessions_x_check";`,
        `ALTER TABLE "sessions" ALTER COLUMN "x" DROP DEFAULT;`,
        `ALTER TABLE "sessions" ALTER COLUMN "x" DROP NOT NULL;`,
        `ALTER TABLE "sessions" RENAME CONSTRAINT "a" TO "b";`,
        `DROP INDEX IF EXISTS "sessions_x_idx";`,
        `CREATE TABLE "scratch" ("id" text PRIMARY KEY, "x" text);`,
        `ALTER TABLE "scratch" DROP COLUMN "x";`,
        `DROP TABLE "scratch";`,
      ],
      [],
    ],
    [
      "comments, quoting, schemas and option order do not hide a drop",
      [
        `/* cleanup */ ALTER TABLE sessions DROP COLUMN title;`,
        `ALTER TABLE sessions DROP /* cleanup */ COLUMN note;`,
        `ALTER TABLE "other"."sessions" DROP COLUMN kind;`,
        `DROP TABLE "session-data" CASCADE;`,
        `ALTER TABLE IF EXISTS ONLY sessions DROP COLUMN mode;`,
        `ALTER TABLE ONLY sessions * DROP COLUMN step;`,
        `ALTER TABLE sessions SET SCHEMA archive;`,
      ],
      [
        unmarked("DROP COLUMN", "sessions.title"),
        unmarked("DROP COLUMN", "sessions.note"),
        unmarked("DROP COLUMN", "sessions.kind"),
        unmarked("DROP TABLE", "session-data"),
        unmarked("DROP COLUMN", "sessions.mode"),
        unmarked("DROP COLUMN", "sessions.step"),
        unmarked("SET SCHEMA", "sessions"),
      ],
    ],
    [
      "DDL inside a dollar-quoted body is read, and SQL built in a string refused",
      [
        `DO $$ BEGIN ALTER TABLE sessions DROP COLUMN title; END $$;`,
        `DO $body$ BEGIN EXECUTE 'ALTER TABLE sessions DROP COLUMN ' || 'note'; END $body$;`,
      ],
      [
        unmarked("DROP COLUMN", "sessions.title"),
        `under_test.sql: SQL built in a string may drop or rename ("ALTER TABLE sessions DROP COLUMN "); write it as a plain statement`,
      ],
    ],
    [
      "only the very table the migration made is exempt",
      [
        `CREATE TABLE archive.sessions (id int);`,
        `ALTER TABLE public.sessions DROP COLUMN title;`,
        `ALTER TABLE sessions DROP COLUMN note;`,
        `CREATE TEMP TABLE agents (id int);`,
        `DROP TABLE public.agents;`,
        `DO $$ BEGIN IF false THEN CREATE TABLE turns (id int); END IF; ALTER TABLE turns DROP COLUMN step; END $$;`,
        `CREATE TEMP TABLE events (id int);`,
        `DROP TABLE events;`,
        `DROP TABLE events;`,
        `CREATE TABLE "a.b".c (id int);`,
        `DROP TABLE a."b.c";`,
        `CREATE TEMP TABLE agents AS SELECT * FROM public.agents;`,
        `ALTER TABLE agents RENAME TO agents_backup;`,
        `DROP TABLE agents;`,
      ],
      [
        unmarked("DROP COLUMN", "sessions.title"),
        unmarked("DROP COLUMN", "sessions.note"),
        unmarked("DROP TABLE", "agents"),
        unmarked("DROP COLUMN", "turns.step"),
        unmarked("DROP TABLE", "events"),
        unmarked("DROP TABLE", "b.c"),
        unmarked("DROP TABLE", "agents"),
      ],
    ],
    [
      "a body written as a quoted string is read too",
      [
        `DO 'BEGIN ALTER TABLE sessions DROP COLUMN title; END';`,
        `CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS 'BEGIN ALTER TABLE sessions RENAME TO s; END';`,
      ],
      [
        unmarked("DROP COLUMN", "sessions.title"),
        unmarked("RENAME TO", "sessions"),
      ],
    ],
    [
      "a schema drop is refused outright",
      [`DROP SCHEMA public CASCADE;`],
      [
        "under_test.sql: DROP SCHEMA drops every table in it; drop each table on its own",
      ],
    ],
    [
      "CREATE TABLE IF NOT EXISTS does not make an existing table new",
      [
        `CREATE TABLE IF NOT EXISTS sessions (id int);`,
        `ALTER TABLE sessions DROP COLUMN title;`,
      ],
      [unmarked("DROP COLUMN", "sessions.title")],
    ],
    [
      "a temporary table the migration makes may be dropped",
      [
        `CREATE TEMP TABLE scratch AS SELECT 1;`,
        `DROP TABLE scratch;`,
        `CREATE UNLOGGED TABLE staging (id int);`,
        `DROP TABLE IF EXISTS staging;`,
        `CREATE TABLE moving (id int);`,
        `ALTER TABLE moving RENAME TO moved;`,
        `ALTER TABLE moved SET SCHEMA archive;`,
        `ALTER TABLE archive.moved DROP COLUMN id;`,
        `DROP TABLE archive.moved;`,
      ],
      [],
    ],
  ])("%s", (_name, statements, expected) => {
    expect(contractsOf(...statements)).toEqual(expected);
  });

  test("the last user needs two releases after it", () => {
    const drop = (release: string) =>
      contractsOf(
        `-- contract: sessions.title last used by ${release}\nALTER TABLE "sessions" DROP COLUMN "title";`,
      );
    expect(drop("v0.1.3")).toEqual([
      "under_test.sql: DROP COLUMN sessions.title needs 2 releases after v0.1.3, its last user; CHANGELOG.md has 0",
    ]);
    expect(drop("v0.1.2")).toEqual([
      "under_test.sql: DROP COLUMN sessions.title needs 2 releases after v0.1.2, its last user; CHANGELOG.md has 1",
    ]);
    expect(drop("v0.1.1")).toEqual([]);
    expect(drop("v0.0.9")).toEqual([
      "under_test.sql: sessions.title names v0.0.9, which is no release heading in CHANGELOG.md",
    ]);
  });

  test("a quoted column named like a keyword is still a column", () => {
    expect(
      contractsOf(
        `ALTER TABLE sessions RENAME COLUMN "constraint" TO label;`,
        `ALTER TABLE sessions RENAME "to" TO target;`,
      ),
    ).toEqual([
      unmarked("RENAME COLUMN", "sessions.constraint"),
      unmarked("RENAME COLUMN", "sessions.to"),
    ]);
    expect(
      contractsOf(`ALTER TABLE "sessions" DROP COLUMN "default";`),
    ).toEqual([unmarked("DROP COLUMN", "sessions.default")]);
  });
});
