import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  GITHUB_CEILING_DEFAULT,
  type SecurityLevel,
} from "@werft-ai/contracts";
import type {
  ExecutionRef,
  InstalledIsolation,
  LaunchPlanRecord,
} from "@werft-ai/platform";
import { writeLaunchPlans } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresGitHubGateStore } from "../github/index.ts";
import {
  claimConfigRead,
  createPostgresSchedulerStore,
  createPostgresWerftConfigMemory,
  pendingConfigReads,
  SCHEDULER_WAKE_CHANNEL,
} from "../index.ts";
import * as schema from "../schema.ts";
import {
  agents,
  events,
  executions,
  launchPlans,
  sessions,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { TEST_QUEUE } from "../testing/launches.ts";
import {
  makeFixtureRelease,
  releaseAgent,
  sessionPinColumns,
} from "../testing/spec-pins.ts";
import {
  hasOpenLaunchPlan,
  heldByPlan,
  takeOpenLaunchPlan,
} from "./launch-plans.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let store: ReturnType<typeof createPostgresSchedulerStore>;
const NOW = new Date("2026-12-20T00:00:00Z");
const SPEC = {
  image: "sha256:worker",
  queue: TEST_QUEUE,
  resources: { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 },
};
const BOTH: InstalledIsolation = { standard: true, highest: true };
const STANDARD_ONLY: InstalledIsolation = { standard: true, highest: false };

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  store = createPostgresSchedulerStore(db, {
    sessionBudget: { costUsd: 1_000, tokens: null },
    connectForLock: async () => ({
      query: async (text: string) => ({
        rows: (await client.query<Record<string, unknown>>(text)).rows,
      }),
      release: () => undefined,
      on: () => undefined,
      off: () => undefined,
    }),
  });
});

afterEach(async () => {
  await client.close();
});

/** A session waiting for a worker; `level` gives it an agent of that level. */
async function waiting(
  level?: SecurityLevel,
  signaledAt?: Date,
): Promise<{ sessionId: string; agentId: string | null }> {
  const sessionId = crypto.randomUUID();
  let agentReleaseId: string | undefined;
  let agentId: string | null = null;
  if (level !== undefined) {
    agentReleaseId = await makeFixtureRelease(db);
    agentId = (await releaseAgent(db, agentReleaseId)).agentId;
    await setLevel(agentId, level);
  }
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: "owner-a",
    repoUrl: "https://example.invalid/repo.git",
    branch: `session/${sessionId}`,
    ...(agentReleaseId === undefined
      ? {}
      : { agentReleaseId, ...sessionPinColumns() }),
  });
  await db
    .insert(unassignedSessions)
    .values({ sessionId, ...(signaledAt === undefined ? {} : { signaledAt }) });
  return { sessionId, agentId };
}

const setLevel = (agentId: string, level: SecurityLevel) =>
  db.update(agents).set({ securityLevel: level }).where(eq(agents.id, agentId));

const plan = (
  who: { sessionId: string; agentId: string | null },
  over: Partial<LaunchPlanRecord> = {},
): LaunchPlanRecord => ({
  sessionId: who.sessionId,
  workspaceId: null,
  agentId: who.agentId,
  agentLevel: null,
  installed: BOTH,
  outcome: "launch",
  level: "standard",
  runtime: "standard",
  deviation: null,
  decidedBy: "agent_setting",
  ...over,
});

const hold = (
  who: { sessionId: string; agentId: string | null },
  over: Partial<LaunchPlanRecord> = {},
) =>
  plan(who, {
    agentLevel: "highest",
    installed: STANDARD_ONLY,
    outcome: "hold",
    level: "highest",
    runtime: null,
    deviation: "highest_unavailable",
    decidedBy: "installation",
    ...over,
  });

/** A highest agent's plan on an installation with the standard runtime only. */
const lowered = (who: { sessionId: string; agentId: string | null }) =>
  plan(who, {
    agentLevel: "highest",
    installed: STANDARD_ONLY,
    level: "highest",
    runtime: "standard",
    deviation: "highest_unavailable",
    decidedBy: "installation",
  });

/** The launch is given up and its session waits again, as its next input leaves it. */
async function waitAgain(sessionId: string, intent: ExecutionRef) {
  expect(
    await store.recordLaunchFailure(intent, {
      error: "highest_unavailable",
      expectedCount: 0,
      expectedAttempts: 0,
      quarantine: true,
      retryDelayMs: 0,
    }),
  ).toBe("quarantined");
  await store.confirmExecutionGone(intent.executionId, NOW, null);
  await db.insert(unassignedSessions).values({ sessionId });
}

const plansOf = (sessionId: string) =>
  db
    .select()
    .from(launchPlans)
    .where(eq(launchPlans.sessionId, sessionId))
    .orderBy(asc(launchPlans.createdAt), asc(launchPlans.id));

