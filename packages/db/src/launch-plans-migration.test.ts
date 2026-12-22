import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

// By name: db:restack renumbers the migration and not this file.
const TAG =
  readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_launch_plans"),
  )?.tag ?? "launch_plans";

let client: PGlite;
let before: string;

const FROM_BEFORE = "exec-from-before";

/** An INSERT of a plan that launches, with `over` replacing or adding columns. */
const plan = (over: Record<string, string> = {}) => {
  const row: Record<string, string> = {
    session_id: `'${crypto.randomUUID()}'`,
    outcome: "'launch'",
    level: "'standard'",
    runtime: "'standard'",
    decided_by: "'agent_setting'",
    installed_standard: "true",
    installed_highest: "false",
    ...over,
  };
  return `INSERT INTO launch_plans (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).join(", ")})`;
};

/** The message a statement is refused with; null when it ran. */
const refused = (statement: string) =>
  client.exec(statement).then(
    () => null,
    (error: Error) => error.message,
  );

const statementsOf = () =>
  readFileSync(join(MIGRATIONS_FOLDER, `${TAG}.sql`), "utf8").split(
    "--> statement-breakpoint",
  );

beforeAll(async () => {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The session a launch or a plan names is not what is under test.
  await client.exec("SET session_replication_role = replica");
  await client.exec(
    `INSERT INTO worker_launches (execution_id, generation, backend) VALUES ('${FROM_BEFORE}', 1, 'local_docker')`,
  );
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

describe("launch plans", () => {
  test("every ALTER gives up after 30 s rather than queue the launches' writers behind a lock", () => {
    const statements = statementsOf().map((statement) =>
      statement
        .split("\n")
        .filter((line) => !line.startsWith("--"))
        .join("\n")
        .trim(),
    );
    expect(statements[0]).toBe("SET lock_timeout = '30s';");
    expect(statements.at(-1)).toBe("RESET lock_timeout;");
  });

  test("a launch from before reads as made with no plan, and an image before this one still writes launches", async () => {
    const planOf = (id: string) =>
      client
        .query<{ plan_id: string | null }>(
          "SELECT plan_id FROM worker_launches WHERE execution_id = $1",
          [id],
        )
        .then((result) => result.rows);
    expect(await planOf(FROM_BEFORE)).toEqual([{ plan_id: null }]);
    // An insert that names no plan_id, as an image before this one writes it.
    await client.exec(
      "INSERT INTO worker_launches (execution_id, generation, backend, runtime) VALUES ('exec-after-rollback', 1, 'local_docker', 'standard')",
    );
    expect(await planOf("exec-after-rollback")).toEqual([{ plan_id: null }]);
  });

  test("the migration runs again over itself", async () => {
    for (const statement of statementsOf()) await client.exec(statement);
    expect(
      (
        await client.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM worker_launches WHERE execution_id = $1",
          [FROM_BEFORE],
        )
      ).rows,
    ).toEqual([{ n: 1 }]);
  });

  test("a launch names a plan that is there, or none", async () => {
    await client.exec("SET session_replication_role = origin");
    try {
      expect(
        await refused(
          "INSERT INTO worker_launches (execution_id, generation, backend, plan_id) VALUES ('exec-bad-plan', 1, 'local_docker', gen_random_uuid())",
        ),
      ).toContain("worker_launches_plan_id_launch_plans_id_fk");
    } finally {
      await client.exec("SET session_replication_role = replica");
    }
  });
});

describe("what a launch plan row may hold", () => {
  test("a plan written without the installation's lowest level was made under reduced", async () => {
    const id = crypto.randomUUID();
    await client.exec(plan({ session_id: `'${id}'` }));
    expect(
      (
        await client.query<{ installed_lowest: string }>(
          "SELECT installed_lowest FROM launch_plans WHERE session_id = $1",
          [id],
        )
      ).rows,
    ).toEqual([{ installed_lowest: "reduced" }]);
  });

  test("a plan that launches names a runtime, and one that holds names none", async () => {
    expect(await refused(plan({ runtime: "NULL" }))).toContain(
      "launch_plans_runtime_outcome_check",
    );
    expect(
      await refused(
        plan({
          outcome: "'hold'",
          level: "'highest'",
          runtime: "'highest'",
          decided_by: "'installation'",
        }),
      ),
    ).toContain("launch_plans_runtime_outcome_check");
  });

  test.each([
    ["outcome", "'wait'", "launch_plans_outcome_check"],
    ["level", "'maximum'", "launch_plans_level_check"],
    ["runtime", "'vm'", "launch_plans_runtime_check"],
    ["deviation", "'unavailable'", "launch_plans_deviation_check"],
    ["decided_by", "'someone'", "launch_plans_decided_by_check"],
    ["agent_level", "'maximum'", "launch_plans_agent_level_check"],
    ["installed_lowest", "'maximum'", "launch_plans_installed_lowest_check"],
  ])(
    "%s takes only the values the contract names",
    async (column, value, constraint) => {
      expect(await refused(plan({ [column]: value }))).toContain(constraint);
    },
  );

  test("a plan that holds is never used, and one used is never also replaced", async () => {
    expect(
      await refused(
        plan({
          outcome: "'hold'",
          level: "'highest'",
          runtime: "NULL",
          deviation: "'highest_unavailable'",
          decided_by: "'installation'",
          worker_launch_id: "'exec-1'",
        }),
      ),
    ).toContain("launch_plans_hold_unused_check");
    expect(
      await refused(
        plan({ worker_launch_id: "'exec-1'", superseded_at: "now()" }),
      ),
    ).toContain("launch_plans_used_or_superseded_check");
  });

  test("a session has one open plan, and a used or replaced plan is not one", async () => {
    const id = `'${crypto.randomUUID()}'`;
    await client.exec(plan({ session_id: id }));
    expect(await refused(plan({ session_id: id }))).toContain(
      "launch_plans_open_session_idx",
    );
    await client.exec(
      `UPDATE launch_plans SET superseded_at = now() WHERE session_id = ${id}`,
    );
    expect(await refused(plan({ session_id: id }))).toBeNull();
    await client.exec(
      `UPDATE launch_plans SET worker_launch_id = 'exec-for-open' WHERE session_id = ${id} AND superseded_at IS NULL`,
    );
    expect(await refused(plan({ session_id: id }))).toBeNull();
  });

  test("a launch is named by one plan alone", async () => {
    await client.exec(plan({ worker_launch_id: "'exec-shared'" }));
    expect(
      await refused(plan({ worker_launch_id: "'exec-shared'" })),
    ).toContain("launch_plans_worker_launch_idx");
  });

  test("a plan names a session that is there", async () => {
    await client.exec("SET session_replication_role = origin");
    try {
      expect(await refused(plan())).toContain(
        "launch_plans_session_id_sessions_id_fk",
      );
    } finally {
      await client.exec("SET session_replication_role = replica");
    }
  });
});
