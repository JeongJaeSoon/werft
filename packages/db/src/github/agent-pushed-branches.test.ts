import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { AgentPushedBranches } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentPushedBranches } from "./agent-pushed-branches.ts";

describe("[보안] the branches agents have pushed to", () => {
  let client: PGlite;
  let branches: AgentPushedBranches;

  beforeAll(async () => {
    client = await migratedPGlite();
    branches = createPostgresAgentPushedBranches(drizzle(client) as never);
  });
  afterAll(async () => {
    await client.close();
  });

  const runHasStarted = () =>
    client.exec(
      "UPDATE agent_pushed_branches SET run_starts_before = now() - interval '1 second'",
    );

  test("a branch pushed to takes no run, on that repository alone", async () => {
    await branches.markPushed(1, "release/one");
    await branches.markPushed(1, "release/one");
    expect(await branches.holdForRun(1, "release/one")).toBe(false);
    expect(await branches.holdForRun(2, "release/one")).toBe(true);
    expect(await branches.holdForRun(1, "release/ONE")).toBe(true);
  });

  test("a branch a run may be starting on takes no push for a minute, and more runs", async () => {
    expect(await branches.holdForRun(3, "main")).toBe(true);
    expect(await branches.holdForRun(3, "main")).toBe(true);
    expect(await branches.markPushed(3, "main")).toBe(false);
    const { rows } = await client.query<{ left: number }>(
      "SELECT extract(epoch FROM run_starts_before - now())::float8 AS left FROM agent_pushed_branches WHERE github_repository_id = 3",
    );
    expect(rows[0]?.left).toBeGreaterThan(50);
    expect(rows[0]?.left).toBeLessThanOrEqual(60);
    await runHasStarted();
    expect(await branches.markPushed(3, "main")).toBe(true);
    expect(await branches.holdForRun(3, "main")).toBe(false);
  });

  test("a push already on record is not kept from another by a run that was refused", async () => {
    await branches.markPushed(4, "topic");
    expect(await branches.holdForRun(4, "topic")).toBe(false);
    expect(await branches.markPushed(4, "topic")).toBe(true);
  });

  test("the record names no session, release or agent it could go with", async () => {
    const { rows } = await client.query(
      `SELECT constraint_type FROM information_schema.table_constraints
       WHERE table_name = 'agent_pushed_branches' AND constraint_type = 'FOREIGN KEY'`,
    );
    expect(rows).toEqual([]);
    const columns = await client.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'agent_pushed_branches' ORDER BY column_name",
    );
    expect(columns.rows.map(({ column_name }) => column_name)).toEqual([
      "branch",
      "github_repository_id",
      "pushed_at",
      "run_starts_before",
    ]);
  });
});