/** The sessions a plan condition holds for. */
const ids = async (
  condition: ReturnType<typeof hasOpenLaunchPlan>,
): Promise<string[]> =>
  (await db.select({ id: sessions.id }).from(sessions).where(condition))
    .map((row) => row.id)
    .sort();

const toPlan = async (installed = BOTH, limit = 100) =>
  (await store.sessionsToPlan({ installed, limit })).map((c) => c.sessionId);

const reserve = (
  sessionId: string,
  input: { launchPlan?: { installed: InstalledIsolation } } = {},
) =>
  store.reserveLaunch({
    ...SPEC,
    backend: "local_docker",
    now: NOW,
    sessionId,
    slotLimit: 10,
    ...(input.launchPlan === undefined
      ? { runtime: "standard" as const }
      : { launchPlan: input.launchPlan }),
  });

describe("repository launch inputs", () => {
  async function attached() {
    const { sessionId, agentId } = await waiting("standard");
    if (!agentId) throw new Error("missing agent");
    const [agent] = await db
      .update(agents)
      .set({ githubEnabled: true })
      .where(eq(agents.id, agentId))
      .returning();
    if (!agent) throw new Error("missing agent");
    const url = "https://github.com/acme/web.git";
    await db.insert(schema.githubWorkspaceSettings).values({
      workspaceId: agent.workspaceId,
      ceiling: GITHUB_CEILING_DEFAULT,
      repositoryCeiling: {
        repository_ids: ["web"],
        github_app_repositories: "listed",
      },
    });
    await db.insert(schema.catalogRepositories).values({
      id: "web",
      owner: "acme",
      name: "web",
      url,
      branch: "trunk",
      source: "seed",
    });
    await db
      .update(sessions)
      .set({
        repositoryId: "web",
        repoUrl: url,
        workspaceId: agent.workspaceId,
      })
      .where(eq(sessions.id, sessionId));
    const context = await createPostgresGitHubGateStore(db).context(sessionId);
    expect(context).toMatchObject({
      agent: { githubEnabled: true },
      repositoryCeiling: { repository_ids: ["web"] },
      repositoryId: "web",
    });
    expect(context?.policy.settings).not.toBe("invalid");
    return {
      sessionId,
      agentId,
      key: {
        repositoryId: "web",
        workspaceId: agent.workspaceId,
        branch: "trunk",
      },
    };
  }

  test("one API read satisfies the signal, and blocking after planning invalidates the reservation", async () => {
    const { sessionId, key, agentId } = await attached();
    expect(await toPlan()).toEqual([]);
    const pending = await pendingConfigReads(db, 10);
    expect(pending.map((row) => row.key)).toEqual([key]);
    const signal = pending[0];
    if (!signal) throw new Error("missing signal");
    const at = new Date();
    const config = {
      version: 1,
      docker: true,
      tools: { node: "22" },
      env: { TEST: "hidden" },
      setup: [],
      start: [],
    } as const;
    const woken: string[] = [];
    await client.listen(SCHEDULER_WAKE_CHANNEL, (payload) => {
      woken.push(payload);
    });
    // Nothing was checked, so there is nothing new to plan by.
    expect(
      await claimConfigRead(db, key, signal.signaledAt, async () => false),
    ).toBe(false);
    let count = 0;
    for (let i = 0; i < 2; i++)
      await claimConfigRead(db, key, signal.signaledAt, async (tx) => {
        count++;
        await createPostgresWerftConfigMemory(tx).record(key, {
          startedAt: at,
          outcome: "ok",
          headCommit: "c1",
          reason: null,
          line: null,
          good: { kind: "set", commit: "c1", config, at },
        });
        return true;
      });
    expect(count).toBe(1);
    expect(woken).toEqual(["queued"]);
    expect(await pendingConfigReads(db, 10)).toEqual([]);
    const installed = { ...BOTH, docker: true };
    const write = () =>
      writeLaunchPlans({
        store,
        installed,
        logger: { warn: () => {}, error: () => {}, info: () => {} },
      });
    expect((await write()).written).toEqual([sessionId]);
    const rows = await plansOf(sessionId);
    expect(rows[0]).toMatchObject({
      docker: true,
      runtime: "highest",
      decidedBy: "repository_file",
      dockerPolicy: "repository",
      tools: { node: "22" },
      toolDeviation: "tool_image_unavailable",
      repositoryConfigs: [
        {
          repositoryId: "web",
          branch: "trunk",
          commit: "c1",
          docker: true,
          outcome: "ok",
          goodAt: at.toISOString(),
        },
      ],
    });
    expect(JSON.stringify(rows)).not.toContain("hidden");
    expect(
      await takeOpenLaunchPlan(db, {
        sessionId,
        installed: { ...installed, docker: false },
      }),
    ).toBeNull();
    await db
      .update(agents)
      .set({ dockerPolicy: "blocked" })
      .where(eq(agents.id, agentId));
    expect(await takeOpenLaunchPlan(db, { sessionId, installed })).toBeNull();
    expect((await write()).written).toEqual([sessionId]);
    expect((await plansOf(sessionId))[1]).toMatchObject({
      docker: false,
      dockerRequested: true,
      runtime: "standard",
      dockerDeviation: "docker_blocked",
    });
    await createPostgresWerftConfigMemory(db).record(key, {
      startedAt: new Date(at.getTime() + 1),
      outcome: "absent",
      reason: null,
      line: null,
      headCommit: "c2",
      good: { kind: "clear" },
    });
    expect(await takeOpenLaunchPlan(db, { sessionId, installed })).toBeNull();
    expect((await write()).written).toEqual([sessionId]);
    expect((await plansOf(sessionId))[2]).toMatchObject({
      docker: false,
      dockerRequested: false,
      tools: {},
    });
  });

  test("after five seconds the last known good is used even if no API runs", async () => {
    const { sessionId, key } = await attached();
    const at = new Date(1);
    await createPostgresWerftConfigMemory(db).record(key, {
      startedAt: at,
      outcome: "ok",
      headCommit: "c1",
      reason: null,
      line: null,
      good: {
        kind: "set",
        commit: "c1",
        config: {
          version: 1,
          docker: true,
          tools: {},
          env: {},
          setup: [],
          start: [],
        },
        at,
      },
    });
    expect(await toPlan()).toEqual([]);
    await db
      .update(unassignedSessions)
      .set({ signaledAt: new Date(Date.now() - 5001) });
    expect(await toPlan()).toEqual([sessionId]);
    await writeLaunchPlans({
      store,
      installed: BOTH,
      logger: { warn: () => {}, error: () => {}, info: () => {} },
    });
    expect((await plansOf(sessionId))[0]).toMatchObject({
      docker: false,
      dockerRequested: true,
      dockerDeviation: "docker_unavailable",
    });
    const first = await reserve(sessionId, { launchPlan: { installed: BOTH } });
    if (!first) throw new Error("missing launch");
    await waitAgain(sessionId, first);
    await db
      .update(unassignedSessions)
      .set({ signaledAt: new Date(Date.now() - 5001) });
    await writeLaunchPlans({
      store,
      installed: BOTH,
      logger: { warn: () => {}, error: () => {}, info: () => {} },
    });
    expect(
      await reserve(sessionId, { launchPlan: { installed: BOTH } }),
    ).not.toBeNull();
    const lines = await db
      .select({ payload: events.payload })
      .from(events)
      .where(eq(events.sessionId, sessionId));
    expect(
      lines.flatMap(({ payload }) => {
        const line = payload as {
          subtype: string;
          reason: string;
          repositories: string[];
        };
        return line.subtype === "repository_environment"
          ? [[line.reason, line.repositories]]
          : [];
      }),
    ).toEqual([
      ["config_previous", ["web"]],
      ["docker_unavailable", ["web"]],
    ]);
  });

  test("the table refuses a standard launch with Docker", async () => {
    const { sessionId } = await waiting();
    await expect(
      db
        .insert(launchPlans)
        .values({
          sessionId,
          level: "standard",
          runtime: "standard",
          outcome: "launch",
          decidedBy: "repository_file",
          installedStandard: true,
          installedHighest: true,
          installedDocker: true,
          docker: true,
          dockerRequested: true,
          dockerPolicy: "repository",
        })
        .execute(),
    ).rejects.toThrow();
  });
});

