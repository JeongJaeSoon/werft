import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole } from "@werft-ai/contracts";
import {
  callerFor,
  createAchievementJudge,
  type TeamActor,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresPullRequests } from "../action/pull-requests.ts";
import {
  createPostgresAchievementJudgments,
  createPostgresJudgmentEgress,
  createPostgresUsageReader,
} from "../index.ts";
import * as schema from "../schema.ts";
import { insertDecisionModel } from "../testing/decision-model.ts";
import {
  makeFixtureRelease,
  sessionPinColumns,
  TEST_MODEL,
} from "../testing/spec-pins.ts";
import { queueAchievementJudgment } from "./achievement-judgments.ts";
import {
  createPostgresAchievementRuleStore,
  insertBuiltinAchievementTypes,
} from "./achievement-rules.ts";

/**
 * A judgment runs after the quiet time, by when a turn boundary may have
 * pinned the session to its agent's newer release for a turn still running.
 * What it counts was made on the release of the attempt behind the session's
 * last ended turn, and that is the release its achievements carry.
 */

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  await insertDecisionModel(db);
});

afterEach(async () => {
  await client.close();
});

/** A workspace counting each pull request, and a release of its agent. */
async function workspace() {
  const workspaceId = randomUUID();
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  await insertBuiltinAchievementTypes(db, workspaceId);
  const userId = randomUUID();
  await db.insert(schema.users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "owner",
  });
  await db
    .insert(schema.memberships)
    .values({ workspaceId, userId, role: "owner" });
  const owner: TeamActor = {
    principal: callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role: "owner",
        scopes: [...scopesForRole("owner")],
      },
      { kind: "web" },
      randomUUID(),
    ),
    workspaceId,
    userId,
  };
  const rules = createPostgresAchievementRuleStore(db);
  const category = await rules.createCategory({
    actor: owner,
    receiptId: randomUUID(),
    name: "Delivery",
  });
  if (category.outcome !== "created") throw new Error(category.outcome);
  const [type] = await db
    .select({ id: schema.achievementTypes.id })
    .from(schema.achievementTypes)
    .where(
      and(
        eq(schema.achievementTypes.workspaceId, workspaceId),
        eq(schema.achievementTypes.key, "pull_request"),
      ),
    );
  if (!type) throw new Error("no pull_request type");
  const rule = await rules.createRule({
    actor: owner,
    receiptId: randomUUID(),
    rule: {
      category_id: category.category.id,
      title: "Counted",
      type_id: type.id,
      definition: "Counts as it appears.",
      judge: "always",
      agent_ids: null,
    },
  });
  if (rule.outcome !== "created") throw new Error(rule.outcome);
  return {
    workspaceId,
    viewer: { userId, apiKeyId: null },
    release: await makeFixtureRelease(db, { workspaceId }),
  };
}

/** Another release of the agent `earlier` belongs to. */
async function laterRelease(earlier: string): Promise<string> {
  const [row] = await db
    .select()
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, earlier));
  if (!row) throw new Error("release vanished");
  const id = `sha256:${createHash("sha256").update(randomUUID()).digest("hex")}`;
  await db.insert(schema.agentReleases).values({ ...row, id });
  return id;
}

async function session(workspaceId: string, agentReleaseId: string) {
  const id = randomUUID();
  await db.insert(schema.sessions).values({
    id,
    ownerId: workspaceId,
    workspaceId,
    agentReleaseId,
    ...sessionPinColumns(TEST_MODEL),
    repoUrl: "https://github.com/acme/app.git",
    branch: `agent/${id}`,
    repositoryId: "app",
    authRevision: 1,
    executionGeneration: 1,
    leaseEpoch: 1,
  });
  return id;
}

/** The turn boundary's move: the session now names `release`. */
async function pinned(sessionId: string, release: string) {
  await db
    .update(schema.sessions)
    .set({ agentReleaseId: release, ...sessionPinColumns(TEST_MODEL) })
    .where(eq(schema.sessions.id, sessionId));
}

