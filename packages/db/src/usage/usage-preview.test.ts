import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  achievementCategories,
  achievementJudgments,
  achievementRules,
  achievementTypes,
  agentReleases,
  sessionAchievements,
  sessionOutcomes,
  sessions,
  turns,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

// A preview session is never judged, so it can neither earn an achievement
// nor open a counted pull request: counting it in the denominator of the
// achievement and pull request figures only lowers them. Its cost is real
// spend and stays in every cost figure.
//
// The fixture is lopsided on purpose (two real sessions, three preview ones,
// one real and two preview with a pull request): a condition turned around
// to select previews would otherwise count as many as the right one does.
describe("preview sessions in the achievement and outcome reads", () => {
  let client: PGlite;
  let db: Database;
  const workspace = randomUUID();
  const agentId = randomUUID();
  const typeId = randomUUID();
  const ruleId = randomUUID();
  const user = randomUUID();
  const period = {
    since: new Date("2026-10-20T00:00:00.000Z"),
    until: new Date("2026-10-22T00:00:00.000Z"),
  };

  async function session(costUsd: number, preview: boolean) {
    const releaseId = `rel-${randomUUID()}`;
    await db.insert(agentReleases).values({
      id: releaseId,
      agentId,
      versionId: randomUUID(),
      cardSha256: "a".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: {},
      effectiveTools: { tools: [], mcp: [] },
    });
    const id = randomUUID();
    await db.insert(sessions).values({
      id,
      ownerId: workspace,
      repoUrl: "https://github.com/acme/app.git",
      branch: "main",
      repositoryId: "app",
      checkpointRevision: 1,
      agentReleaseId: releaseId,
      costUsd,
      preview,
      createdAt: new Date("2026-10-20T09:00:00Z"),
    });
    return id;
  }

  async function mergedPullRequest(sessionId: string, number: number) {
    await db.insert(sessionOutcomes).values({
      id: randomUUID(),
      ownerId: workspace,
      sessionId,
      type: "github_pull_request",
      url: `https://github.com/acme/app/pull/${number}`,
      repositoryId: "app",
      externalId: String(number),
      state: "merged",
      stateChangedAt: new Date("2026-10-20T10:00:00Z"),
    });
  }

  async function achievement(sessionId: string) {
    await db.insert(sessionAchievements).values({
      id: randomUUID(),
      workspaceId: workspace,
      ownerId: workspace,
      sessionId,
      agentId,
      ruleId,
      ruleFamilyId: ruleId,
      typeId,
      evidenceId: randomUUID(),
      judge: "always",
      judgmentId: randomUUID(),
      title: "Merged PR",
      link: "https://github.com/acme/app/pull/1",
      evidenceKind: "github_pull_request",
      reviewState: "auto",
      createdAt: new Date("2026-10-20T10:00:00Z"),
    });
  }

  // Without a cached data directory the first migratedPGlite() runs every
  // migration: about 3 s on a Mac at load 30 and over 25 s at load 60, past
  // bun's 5 s hook default. The rest of the hook is ~0.1 s.
  beforeAll(async () => {
    client = await migratedPGlite();
    // Users, workspaces and judgments stand apart here: no foreign keys.
    await client.exec("SET session_replication_role = replica");
    db = drizzle(client, { schema }) as unknown as Database;
    await fixtureAgent(db, {
      id: agentId,
      workspaceId: workspace,
      managingTeamId: randomUUID(),
      slug: "bot",
      name: "Bot",
    });
    const categoryId = randomUUID();
    await db.insert(achievementCategories).values({
      id: categoryId,
      workspaceId: workspace,
      name: "Dev",
      position: 1,
      createdBy: user,
    });
    await db.insert(achievementTypes).values({
      id: typeId,
      workspaceId: workspace,
      key: "pull_request",
      name: "GitHub PR",
      evidenceKind: "github_pull_request",
      builtin: true,
    });
    await db.insert(achievementRules).values({
      id: ruleId,
      workspaceId: workspace,
      familyId: ruleId,
      version: 1,
      categoryId,
      title: "Merged PR",
      typeId,
      definition: "A merged pull request.",
      judge: "always",
      createdBy: user,
    });
    // Two real sessions (cost 1 and 2), one with a merged pull request and
    // an achievement; three preview sessions (cost 4, 8 and 16), two with
    // the same and the third with a turn still running.
    const real = await session(1, false);
    await session(2, false);
    const previewDone = [await session(4, true), await session(8, true)];
    const previewOpen = await session(16, true);
    const withOutcome = [real, ...previewDone];
    for (const [i, id] of withOutcome.entries()) {
      await mergedPullRequest(id, i + 1);
      await achievement(id);
    }
    // The real session's judge: 3 calls, one of them settled from an
    // estimate, $0.00015 in all.
    for (const [calls, estimatedCalls, costUsd] of [
      [2, 1, 0.0001],
      [1, 0, 0.00005],
    ]) {
      await db.insert(achievementJudgments).values({
        id: randomUUID(),
        workspaceId: workspace,
        ownerId: workspace,
        sessionId: real,
        trigger: "evidence",
        status: "succeeded",
        calls,
        estimatedCalls,
        costUsd,
        nextAttemptAt: new Date("2026-10-20T11:00:00Z"),
        finishedAt: new Date("2026-10-20T11:00:00Z"),
      });
    }
    await db.insert(turns).values({
      sessionId: previewOpen,
      sequence: 1,
      message: "try it",
      status: "running",
      startedAt: new Date("2026-10-20T09:00:00Z"),
    });
  }, 30_000);

  afterAll(async () => {
    await client.close();
  });

  const reader = () => createPostgresUsageReader(db);

  test("the outcome read counts two sessions and one with a pull request, over a cost of 31", async () => {
    const outcomes = await reader().usageOutcomes(
      { kind: "installation" },
      period,
    );
    expect(outcomes.sessionCount).toBe(2);
    expect(outcomes.sessionsWithPr).toBe(1);
    expect(outcomes.sessionsWithMergedPr).toBe(1);
    // The totals above the ratios keep the previews' three pull requests.
    expect(outcomes.mergedPrCount).toBe(3);
    expect(Number(outcomes.costUsd)).toBe(31);
    expect(outcomes.groups.map((g) => g.sessionCount)).toEqual([2]);
  });

  test("the achievement read counts two sessions and one with an achievement, over a cost of 31", async () => {
    const read = await reader().usageAchievements(
      { kind: "installation" },
      {
        period,
        recentLimit: 20,
        ownerId: workspace,
        viewer: { userId: user, apiKeyId: null, agentIds: [] },
      },
    );
    expect(read.sessionCount).toBe(2);
    expect(read.sessionsWithAchievementCount).toBe(1);
    expect(read.achievementCount).toBe(3);
    expect(Number(read.costUsd)).toBe(31);
    expect(read.incompleteTurnCount).toBe(1);
    expect(read.byAgent.map((a) => a.sessionCount)).toEqual([2]);
  });

  test("the achievement read counts the judge's estimated calls among its calls, and their cost once", async () => {
    const read = await reader().usageAchievements(
      { kind: "installation" },
      {
        period,
        recentLimit: 20,
        ownerId: workspace,
        viewer: { userId: user, apiKeyId: null, agentIds: [] },
      },
    );
    expect([
      read.judgmentCount,
      read.judgeCalls,
      read.judgeEstimatedCalls,
      read.judgeCostUsd,
    ]).toEqual([2, 3, 1, "0.000150"]);
  });

  test("the cost of a preview session stays in the totals and keeps an unreported turn visible", async () => {
    const outcomes = await reader().usageOutcomes(
      { kind: "installation" },
      period,
    );
    // 1 + 2 + 4 + 8 + 16: the previews' 28 is in, not set aside.
    expect(Number(outcomes.costUsd)).toBe(31);
    expect(outcomes.incompleteTurnCount).toBe(1);
  });
});