describe("the sessions a launch plan is made for", () => {
  test("a session with no open plan is listed with its agent, and not once a plan for it is written", async () => {
    const who = await waiting("reduced");
    expect(await store.sessionsToPlan({ installed: BOTH, limit: 10 })).toEqual([
      {
        sessionId: who.sessionId,
        workspaceId: null,
        agentId: who.agentId,
        agentLevel: "reduced",
      },
    ]);
    expect(
      await store.recordLaunchPlan(
        plan(who, {
          agentLevel: "reduced",
          level: "reduced",
          runtime: "default",
        }),
      ),
    ).toBe("written");
    expect(await toPlan()).toEqual([]);
  });

  test("a session with no agent is listed with no level, and its plan is made at the default level", async () => {
    const who = await waiting();
    expect(await store.sessionsToPlan({ installed: BOTH, limit: 10 })).toEqual([
      {
        sessionId: who.sessionId,
        workspaceId: null,
        agentId: null,
        agentLevel: null,
      },
    ]);
    await store.recordLaunchPlan(plan(who));
    expect(await toPlan()).toEqual([]);
    // A plan made at another level than the default is not one for it.
    const other = await waiting();
    await store.recordLaunchPlan(
      plan(other, { level: "reduced", runtime: "default" }),
    );
    expect(await toPlan()).toEqual([other.sessionId]);
  });

  test("the longest in line come first, and no more than the limit", async () => {
    const newest = await waiting("standard", new Date("2026-12-20T00:03:00Z"));
    const oldest = await waiting("standard", new Date("2026-12-20T00:01:00Z"));
    const middle = await waiting("standard", new Date("2026-12-20T00:02:00Z"));
    expect(await toPlan(BOTH, 2)).toEqual([oldest.sessionId, middle.sessionId]);
    expect(await toPlan(BOTH, 10)).toEqual([
      oldest.sessionId,
      middle.sessionId,
      newest.sessionId,
    ]);
  });

  test("a session that is not waiting for a worker is not listed", async () => {
    const closed = await waiting("standard");
    await db
      .update(sessions)
      .set({ admissionState: "closed" })
      .where(eq(sessions.id, closed.sessionId));
    const launched = await waiting("standard");
    await reserve(launched.sessionId);
    expect(await toPlan()).toEqual([]);
  });

  test("a hold written before the rule changed is planned again where the installation has a standard runtime, and then leaves the list", async () => {
    const who = await waiting("highest");
    await store.recordLaunchPlan(hold(who));
    // Nothing else changed: same level, same installation.
    expect(await toPlan(STANDARD_ONLY)).toEqual([who.sessionId]);
    expect(
      await store.recordLaunchPlan(
        plan(who, {
          agentLevel: "highest",
          installed: STANDARD_ONLY,
          level: "highest",
          runtime: "standard",
          deviation: "highest_unavailable",
          decidedBy: "installation",
        }),
      ),
    ).toBe("written");
    expect(await toPlan(STANDARD_ONLY)).toEqual([]);
    const [first, second] = await plansOf(who.sessionId);
    expect(first).toMatchObject({ outcome: "hold" });
    expect(first?.supersededAt).not.toBeNull();
    expect(second).toMatchObject({
      outcome: "launch",
      level: "highest",
      runtime: "standard",
      deviation: "highest_unavailable",
      decidedBy: "installation",
      supersededAt: null,
    });
  });

  test("a launch reserved for the highest runtime and then given up leaves the session without a plan, and its next plan is standard once the highest runtime is gone", async () => {
    const who = await waiting("highest");
    await store.recordLaunchPlan(
      plan(who, {
        agentLevel: "highest",
        level: "highest",
        runtime: "highest",
      }),
    );
    const intent = await reserve(who.sessionId, {
      launchPlan: { installed: BOTH },
    });
    if (!intent) throw new Error("no intent");
    expect(intent.runtime).toBe("highest");
    // The highest runtime left the installation, so the rebuild is refused
    // and the launch is given up; the next input signals the session again.
    await waitAgain(who.sessionId, intent);

    expect(await toPlan(STANDARD_ONLY)).toEqual([who.sessionId]);
    expect(await store.recordLaunchPlan(lowered(who))).toBe("written");
    const next = await reserve(who.sessionId, {
      launchPlan: { installed: STANDARD_ONLY },
    });
    expect(next?.runtime).toBe("standard");
  });

  test("a hold where the installation has neither runtime is not listed again, so holds do not crowd the batch out", async () => {
    const NEITHER: InstalledIsolation = { standard: false, highest: false };
    const batch = 100;
    for (let i = 0; i < batch; i += 1) {
      const held = await waiting(
        "highest",
        new Date(NOW.getTime() - (batch - i) * 1000),
      );
      await store.recordLaunchPlan(hold(held, { installed: NEITHER }));
    }
    const later = await waiting("standard", NOW);
    expect(await toPlan(NEITHER, batch)).toEqual([later.sessionId]);
  });
});