/**
 * Turn `sequence` of the session on a new attempt that claimed `release`
 * (null: an attempt from before the release was recorded), ended or still
 * running.
 */
async function turn(
  sessionId: string,
  sequence: number,
  release: string | null,
  state: "ended" | "running",
) {
  const attemptId = randomUUID();
  await db.insert(schema.attempts).values({
    id: attemptId,
    sessionId,
    executionId: `exec-${attemptId}`,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    state: "allocated",
    leaseExpiresAt: sql`now() + interval '1 minute'`,
    agentReleaseId: release,
  });
  await db.insert(schema.turns).values({
    sessionId,
    sequence,
    message: `ask ${sequence}`,
    attemptId,
    ...(state === "ended"
      ? { status: "completed", endedAt: sql`now()` }
      : { status: "running" }),
  });
}

let nextNumber = 10;
/** A pull request the session opened. */
async function pullRequest(workspaceId: string, sessionId: string) {
  nextNumber += 1;
  await createPostgresPullRequests(db).savePullRequest({
    ownerId: workspaceId,
    sessionId,
    actor: {
      principal: { kind: "api_key", id: "key-achievements" },
      actor_user_id: null,
      agent_id: null,
    },
    repositoryId: "app",
    number: nextNumber,
    url: `https://github.com/acme/app/pull/${nextNumber}`,
    title: "Retry failed payments",
    head: `agent/${sessionId}`,
    base: "main",
    created: true,
  });
}

/** Runs the session's queued judgment now, past its quiet time. */
async function judged(sessionId: string) {
  await db
    .update(schema.achievementJudgments)
    .set({ nextAttemptAt: sql`now() - interval '1 second'` })
    .where(eq(schema.achievementJudgments.sessionId, sessionId));
  await createAchievementJudge({
    store: createPostgresAchievementJudgments(db),
    outputs: {
      readOutputs: async () => ({ status: "none" }),
      openOutput: async () => ({ status: "missing" }),
    },
    logger: { info() {}, warn() {} },
    models: { ids: async () => ["luna-main"] },
  }).runOnce();
  return db
    .select({
      status: schema.achievementJudgments.status,
    })
    .from(schema.achievementJudgments)
    .where(eq(schema.achievementJudgments.sessionId, sessionId));
}

async function releasesCounted(sessionId: string) {
  const rows = await db
    .select({ agentReleaseId: schema.sessionAchievements.agentReleaseId })
    .from(schema.sessionAchievements)
    .where(eq(schema.sessionAchievements.sessionId, sessionId));
  return rows.map((row) => row.agentReleaseId);
}

describe("the release an achievement is counted for", () => {
  test("a judgment run after the session moved to a newer release counts for the release its ended turn ran on", async () => {
    const { workspaceId, release: first } = await workspace();
    const second = await laterRelease(first);
    const sessionId = await session(workspaceId, first);
    await turn(sessionId, 1, first, "ended");
    await pullRequest(workspaceId, sessionId);
    // The next message's turn boundary moved the session on; that turn runs.
    await pinned(sessionId, second);
    await turn(sessionId, 2, second, "running");

    expect(await judged(sessionId)).toEqual([{ status: "succeeded" }]);
    expect(await releasesCounted(sessionId)).toEqual([first]);
  });

  test("it is the last ended turn's release, not an earlier one's", async () => {
    const { workspaceId, release: first } = await workspace();
    const second = await laterRelease(first);
    const third = await laterRelease(first);
    const sessionId = await session(workspaceId, first);
    await turn(sessionId, 1, first, "ended");
    await pinned(sessionId, second);
    await turn(sessionId, 2, second, "ended");
    await pullRequest(workspaceId, sessionId);
    await pinned(sessionId, third);
    await turn(sessionId, 3, third, "running");

    expect(await judged(sessionId)).toEqual([{ status: "succeeded" }]);
    expect(await releasesCounted(sessionId)).toEqual([second]);
  });

  test("another session's later, higher-sequence ended turn does not change the release", async () => {
    const { workspaceId, release: first } = await workspace();
    const other = await workspace();
    const sessionId = await session(workspaceId, first);
    await turn(sessionId, 1, first, "ended");
    await pullRequest(workspaceId, sessionId);
    // Another agent's session ended a turn afterwards, with a higher sequence.
    const otherSessionId = await session(other.workspaceId, other.release);
    await turn(otherSessionId, 7, other.release, "ended");

    expect(await judged(sessionId)).toEqual([{ status: "succeeded" }]);
    expect(await releasesCounted(sessionId)).toEqual([first]);
  });

  test("an ended turn on an attempt from before the release was recorded counts for the session's release", async () => {
    const { workspaceId, release } = await workspace();
    const sessionId = await session(workspaceId, release);
    await turn(sessionId, 1, null, "ended");
    await pullRequest(workspaceId, sessionId);

    expect(await judged(sessionId)).toEqual([{ status: "succeeded" }]);
    expect(await releasesCounted(sessionId)).toEqual([release]);
  });
});

