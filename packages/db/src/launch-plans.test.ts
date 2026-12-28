import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";

let client: PGlite;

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

beforeAll(async () => {
  client = await migratedPGlite();
  // The session a launch or a plan names is not what is under test.
  await client.exec("SET session_replication_role = replica");
});

afterAll(() => client.close());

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