describe("the line that a launch ran at the standard level", () => {
  const loweredLines = async (sessionId: string) =>
    (
      await db
        .select({ payload: events.payload })
        .from(events)
        .where(eq(events.sessionId, sessionId))
    ).filter(
      ({ payload }) =>
        (payload as { subtype?: string }).subtype === "isolation_lowered",
    );

  const launch = async (
    who: { sessionId: string; agentId: string | null },
    decided: LaunchPlanRecord,
  ) => {
    await store.recordLaunchPlan(decided);
    const intent = await reserve(who.sessionId, {
      launchPlan: { installed: decided.installed },
    });
    if (!intent) throw new Error("no intent");
    return intent;
  };

  test("a launch that ran standard for a highest agent says so once, without naming a runtime", async () => {
    const who = await waiting("highest");
    await launch(who, lowered(who));
    expect(await loweredLines(who.sessionId)).toEqual([
      {
        payload: {
          type: "system",
          subtype: "isolation_lowered",
          from: "highest",
          to: "standard",
          reason: "highest_unavailable",
        },
      },
    ]);
  });

  test("a launch that is no lowering says nothing", async () => {
    const reduced = await waiting("reduced");
    await launch(
      reduced,
      plan(reduced, {
        agentLevel: "reduced",
        level: "reduced",
        runtime: "default",
      }),
    );
    const standard = await waiting("standard");
    await launch(
      standard,
      plan(standard, {
        agentLevel: "standard",
        runtime: "default",
        deviation: "standard_unavailable",
        decidedBy: "installation",
      }),
    );
    const highest = await waiting("highest");
    await launch(
      highest,
      plan(highest, {
        agentLevel: "highest",
        level: "highest",
        runtime: "highest",
      }),
    );
    for (const { sessionId } of [reduced, standard, highest]) {
      expect(await loweredLines(sessionId)).toEqual([]);
    }
  });

  test("a session that rests and launches lowered again does not say it again", async () => {
    const who = await waiting("highest");
    const first = await launch(who, lowered(who));
    await waitAgain(who.sessionId, first);
    const second = await launch(who, lowered(who));
    await waitAgain(who.sessionId, second);
    await launch(who, lowered(who));
    expect(await loweredLines(who.sessionId)).toHaveLength(1);
  });

  test("a session launched at the highest level in between says it again when it is lowered again", async () => {
    const who = await waiting("highest");
    const first = await launch(who, lowered(who));
    await waitAgain(who.sessionId, first);
    const between = await launch(
      who,
      plan(who, {
        agentLevel: "highest",
        level: "highest",
        runtime: "highest",
      }),
    );
    await waitAgain(who.sessionId, between);
    await launch(who, lowered(who));
    expect(await loweredLines(who.sessionId)).toHaveLength(2);
  });
});

