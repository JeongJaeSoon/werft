import { describe, expect, test } from "bun:test";
import {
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

  test.each([
    `INSERT INTO agents (id) SELECT id FROM users;`,
    `DELETE FROM "public"."agents";`,
    `UPDATE public.agents AS a SET kind = 'x';`,
    `UPDATE ONLY agents a\n  SET kind = 'x';`,
    `DO $$ BEGIN UPDATE agents SET kind = 'x'; END $$;`,
    `TRUNCATE agents;`,
  ])("%s writes rows", (sql) => {
    expect(
      problemsOf(
        migration(2, "2_own", sql),
        migration(1, "1_main", ADD),
        "unread",
      ),
    ).toHaveLength(1);
  });
});