const MESSAGE = { teamId: "T1", channelId: "C1", ts: "1700000001.000001" };

describe("a session that is not judged", () => {
  /** A session with a pull request to count, whose turn came from MESSAGE. */
  async function countable(part: "direct" | "inherited" = "direct") {
    const { workspaceId, release } = await workspace();
    const sessionId = await session(workspaceId, release);
    await turn(sessionId, 1, release, "ended");
    const source = {
      team_id: MESSAGE.teamId,
      channel_id: MESSAGE.channelId,
      ts: MESSAGE.ts,
    };
    await db
      .update(schema.turns)
      .set({ sources: { direct: [], inherited: [], [part]: [source] } })
      .where(eq(schema.turns.sessionId, sessionId));
    await pullRequest(workspaceId, sessionId);
    return { workspaceId, sessionId };
  }
  type Countable = Awaited<ReturnType<typeof countable>>;
  const deleteMessage = async ({ workspaceId }: Countable) => {
    await db
      .insert(schema.deletedSources)
      .values({ workspaceId, ...MESSAGE, deletedAt: new Date() });
  };
  const hide = async ({ sessionId }: Countable) => {
    await db
      .insert(schema.hiddenSessions)
      .values({ sessionId, hiddenId: randomUUID(), relation: "own" });
  };
  const close = ({ sessionId }: Countable) =>
    db
      .update(schema.sessions)
      .set({ admissionState: "closed", status: "stopped" })
      .where(eq(schema.sessions.id, sessionId));

  test("counts nothing and is no failure once a message it came from is deleted, directly or not, ended or not", async () => {
    for (const part of ["direct", "inherited"] as const) {
      const it = await countable(part);
      if (part === "inherited") await close(it);
      await deleteMessage(it);
      expect(await judged(it.sessionId)).toEqual([{ status: "skipped" }]);
      expect(await releasesCounted(it.sessionId)).toEqual([]);
    }
  });

  test("counts nothing while an owner hides it", async () => {
    const it = await countable();
    await hide(it);
    expect(await judged(it.sessionId)).toEqual([{ status: "skipped" }]);
    expect(await releasesCounted(it.sessionId)).toEqual([]);
  });

  test("a judgment under way sends nothing more and writes nothing, and what was counted before stands", async () => {
    for (const stop of [deleteMessage, hide]) {
      const it = await countable();
      expect(await judged(it.sessionId)).toEqual([{ status: "succeeded" }]);
      const [counted] = await db
        .select()
        .from(schema.sessionAchievements)
        .where(eq(schema.sessionAchievements.sessionId, it.sessionId));
      if (!counted) throw new Error("nothing counted");
      const store = createPostgresAchievementJudgments(db);
      const egress = createPostgresJudgmentEgress(db);
      await db.transaction((tx) =>
        queueAchievementJudgment(tx, it.sessionId, { trigger: "manual" }),
      );
      await db
        .update(schema.achievementJudgments)
        .set({ nextAttemptAt: sql`now() - interval '1 second'` })
        .where(eq(schema.achievementJudgments.status, "queued"));
      const [claimed] = await store.claim({ max: 1, leaseMs: 60_000 });
      if (!claimed) throw new Error("nothing claimed");
      const context = await store.context(claimed);
      if (!context) throw new Error("not judged");
      const tokenHash = randomBytes(32);
      expect(await egress.issueToken(claimed, tokenHash)).toBe(true);
      expect((await egress.authorizeToken({ tokenHash })).outcome).toBe("ok");

      await stop(it);
      expect(await egress.authorizeToken({ tokenHash })).toEqual({
        outcome: "invalid_token",
      });
      const { ruleFamilyId, evidenceId } = counted;
      expect(
        await store.finish(claimed, {
          status: "succeeded",
          errorCode: null,
          rules: [counted.ruleId],
          evidenceIds: [],
          since: context.since.at,
          achievements: [
            {
              ...counted,
              evidenceKind: "github_pull_request",
              evidenceId: randomUUID(),
              payload: null,
              judge: "luna",
              reviewState: "needs_review",
            },
          ],
          luna: {
            connectionId: "luna-main",
            inputDigest: "digest",
            declined: [{ ruleFamilyId, evidenceId }],
          },
        }),
      ).toBe(true);
      expect(
        await db
          .select({
            id: schema.sessionAchievements.id,
            supersededAt: schema.sessionAchievements.supersededAt,
          })
          .from(schema.sessionAchievements)
          .where(eq(schema.sessionAchievements.sessionId, it.sessionId)),
      ).toEqual([{ id: counted.id, supersededAt: null }]);
      expect(
        await db
          .select({
            status: schema.achievementJudgments.status,
            errorCode: schema.achievementJudgments.errorCode,
          })
          .from(schema.achievementJudgments)
          .where(eq(schema.achievementJudgments.id, claimed.id)),
      ).toEqual([{ status: "skipped", errorCode: null }]);
    }
  });
});