describe("writing a launch plan", () => {
  test("a session with no open plan gets one, and the same decision again writes nothing", async () => {
    const who = await waiting("standard");
    const decided = plan(who, { agentLevel: "standard" });
    expect(await store.recordLaunchPlan(decided)).toBe("written");
    expect(await store.recordLaunchPlan(decided)).toBe("unchanged");
    const rows = await plansOf(who.sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      outcome: "launch",
      level: "standard",
      runtime: "standard",
      deviation: null,
      decidedBy: "agent_setting",
      agentLevel: "standard",
      agentId: who.agentId,
      installedStandard: true,
      installedHighest: true,
      workerLaunchId: null,
      supersededAt: null,
    });
  });

  test("a changed level writes a new plan and marks the old one replaced", async () => {
    const who = await waiting("standard");
    await store.recordLaunchPlan(plan(who, { agentLevel: "standard" }));
    expect(await toPlan()).toEqual([]);
    await setLevel(who.agentId ?? "", "highest");
    expect(await toPlan()).toEqual([who.sessionId]);
    expect(
      await store.recordLaunchPlan(
        plan(who, {
          agentLevel: "highest",
          level: "highest",
          runtime: "highest",
        }),
      ),
    ).toBe("written");
    const [first, second] = await plansOf(who.sessionId);
    expect(first?.supersededAt).not.toBeNull();
    expect(second).toMatchObject({ runtime: "highest", supersededAt: null });
    expect(await toPlan()).toEqual([]);
  });

  test("a changed installation writes a new plan even when it decides the same, so the session leaves the list", async () => {
    const who = await waiting("reduced");
    const reduced = {
      agentLevel: "reduced" as const,
      level: "reduced" as const,
      runtime: "default" as const,
    };
    await store.recordLaunchPlan(plan(who, reduced));
    expect(await toPlan(STANDARD_ONLY)).toEqual([who.sessionId]);
    expect(
      await store.recordLaunchPlan(
        plan(who, { ...reduced, installed: STANDARD_ONLY }),
      ),
    ).toBe("written");
    expect(await toPlan(STANDARD_ONLY)).toEqual([]);
    expect(await plansOf(who.sessionId)).toHaveLength(2);
  });

  test("an installation that changes only its standard runtime writes a new plan too", async () => {
    const who = await waiting("reduced");
    const reduced = {
      agentLevel: "reduced" as const,
      level: "reduced" as const,
      runtime: "default" as const,
    };
    const NO_STANDARD: InstalledIsolation = { standard: false, highest: true };
    await store.recordLaunchPlan(plan(who, reduced));
    expect(await toPlan(NO_STANDARD)).toEqual([who.sessionId]);
    expect(
      await store.recordLaunchPlan(
        plan(who, { ...reduced, installed: NO_STANDARD }),
      ),
    ).toBe("written");
    expect(await toPlan(NO_STANDARD)).toEqual([]);
    expect(await plansOf(who.sessionId)).toHaveLength(2);
  });

  test("a session's third plan replaces its second, and only the newest stays open", async () => {
    const who = await waiting("standard");
    for (const decided of [
      plan(who, { agentLevel: "standard" }),
      plan(who, {
        agentLevel: "standard",
        runtime: "default",
        deviation: "standard_unavailable",
        decidedBy: "installation",
      }),
      plan(who, { agentLevel: "standard", installed: STANDARD_ONLY }),
    ])
      expect(await store.recordLaunchPlan(decided)).toBe("written");
    const rows = await plansOf(who.sessionId);
    expect(rows.map((row) => row.supersededAt === null)).toEqual([
      false,
      false,
      true,
    ]);
    expect(rows[2]).toMatchObject({
      runtime: "standard",
      installedHighest: false,
    });
  });

  test("rewriting one session's plan, and launching from it, leaves another session's open plan as it was", async () => {
    const rewritten = await waiting("standard");
    const other = await waiting("standard");
    await store.recordLaunchPlan(plan(rewritten, { agentLevel: "standard" }));
    await store.recordLaunchPlan(plan(other, { agentLevel: "standard" }));
    const stillOpen = async () =>
      expect(await plansOf(other.sessionId)).toEqual([
        expect.objectContaining({ workerLaunchId: null, supersededAt: null }),
      ]);
    expect(
      await store.recordLaunchPlan(
        plan(rewritten, {
          agentLevel: "standard",
          runtime: "default",
          deviation: "standard_unavailable",
          decidedBy: "installation",
        }),
      ),
    ).toBe("written");
    await stillOpen();
    expect(
      await reserve(rewritten.sessionId, { launchPlan: { installed: BOTH } }),
    ).not.toBeNull();
    await stillOpen();
    expect(await ids(hasOpenLaunchPlan(sessions.id))).toEqual([
      other.sessionId,
    ]);
  });

  test("a hold that goes on for the same reason writes no second plan", async () => {
    const who = await waiting("highest");
    expect(await store.recordLaunchPlan(hold(who))).toBe("written");
    expect(await store.recordLaunchPlan(hold(who))).toBe("unchanged");
    expect(await plansOf(who.sessionId)).toHaveLength(1);
  });

  test("a session cancelled, launched, or no longer in line gets no plan", async () => {
    const closed = await waiting("standard");
    await db
      .update(sessions)
      .set({ admissionState: "closed" })
      .where(eq(sessions.id, closed.sessionId));
    const launched = await waiting("standard");
    await reserve(launched.sessionId);
    const gone = await waiting("standard");
    await db
      .delete(unassignedSessions)
      .where(eq(unassignedSessions.sessionId, gone.sessionId));
    for (const who of [closed, launched, gone]) {
      expect(await store.recordLaunchPlan(plan(who))).toBe("skipped");
      expect(await plansOf(who.sessionId)).toEqual([]);
    }
  });
});

