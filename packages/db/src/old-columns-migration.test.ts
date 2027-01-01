import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

const OLD_COLUMNS = "20261228033000_old_columns_go";

// The rows are as v0.6.21 left them, written by the columns it knows.
let client: PGlite;
let before: string;
/** Up to it alone: a later migration takes the columns it leaves. */
let through: string;
const waited = randomUUID();
const allowed = randomUUID();
const summary = randomUUID();

const upgrade = () => migrate(drizzle(client), { migrationsFolder: through });

const pushOf = async (agentId: string) =>
  (
    await client.query(
      "SELECT push_attached, push_approval FROM agent_github_settings WHERE agent_id = $1",
      [agentId],
    )
  ).rows[0];

beforeAll(async () => {
  before = migrationsThrough(OLD_COLUMNS, { exclusive: true });
  through = migrationsThrough(OLD_COLUMNS);
  client = new PGlite();
  await migrate(drizzle(client), { migrationsFolder: before });
  // The rows these name are not what is under test.
  await client.exec("SET session_replication_role = replica");
  for (const [agentId, approval] of [
    [waited, true],
    [allowed, false],
  ]) {
    await client.query(
      `INSERT INTO agent_github_settings (agent_id, workspace_id, repositories,
         push_approval, features, actions_allow, push_attached)
       VALUES ($1, gen_random_uuid(), '[]', $2, '{}', '[]', 'allow')`,
      [agentId, approval],
    );
  }
  await client.query(
    "INSERT INTO budget_limits (workspace_id, subject, cost_usd, tokens) VALUES (gen_random_uuid(), 'person_default', 5, 100)",
  );
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, installation_id,
       surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts,
       agent_id, release_id, visibility)
     VALUES ($1, gen_random_uuid(), 'owner', gen_random_uuid(),
       gen_random_uuid(), 'T1:C1:1', 'C1', '1', '1', gen_random_uuid(), 'r1', 'summary')`,
    [summary],
  );
}, 120_000);

afterAll(async () => {
  await client?.close();
  for (const folder of [before, through]) {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("[보안] the upgrade stops while a link says how it reports by its old column alone, changes none of the settings, and goes on once the link is moved", async () => {
  const stopped = await upgrade().then(
    () => null,
    (error: unknown) => String((error as { cause?: unknown }).cause ?? error),
  );
  expect(stopped).toContain("1 Slack session links still have no report mode");
  expect(await pushOf(waited)).toEqual({
    push_attached: "allow",
    push_approval: true,
  });
  await client.query(
    "UPDATE session_links SET report_mode = 'none' WHERE id = $1",
    [summary],
  );
  await upgrade();
}, 120_000);

test("[보안] an agent whose pushes waited for a person is left blocked, and no other's setting changes", async () => {
  expect(await pushOf(waited)).toEqual({
    push_attached: "deny",
    push_approval: false,
  });
  expect(await pushOf(allowed)).toEqual({
    push_attached: "allow",
    push_approval: false,
  });
  await expect(
    client.query("UPDATE agent_github_settings SET push_approval = true"),
  ).rejects.toThrow(/agent_github_settings_push_approval_check/);
});

test("a budget keeps its cost once its token count is gone", async () => {
  const { rows } = await client.query("SELECT * FROM budget_limits");
  expect(rows).toHaveLength(1);
  expect(Number((rows[0] as { cost_usd: string }).cost_usd)).toBe(5);
  expect(rows[0]).not.toHaveProperty("tokens");
});