describe("the session's judging cost", () => {
  test("counts the judgments that called the judge, as the usage of its workspace does, with their cost and those of their calls settled from an estimate", async () => {
    const { workspaceId, viewer, release } = await workspace();
    const sessionId = await session(workspaceId, release);
    await turn(sessionId, 1, release, "ended");
    await pullRequest(workspaceId, sessionId);
    expect(await judged(sessionId)).toEqual([{ status: "succeeded" }]);
    const counts = async () => {
      const [listed, used] = await Promise.all([
        createPostgresAchievementJudgments(db).list(
          workspaceId,
          sessionId,
          viewer,
        ),
        createPostgresUsageReader(db).usageAchievements(
          { kind: "installation" },
          {
            period: {
              since: new Date(Date.now() - 86_400_000),
              until: new Date(Date.now() + 86_400_000),
            },
            recentLimit: 1,
            ownerId: workspaceId,
            viewer: { ...viewer, agentIds: [] },
          },
        ),
      ]);
      return [
        [
          listed?.judgment_count,
          listed?.judge_cost_usd,
          listed?.judge_estimated_call_count,
        ],
        [
          used.judgmentCount,
          Number(used.judgeCostUsd),
          used.judgeEstimatedCalls,
        ],
      ];
    };
    // A rule that counts at once calls no judge.
    expect(await counts()).toEqual([
      [0, 0, 0],
      [0, 0, 0],
    ]);
    await db
      .update(schema.achievementJudgments)
      .set({ calls: 2, estimatedCalls: 1, costUsd: 0.000_25 })
      .where(eq(schema.achievementJudgments.sessionId, sessionId));
    expect(await counts()).toEqual([
      [1, 0.000_25, 1],
      [1, 0.000_25, 1],
    ]);
  });
});