describe("the plan a launch is reserved from", () => {
  test("the launch runs in the plan's runtime, names the plan, and uses it up", async () => {
    const who = await waiting("reduced");
    await store.recordLaunchPlan(
      plan(who, {
        agentLevel: "reduced",
        level: "reduced",
        runtime: "default",
      }),
    );
    const intent = await reserve(who.sessionId, {
      launchPlan: { installed: BOTH },
    });
    expect(intent?.runtime).toBe("default");
    const [row] = await plansOf(who.sessionId);
    const [launch] = await db
      .select({
        runtime: workerLaunches.runtime,
        planId: workerLaunches.planId,
      })
      .from(workerLaunches);
    expect(launch).toEqual({ runtime: "default", planId: row?.id ?? "" });
    expect(row?.workerLaunchId).toBe(intent?.executionId ?? "");
  });

  test("a plan is used for one launch: once its launch gave the slot back, no second launch is reserved from it", async () => {
    const who = await waiting("standard");
    await store.recordLaunchPlan(plan(who, { agentLevel: "standard" }));
    expect(
      await reserve(who.sessionId, { launchPlan: { installed: BOTH } }),
    ).not.toBeNull();
    await db.update(workerLaunches).set({ slotReleasedAt: NOW });
    expect(
      await reserve(who.sessionId, { launchPlan: { installed: BOTH } }),
    ).toBeNull();
    expect(await db.select().from(workerLaunches)).toHaveLength(1);
  });

  test("a session with no plan, or a plan that holds it, is reserved nothing", async () => {
    const none = await waiting("standard");
    expect(
      await reserve(none.sessionId, { launchPlan: { installed: BOTH } }),
    ).toBeNull();
    const held = await waiting("highest");
    await store.recordLaunchPlan(hold(held));
    expect(
      await reserve(held.sessionId, {
        launchPlan: { installed: STANDARD_ONLY },
      }),
    ).toBeNull();
    expect(await db.select().from(workerLaunches)).toEqual([]);
    expect(await db.select().from(executions)).toEqual([]);
  });

  test("a level changed while a worker runs leaves that worker as it was launched, and the next one follows it", async () => {
    const who = await waiting("standard");
    await store.recordLaunchPlan(plan(who, { agentLevel: "standard" }));
    const running = await reserve(who.sessionId, {
      launchPlan: { installed: BOTH },
    });
    if (!running) throw new Error("no intent");
    await setLevel(who.agentId ?? "", "highest");
    expect(await toPlan()).toEqual([]);
    expect(
      await db.select({ runtime: workerLaunches.runtime }).from(workerLaunches),
    ).toEqual([{ runtime: "standard" }]);

    await waitAgain(who.sessionId, running);
    const [next] = await store.sessionsToPlan({ installed: BOTH, limit: 10 });
    expect(next).toMatchObject({
      sessionId: who.sessionId,
      agentLevel: "highest",
    });
  });

  test("an agent raised to highest after its plan was made is not launched at the plan's runtime", async () => {
    const who = await waiting("standard");
    await store.recordLaunchPlan(plan(who, { agentLevel: "standard" }));
    await setLevel(who.agentId ?? "", "highest");
    expect(
      await reserve(who.sessionId, { launchPlan: { installed: BOTH } }),
    ).toBeNull();
    expect(await db.select().from(workerLaunches)).toEqual([]);
  });

  test("a plan made before the installation's lowest level was raised is not used, and the session is planned again", async () => {
    const who = await waiting("reduced");
    const reduced = {
      agentLevel: "reduced" as const,
      level: "reduced" as const,
      runtime: "default" as const,
    };
    await store.recordLaunchPlan(plan(who, reduced));
    const RAISED: InstalledIsolation = { ...BOTH, lowest: "standard" };
    expect(
      await reserve(who.sessionId, { launchPlan: { installed: RAISED } }),
    ).toBeNull();
    expect(await db.select().from(workerLaunches)).toEqual([]);
    expect(await toPlan(RAISED)).toEqual([who.sessionId]);
    expect(
      await store.recordLaunchPlan(
        plan(who, {
          ...reduced,
          runtime: "standard",
          decidedBy: "installation",
          installed: RAISED,
        }),
      ),
    ).toBe("written");
    expect(await toPlan(RAISED)).toEqual([]);
    const rows = await plansOf(who.sessionId);
    expect(rows.map((row) => row.installedLowest).sort()).toEqual([
      "reduced",
      "standard",
    ]);
    const intent = await reserve(who.sessionId, {
      launchPlan: { installed: RAISED },
    });
    expect(intent?.runtime).toBe("standard");
  });

  test("a raised lowest level that decides the same writes a new plan, and the launch is reserved from it", async () => {
    const who = await waiting("standard");
    await store.recordLaunchPlan(plan(who, { agentLevel: "standard" }));
    const RAISED: InstalledIsolation = { ...BOTH, lowest: "standard" };
    expect(
      await store.recordLaunchPlan(
        plan(who, { agentLevel: "standard", installed: RAISED }),
      ),
    ).toBe("written");
    const intent = await reserve(who.sessionId, {
      launchPlan: { installed: RAISED },
    });
    expect(intent?.runtime).toBe("standard");
  });

  test("a hold under a highest lowest level is not listed again where a standard runtime is there", async () => {
    const who = await waiting("standard");
    const FLOOR_HIGHEST: InstalledIsolation = {
      ...STANDARD_ONLY,
      lowest: "highest",
    };
    await store.recordLaunchPlan(
      hold(who, {
        agentLevel: "standard",
        level: "standard",
        installed: FLOOR_HIGHEST,
      }),
    );
    expect(await toPlan(FLOOR_HIGHEST)).toEqual([]);
  });

  test("a plan made for another installation is not used", async () => {
    const who = await waiting("standard");
    await store.recordLaunchPlan(plan(who, { agentLevel: "standard" }));
    for (const installed of [
      { standard: false, highest: true },
      { standard: true, highest: false },
    ]) {
      expect(
        await reserve(who.sessionId, { launchPlan: { installed } }),
      ).toBeNull();
    }
    expect(await db.select().from(workerLaunches)).toEqual([]);
  });

  test("a plan replaced by a newer one is not used, the newer one is", async () => {
    const who = await waiting("standard");
    await store.recordLaunchPlan(plan(who, { agentLevel: "standard" }));
    await store.recordLaunchPlan(
      plan(who, {
        agentLevel: "standard",
        runtime: "default",
        deviation: "standard_unavailable",
        decidedBy: "installation",
      }),
    );
    const intent = await reserve(who.sessionId, {
      launchPlan: { installed: BOTH },
    });
    expect(intent?.runtime).toBe("default");
    const rows = await db
      .select({ used: launchPlans.workerLaunchId })
      .from(launchPlans)
      .where(
        and(
          eq(launchPlans.sessionId, who.sessionId),
          eq(launchPlans.runtime, "standard"),
        ),
      );
    expect(rows).toEqual([{ used: null }]);
  });

  test("a launch reserved with a runtime and no plan keeps that runtime and names no plan", async () => {
    const who = await waiting("highest");
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      runtime: "highest",
      sessionId: who.sessionId,
      slotLimit: 10,
    });
    expect(intent?.runtime).toBe("highest");
    const [launch] = await db
      .select({
        runtime: workerLaunches.runtime,
        planId: workerLaunches.planId,
      })
      .from(workerLaunches);
    expect(launch).toEqual({ runtime: "highest", planId: null });
  });

  test("a reservation names a runtime or a plan, never both", async () => {
    const who = await waiting("standard");
    // The type refuses it; a caller that passes one anyway is read by its
    // plan alone, and with none there reserves nothing.
    // @ts-expect-error a runtime and a plan together
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      runtime: "highest",
      launchPlan: { installed: BOTH },
      sessionId: who.sessionId,
      slotLimit: 10,
    });
    expect(intent).toBeNull();
  });
});

