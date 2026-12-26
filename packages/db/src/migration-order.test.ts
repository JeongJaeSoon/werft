import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import {
  type MergedChange,
  mergedOrderProblems,
  type OrderedMigration,
  rowOrderProblems,
} from "./testing/migration-order.ts";

const migration = (
  when: number,
  tag: string,
  sql: string,
): OrderedMigration => ({ tag, when, sql });
const problemsOf = (
  own: OrderedMigration,
  main: OrderedMigration,
  read: "read" | "unread",
) =>
  rowOrderProblems(
    [own, main],
    new Set([main.tag]),
    new Set(read === "read" ? [own.tag, main.tag] : [own.tag]),
  );

const ADD = `ALTER TABLE "agents" ADD COLUMN "kind" text;`;
const FILL = `UPDATE "agents" SET "kind" = 'plain' WHERE "kind" IS NULL;`;

describe("rowOrderProblems", () => {
  test("a write to a table that a migration not yet in the branch changes is caught, whichever writes", () => {
    for (const [own, main] of [
      [FILL, ADD],
      [ADD, FILL],
    ] as const) {
      expect(
        problemsOf(
          migration(2, "2_own", own),
          migration(1, "1_main", main),
          "unread",
        ),
      ).toEqual([
        "2_own.sql and main's 1_main.sql both name agents, and one of them writes rows: merge main and read yours as running after it",
      ]);
    }
  });

  test("once main is in the branch, only one timed before main's is caught", () => {
    const main = migration(5, "5_main", ADD);
    expect(problemsOf(migration(9, "9_own", FILL), main, "read")).toEqual([]);
    const [problem, ...rest] = problemsOf(
      migration(2, "2_own", FILL),
      main,
      "read",
    );
    expect(rest).toEqual([]);
    expect(problem).toMatch(
      /writes rows: run `git mv packages\/db\/migrations\/2_own\.sql packages\/db\/migrations\/\d{14}_own\.sql`$/,
    );
  });

  test("two that write no rows, and two that share no table, pass", () => {
    const late = (own: string, main: string) =>
      problemsOf(
        migration(1, "1_own", own),
        migration(2, "2_main", main),
        "unread",
      );
    expect(late(ADD, `CREATE INDEX "x" ON "agents" ("name");`)).toEqual([]);
    expect(late(FILL, `ALTER TABLE "users" ADD COLUMN "x" text;`)).toEqual([]);
    expect(late(FILL, "-- agents\nSELECT 1;")).toEqual([]);
    // Words that only look like a write.
    expect(
      late(
        `ALTER TABLE "agents" ADD FOREIGN KEY ("x") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE SET NULL;`,
        `-- UPDATE agents SET kind\nCREATE TRIGGER "t" BEFORE UPDATE OF "kind" ON "agents" FOR EACH ROW EXECUTE FUNCTION f();`,
      ),
    ).toEqual([]);
  });

  /** Whether a pull request with `own` is refused over `main`, and the other way. */
  const refused = (own: string, main: string) =>
    [
      [own, main],
      [main, own],
    ].map(
      ([one = "", other = ""]) =>
        problemsOf(
          migration(2, "2_own", one),
          migration(1, "1_main", other),
          "unread",
        ).length,
    );

  test.each([
    `INSERT INTO agents (id) SELECT id FROM users;`,
    `DELETE FROM "public"."agents";`,
    `DELETE FROM ONLY agents AS "a" USING users u WHERE true;`,
    `MERGE INTO "agents" AS "a" USING users u ON false WHEN MATCHED THEN DELETE;`,
    `TRUNCATE agents;`,
    `COPY agents FROM '/x';`,
    // UPDATE, however its table and alias are written: 0201, 0270 and 0306.
    `UPDATE "agents" AS "old" SET "kind" = 'x' WHERE "old"."kind" IS NULL;`,
    `UPDATE "agents" SET "kind" = 'x';`,
    `UPDATE "public"."agents" SET "kind" = 'x';`,
    `UPDATE public.agents AS a SET kind = 'x';`,
    `UPDATE ONLY agents a\n  SET kind = 'x';`,
    `UPDATE "agents" "a" SET "kind" = 'x';`,
    `UPDATE "agents" * SET "kind" = 'x';`,
    `UPDATE /* all */ "agents" SET "kind" = 'x';`,
    `/* why; */ update AGENTS set kind = 'x';`,
    `WITH "x" AS (SELECT 1) UPDATE "agents" AS "a" SET "kind" = 'x' FROM "x";`,
    `WITH moved AS (UPDATE agents SET kind = 'x' RETURNING id) SELECT 1;`,
    `CREATE FUNCTION f() RETURNS trigger AS $f$ BEGIN\n  UPDATE "agents" AS "t" SET "kind" = 'x'; RETURN NULL; END $f$ LANGUAGE plpgsql;`,
    `DO $$ BEGIN UPDATE agents SET kind = 'x'; END $$;`,
    // Behind what a line-by-line reading takes for a comment or an end.
    `COMMENT ON TABLE users IS '--'; UPDATE "agents" SET "kind" = 'x';`,
    `COMMENT ON TABLE users IS E'\\'--'; UPDATE agents SET kind = 'x';`,
    `CREATE INDEX "i" ON "users" ("id")--> statement-breakpoint\nUPDATE "agents" SET "kind" = 'x';`,
    // Rows a definition writes.
    `ALTER TABLE "agents" ALTER COLUMN "kind" SET DATA TYPE integer USING length("kind");`,
    `CREATE TABLE "kinds" AS SELECT "kind" FROM "agents";`,
    // Its table is in no text here, so it may be any.
    `DO $$ BEGIN EXECUTE format('UPDATE %I SET kind = 1', 'agents'); END $$;`,
    `DO $$ BEGIN EXECUTE 'UPDATE ' || quote_ident('age' || 'nts') || ' SET kind = 1'; END $$;`,
    `CREATE FUNCTION f(t text) RETURNS void AS $f$ BEGIN EXECUTE format('LOCK TABLE %I', t); END $f$ LANGUAGE plpgsql;`,
    `SELECT fill_kinds();`,
  ])("%s writes rows", (sql) => {
    expect(refused(sql, ADD)).toEqual([1, 1]);
  });

  test.each([
    `SET lock_timeout = '5s'; RESET lock_timeout;`,
    `CREATE TABLE "kinds" ("agent" text REFERENCES "agents", "n" bigint GENERATED ALWAYS AS IDENTITY, "m" int GENERATED ALWAYS AS (1) STORED);`,
    `CREATE UNIQUE INDEX CONCURRENTLY "i" ON "agents" ("name");`,
    `REVOKE EXECUTE ON FUNCTION f() FROM PUBLIC; LOCK TABLE agents; ANALYZE agents;`,
    `CREATE CONSTRAINT TRIGGER "t" AFTER UPDATE ON "agents" FOR EACH ROW EXECUTE FUNCTION f();`,
  ])("%s writes none", (sql) => {
    expect(refused(sql, ADD)).toEqual([0, 0]);
  });

  test("the packaged migrations that write under a quoted alias are read as writing", () => {
    for (const [tag, table] of [
      ["0201_session_data_rollups", "tool_call_outcomes"],
      ["0270_remove_profiles", "agents"],
      ["0306_skill_superseded_versions", "extension_bundles"],
    ] as const) {
      const sql = readFileSync(join(MIGRATIONS_FOLDER, `${tag}.sql`), "utf8");
      const add = `ALTER TABLE "${table}" ADD COLUMN "kind" text;`;
      expect([tag, ...refused(sql, add)]).toEqual([tag, 1, 1]);
    }
  });

  test("a table nobody can read here may be any one, but one that names none is not touched", () => {
    const unreadable = `SELECT fill_kinds();`;
    expect(refused(unreadable, unreadable)).toEqual([1, 1]);
    expect(refused(unreadable, `CREATE TYPE "x" AS ENUM ('a');`)).toEqual([
      0, 0,
    ]);
  });
});

