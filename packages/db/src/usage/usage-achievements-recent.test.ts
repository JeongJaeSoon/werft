import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { UsageAchievementsRecord } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  achievementCategories,
  achievementRules,
  achievementTypes,
  agentReleases,
  sessionAchievements,
  sessionOutcomes,
  sessionShares,
  sessions,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import {
  clearSessionCleanup,
  seedSessionCleanup,
} from "../testing/session-cleanups.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

// The recent achievements list a session the viewer may not read as a row of
// its own, with nothing that can name the session.
describe("recent achievements of a session the viewer may not read", () => {
  let client: PGlite;
  let db: Database;
  const workspace = randomUUID();
  const viewer = randomUUID();
  const other = randomUUID();
  const agentId = randomUUID();
  const typeId = randomUUID();
  const ruleId = randomUUID();
  const period = {
    since: new Date("2026-10-20T00:00:00.000Z"),
    until: new Date("2026-10-22T00:00:00.000Z"),
  };
  let shown: string;
  let hidden: string;
  const ids = {
    review: randomUUID(),
    file: randomUUID(),
    issue: randomUUID(),
    hiddenPr: randomUUID(),
    merged: randomUUID(),
    confirmed: randomUUID(),
    waiting: randomUUID(),
  };

  async function session(
    by: string,
    workspaceId: string | null,
    costUsd: number,
  ) {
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
      workspaceId,
      createdByUserId: by,
      title: `session of ${by}`,
      repoUrl: "https://github.com/acme/app.git",
      branch: "main",
      repositoryId: "app",
      checkpointRevision: 1,
      agentReleaseId: releaseId,
      costUsd,
      createdAt: new Date("2026-10-20T09:00:00Z"),
    });
    return id;
  }

  async function achievement(
    id: string,
    sessionId: string,
    minute: number,
    row: {
      title: string;
      link: string;
      evidenceKind: string;
      reviewState: string;
    },
    evidenceId?: string,
  ) {
    await db.insert(sessionAchievements).values({
      id,
      workspaceId: workspace,
      ownerId: workspace,
      sessionId,
      agentId,
      ruleId,
      ruleFamilyId: ruleId,
      typeId,
      evidenceId:
        evidenceId ??
        (row.evidenceKind === "out_file" ? "out/plan.md" : randomUUID()),
      judge: "always",
      judgmentId: randomUUID(),
      createdAt: new Date(
        `2026-10-20T10:${String(minute).padStart(2, "0")}:00Z`,
      ),
      ...row,
    });
  }

  // A pull request outcome; files are null until the merge recorded them.
  async function outcome(
    sessionId: string,
    number: number,
    state: "open" | "merged",
    files: readonly [number, number, number] | null,
  ) {
    const id = randomUUID();
    await db.insert(sessionOutcomes).values({
      id,
      ownerId: workspace,
      sessionId,
      type: "github_pull_request",
      url: `https://github.com/acme/app/pull/${number}`,
      state,
      stateChangedAt: new Date("2026-10-20T10:00:00Z"),
      filesAdded: files?.[0] ?? null,
      filesModified: files?.[1] ?? null,
      filesRemoved: files?.[2] ?? null,
    });
    return id;
  }

  const read = (recentLimit = 20) =>
    createPostgresUsageReader(db).usageAchievements(
      { kind: "installation" },
      {
        period,
        recentLimit,
        ownerId: workspace,
        viewer: { userId: viewer, apiKeyId: null },
      },
    );
  const row = (
    recent: UsageAchievementsRecord["recent"],
    id: string,
  ): UsageAchievementsRecord["recent"][number] => {
    const found = recent.find((entry) => entry.id === id);
    if (found === undefined) throw new Error(`no recent row ${id}`);
    return found;
  };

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
      createdBy: other,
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
      createdBy: other,
    });
    // A legacy session, no workspace: every viewer reads it.
    shown = await session(viewer, null, 1.25);
    // Another person's private session.
    hidden = await session(other, workspace, 2.5);
    await db.insert(sessionShares).values({
      sessionId: hidden,
      ownerId: workspace,
      workspaceId: workspace,
      scope: "private",
    });
    await achievement(ids.review, hidden, 50, {
      title: "Secret plan for acme",
      link: "https://github.com/acme/app/pull/7#pullrequestreview-99",
      evidenceKind: "github_review",
      reviewState: "auto",
    });
    await achievement(ids.file, hidden, 40, {
      title: "secret-plan.md",
      link: `/sessions/${hidden}/outputs/secret-plan.md`,
      evidenceKind: "out_file",
      reviewState: "confirmed",
    });
    await achievement(ids.issue, hidden, 30, {
      title: "Secret issue",
      link: "https://github.com/acme/app/issues/3",
      evidenceKind: "github_pull_request",
      reviewState: "auto",
    });
    await achievement(
      ids.hiddenPr,
      hidden,
      25,
      {
        title: "Secret pull request",
        link: "https://github.com/acme/app/pull/8",
        evidenceKind: "github_pull_request",
        reviewState: "auto",
      },
      await outcome(hidden, 8, "merged", [1, 0, 3]),
    );
    await achievement(
      ids.merged,
      shown,
      20,
      {
        title: "acme/app#1",
        link: "https://github.com/acme/app/pull/1",
        evidenceKind: "github_pull_request",
        reviewState: "auto",
      },
      await outcome(shown, 1, "merged", [4, 2, 1]),
    );
    await achievement(
      ids.confirmed,
      shown,
      10,
      {
        title: "acme/app#2",
        link: "https://github.com/acme/app/pull/2",
        evidenceKind: "github_pull_request",
        reviewState: "confirmed",
      },
      await outcome(shown, 2, "merged", [0, 0, 0]),
    );
    await achievement(
      ids.waiting,
      shown,
      5,
      {
        title: "acme/app#3",
        link: "https://github.com/acme/app/pull/3",
        evidenceKind: "github_pull_request",
        reviewState: "needs_review",
      },
      await outcome(shown, 3, "open", null),
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  test("a hidden row has no session id, session title or title, and nothing names the session", async () => {
    const { recent } = await read();
    const rows = recent.filter((entry) => entry.hidden);
    expect(rows.map((entry) => entry.id)).toEqual([
      ids.review,
      ids.file,
      ids.issue,
      ids.hiddenPr,
    ]);
    for (const entry of rows) {
      expect(Object.keys(entry)).not.toContain("sessionId");
      expect(Object.keys(entry)).not.toContain("sessionTitle");
      expect(Object.keys(entry)).not.toContain("title");
    }
    const text = JSON.stringify(rows);
    expect(text).not.toContain(hidden);
    expect(text).not.toContain("Secret");
    expect(text).not.toContain("secret");
  });

  test("a hidden row's review link is shown as its pull request's address", async () => {
    expect(row((await read()).recent, ids.review).link).toBe(
      "https://github.com/acme/app/pull/7",
    );
  });

  test("a hidden row's link to a session's file is left out", async () => {
    expect(row((await read()).recent, ids.file).link).toBeNull();
  });

  test("a hidden row's link to an issue is left out", async () => {
    expect(row((await read()).recent, ids.issue).link).toBeNull();
  });

  test("a row the viewer may read keeps its session, titles and link as stored", async () => {
    expect(row((await read()).recent, ids.merged)).toMatchObject({
      hidden: false,
      sessionId: shown,
      sessionTitle: `session of ${viewer}`,
      title: "acme/app#1",
      link: "https://github.com/acme/app/pull/1",
    });
  });

  test("every row carries its type, agent, session cost and the session's achievements in force", async () => {
    const { recent } = await read();
    const meta = (id: string) => {
      const entry = row(recent, id);
      return [
        entry.typeKey,
        entry.typeName,
        entry.agentId,
        entry.agentName,
        entry.sessionCostUsd,
        entry.sessionAchievementCount,
      ];
    };
    expect(meta(ids.review)).toEqual([
      "pull_request",
      "GitHub PR",
      agentId,
      "Bot",
      "2.500000",
      4,
    ]);
    // Its needs_review row is not in force.
    expect(meta(ids.merged)).toEqual([
      "pull_request",
      "GitHub PR",
      agentId,
      "Bot",
      "1.250000",
      2,
    ]);
  });

  test("a pull request row carries its merge's file changes, and a hidden one keeps them", async () => {
    const { recent } = await read();
    expect(row(recent, ids.merged).fileChanges).toEqual({
      added: 4,
      modified: 2,
      removed: 1,
    });
    expect(row(recent, ids.hiddenPr)).toMatchObject({
      hidden: true,
      link: "https://github.com/acme/app/pull/8",
      fileChanges: { added: 1, modified: 0, removed: 3 },
    });
    expect(JSON.stringify(row(recent, ids.hiddenPr))).not.toContain("Secret");
  });

  test("a merge of no files is three zeros, apart from a pull request with none recorded", async () => {
    const { recent } = await read();
    expect(row(recent, ids.confirmed).fileChanges).toEqual({
      added: 0,
      modified: 0,
      removed: 0,
    });
    expect(row(recent, ids.waiting).fileChanges).toBeNull();
  });

  test("a row that is not a recorded pull request outcome has no file changes", async () => {
    const { recent } = await read();
    expect(
      [ids.review, ids.file, ids.issue].map(
        (id) => row(recent, id).fileChanges,
      ),
    ).toEqual([null, null, null]);
  });

  test("a row of a session the cleanup of unused sessions hid is hidden, its figures as they were, until it is restored", async () => {
    const before = await read();
    try {
      await seedSessionCleanup(db, {
        sessionId: shown,
        workspaceId: workspace,
        state: "deleted",
      });
      const during = await read();
      const entry = row(during.recent, ids.merged);
      expect(entry).toMatchObject({
        hidden: true,
        link: "https://github.com/acme/app/pull/1",
        sessionCostUsd: "1.250000",
        sessionAchievementCount: 2,
        fileChanges: { added: 4, modified: 2, removed: 1 },
      });
      expect(Object.keys(entry)).not.toContain("sessionId");
      expect(Object.keys(entry)).not.toContain("sessionTitle");
      expect(Object.keys(entry)).not.toContain("title");
      expect(JSON.stringify(entry)).not.toContain(shown);
      expect([
        during.sessionCount,
        during.costUsd,
        during.achievementCount,
        during.needsReviewCount,
      ]).toEqual([
        before.sessionCount,
        before.costUsd,
        before.achievementCount,
        before.needsReviewCount,
      ]);
      await seedSessionCleanup(db, {
        sessionId: shown,
        workspaceId: workspace,
        state: "restored",
      });
      expect(row((await read()).recent, ids.merged)).toMatchObject({
        hidden: false,
        sessionId: shown,
      });
    } finally {
      await clearSessionCleanup(db, shown);
    }
  });

  test("hidden rows take their place within the limit", async () => {
    const { recent } = await read(2);
    expect(recent.map((entry) => [entry.id, entry.hidden])).toEqual([
      [ids.review, true],
      [ids.file, true],
    ]);
  });
});