describe("the line a pass reads", () => {
  const waitingIds = async (limit = 10) =>
    (await store.inspectDemand({ limit })).waiting.map((w) => `${w.sessionId}`);

  test("only a session whose plan launches is in the line: one with no plan or a hold takes no place", async () => {
    const none = await waiting("standard", new Date("2026-12-20T00:01:00Z"));
    const held = await waiting("highest", new Date("2026-12-20T00:02:00Z"));
    const planned = await waiting("standard", new Date("2026-12-20T00:03:00Z"));
    await store.recordLaunchPlan(hold(held));
    await store.recordLaunchPlan(plan(planned, { agentLevel: "standard" }));
    expect(await waitingIds()).toEqual([planned.sessionId]);
    expect(none.sessionId).not.toBe(planned.sessionId);
  });

  test("the sessions behind a hold are read within the limit", async () => {
    const held = await waiting("highest", new Date("2026-12-20T00:01:00Z"));
    const behind = await waiting("standard", new Date("2026-12-20T00:02:00Z"));
    await store.recordLaunchPlan(hold(held));
    await store.recordLaunchPlan(plan(behind, { agentLevel: "standard" }));
    expect(await waitingIds(1)).toEqual([behind.sessionId]);
  });

  test("a held session is in the line once a plan that launches replaces its hold, and not once that plan is used", async () => {
    const who = await waiting("highest");
    await store.recordLaunchPlan(hold(who));
    expect(await waitingIds()).toEqual([]);
    await store.recordLaunchPlan(
      plan(who, {
        agentLevel: "highest",
        level: "highest",
        runtime: "highest",
      }),
    );
    expect(await waitingIds()).toEqual([who.sessionId]);
    await reserve(who.sessionId, { launchPlan: { installed: BOTH } });
    expect(await waitingIds()).toEqual([]);
  });

  test("a session with no plan or a hold adds nothing to its owner's share", async () => {
    await waiting("standard");
    await store.recordLaunchPlan(hold(await waiting("highest")));
    expect((await store.inspectDemand({ limit: 10 })).owners).toEqual([]);
  });
});