describe("mergedOrderProblems", () => {
  const all = [
    migration(1, "1_first", ADD),
    migration(2, "2_second", FILL),
    migration(3, "3_other", `CREATE TYPE "x" AS ENUM ('a');`),
  ];
  const has = (...tags: string[]) => new Set(tags);
  /** What each change's pull request had besides its own migration. */
  const changes = (second: string[], ...later: MergedChange[]) => [
    { before: has(), after: has("1_first"), head: has("1_first") },
    {
      before: has("1_first"),
      after: has("1_first", "2_second"),
      head: has("2_second", ...second),
    },
    ...later,
  ];
  const other = {
    before: has("1_first", "2_second"),
    after: has("1_first", "2_second", "3_other"),
    head: has("1_first", "2_second", "3_other"),
  };

  test("a pair that came in untested is caught, and still is after a change that has nothing to do with it", () => {
    const problem =
      '2_second.sql came into main after 1_first.sql, and its pull request was not tested with it. They both name agents, and one of them writes rows: read the two in that order, put right in a new migration what they left wrong, and list "2_second after 1_first" in READ_TOGETHER with why it is right now';
    expect(mergedOrderProblems(all, changes([]), {})).toEqual([problem]);
    expect(mergedOrderProblems(all, changes([], other), {})).toEqual([problem]);
  });

  test("a pull request that held the earlier one passes", () => {
    expect(mergedOrderProblems(all, changes(["1_first"], other), {})).toEqual(
      [],
    );
  });

  test("a pair somebody read together passes, and only that pair", () => {
    const why = "the fill also takes rows written before the column";
    expect(
      mergedOrderProblems(all, changes([]), {
        "2_second after 1_first": why,
      }),
    ).toEqual([]);
    expect(
      mergedOrderProblems(all, changes([]), {
        "1_first after 2_second": why,
      }),
    ).toHaveLength(1);
  });
});
