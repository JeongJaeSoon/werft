import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { AgentPushedBranches } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  agentHasPushed,
  createPostgresAgentPushedBranches,
} from "./agent-pushed-branches.ts";

const branch = (name: string) => ({ name, kind: "branch" as const });
const tag = (name: string) => ({ name, kind: "tag" as const });
const MAIN = { name: "main", kind: "default_branch" as const };

describe("the names agents have pushed to", () => {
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
    const one = branch("release/one");
    await branches.markPushed(1, one);
    await branches.markPushed(1, one);
    expect(await branches.holdForRun(1, one)).toBe(false);
    expect(await branches.holdForRun(2, one)).toBe(true);
    expect(await branches.holdForRun(1, branch("release/ONE"))).toBe(true);
  });

  test("[보안] a push, a merge and a merge still open are an agent's, and a run alone is not", async () => {
    const pushed = (repository: number, name = "main") =>
      agentHasPushed(drizzle(client) as never, repository, name);
    expect(await pushed(20)).toBe(false);
    await branches.markPushed(20, MAIN);
    expect(await pushed(20)).toBe(true);
    expect(await pushed(20, "other")).toBe(false);
    expect(await pushed(21)).toBe(false);

    await branches.startMerge(22, MAIN);
    expect(await pushed(22)).toBe(true);
    await branches.endMerge(22, "main", false);
    expect(await pushed(22)).toBe(false);
    await branches.startMerge(22, MAIN);
    await branches.endMerge(22, "main", true);
    expect(await pushed(22)).toBe(true);

    await branches.holdForRun(23, MAIN);
    expect(await pushed(23)).toBe(false);
  });

  test("a branch and a tag of one name", async () => {
    await branches.markPushed(9, tag("v1"));
    expect(await branches.holdForRun(9, branch("v1"))).toBe(false);
  });

  test("the default branch, after a push and after a merge", async () => {
    await branches.markPushed(10, MAIN);
    expect(await branches.holdForRun(10, MAIN)).toBe(true);
    // It is asked for a run at any time, so it is held off none.
    expect(await branches.markPushed(10, MAIN)).toBe(true);
    expect(await branches.startMerge(10, MAIN)).toBe(true);
    await branches.endMerge(10, "main", true);
    expect(await branches.holdForRun(10, MAIN)).toBe(true);
  });

  test("the default branch and a tag, in whichever order they came", async () => {
    await branches.markPushed(11, tag("main"));
    expect(await branches.holdForRun(11, MAIN)).toBe(false);

    await branches.markPushed(12, MAIN);
    await branches.markPushed(12, tag("main"));
    await branches.markPushed(12, MAIN);
    expect(await branches.holdForRun(12, MAIN)).toBe(false);

    // A run being started keeps the tag off, as it does any other name.
    expect(await branches.holdForRun(13, MAIN)).toBe(true);
    expect(await branches.markPushed(13, tag("main"))).toBe(false);
  });

  test("a branch that is no longer the default one", async () => {
    await branches.markPushed(14, MAIN);
    expect(await branches.holdForRun(14, branch("main"))).toBe(false);
    await branches.startMerge(15, MAIN);
    await branches.endMerge(15, "main", true);
    expect(await branches.holdForRun(15, branch("main"))).toBe(false);
  });

  test("a branch a run may be starting on takes no push for a minute, and more runs", async () => {
    const topic = branch("topic");
    expect(await branches.holdForRun(3, topic)).toBe(true);
    expect(await branches.holdForRun(3, topic)).toBe(true);
    expect(await branches.markPushed(3, topic)).toBe(false);
    const { rows } = await client.query<{ left: number }>(
      "SELECT extract(epoch FROM run_starts_before - now())::float8 AS left FROM agent_pushed_branches WHERE github_repository_id = 3",
    );
    expect(rows[0]?.left).toBeGreaterThan(50);
    expect(rows[0]?.left).toBeLessThanOrEqual(60);
    await runHasStarted();
    expect(await branches.markPushed(3, topic)).toBe(true);
    expect(await branches.holdForRun(3, topic)).toBe(false);
  });

  test("a push already on record is not kept from another by a run that was refused", async () => {
    await branches.markPushed(4, branch("topic"));
    expect(await branches.holdForRun(4, branch("topic"))).toBe(false);
    expect(await branches.markPushed(4, branch("topic"))).toBe(true);
  });

  test("a branch merged into takes no run, nor does one whose merge has no known end", async () => {
    const one = branch("release/one");
    expect(await branches.startMerge(5, one)).toBe(true);
    expect(await branches.holdForRun(5, one)).toBe(false);
    await branches.endMerge(5, one.name, true);
    expect(await branches.holdForRun(5, one)).toBe(false);
    expect(await branches.holdForRun(6, one)).toBe(true);
  });

  test("a merge that failed leaves the branch as it was, whatever else came to it meanwhile", async () => {
    const held = (name: string) => branches.holdForRun(7, branch(name));
    await branches.startMerge(7, branch("failed"));
    await branches.endMerge(7, "failed", false);
    expect(await held("failed")).toBe(true);

    await branches.startMerge(7, branch("pushed"));
    await branches.markPushed(7, branch("pushed"));
    await branches.endMerge(7, "pushed", false);
    expect(await held("pushed")).toBe(false);

    await branches.startMerge(7, branch("two"));
    await branches.startMerge(7, branch("two"));
    await branches.endMerge(7, "two", false);
    expect(await held("two")).toBe(false);
    await branches.endMerge(7, "two", false);
    expect(await held("two")).toBe(true);
  });

  test("a branch a run may be starting on takes no merge for a minute", async () => {
    const one = branch("release/one");
    await branches.holdForRun(8, one);
    expect(await branches.startMerge(8, one)).toBe(false);
    await runHasStarted();
    expect(await branches.startMerge(8, one)).toBe(true);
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
      "merges_open",
      "pushed_at",
      "run_starts_before",
      "tagged_at",
    ]);
  });
});