describe("reading the plans of a session", () => {
  test("the open plan says launch or hold, and a plan used or replaced is neither", async () => {
    const launches = await waiting("standard");
    const held = await waiting("highest");
    const none = await waiting("standard");
    await store.recordLaunchPlan(plan(launches, { agentLevel: "standard" }));
    await store.recordLaunchPlan(hold(held));
    expect(await ids(hasOpenLaunchPlan(sessions.id))).toEqual([
      launches.sessionId,
    ]);
    expect(await ids(heldByPlan(sessions.id))).toEqual([held.sessionId]);
    expect(none.sessionId).not.toBe(launches.sessionId);
    await reserve(launches.sessionId, { launchPlan: { installed: BOTH } });
    expect(await ids(hasOpenLaunchPlan(sessions.id))).toEqual([]);
  });

  test("a launch plan and a hold, each replaced by a newer plan that was then used, neither launch nor hold the session", async () => {
    const highest = {
      agentLevel: "highest" as const,
      level: "highest" as const,
      runtime: "highest" as const,
    };
    const NO_STANDARD: InstalledIsolation = { standard: false, highest: true };
    const wasLaunch = await waiting("highest");
    await store.recordLaunchPlan(plan(wasLaunch, highest));
    await store.recordLaunchPlan(
      plan(wasLaunch, { ...highest, installed: NO_STANDARD }),
    );
    await reserve(wasLaunch.sessionId, {
      launchPlan: { installed: NO_STANDARD },
    });
    const wasHold = await waiting("highest");
    await store.recordLaunchPlan(hold(wasHold));
    await store.recordLaunchPlan(plan(wasHold, highest));
    await reserve(wasHold.sessionId, { launchPlan: { installed: BOTH } });
    for (const who of [wasLaunch, wasHold]) {
      const [replaced, used] = await plansOf(who.sessionId);
      expect(replaced).toMatchObject({ workerLaunchId: null });
      expect(replaced?.supersededAt).not.toBeNull();
      expect(used?.workerLaunchId).not.toBeNull();
    }
    expect(await ids(hasOpenLaunchPlan(sessions.id))).toEqual([]);
    expect(await ids(heldByPlan(sessions.id))).toEqual([]);
  });
});
