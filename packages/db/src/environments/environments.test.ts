import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { GITHUB_CEILING_DEFAULT } from "@werft-ai/contracts";
import {
  type EnvironmentOutcome,
  type EnvironmentPlan,
  hashToken,
} from "@werft-ai/platform";
import { mint } from "@werft-ai/system";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { reportComponentAddresses } from "../sessions/component-addresses.ts";
import {
  makeFixtureRelease,
  releaseAgent,
  sessionPinColumns,
} from "../testing/spec-pins.ts";
import {
  createPostgresEnvironmentBuildStore,
  createPostgresEnvironmentPlanStore,
  createPostgresEnvironmentRunStore,
  createPostgresSessionEnvironmentStore,
} from "./index.ts";

let client: PGlite;
let db: Database;

const IMAGE = "worker@sha256:one";
const DAYS = 7;
const PLAN: EnvironmentPlan = {
  commands: ["bun install"],
  env: {},
  tools: [],
  hash: "plan-1",
};
const MADE: EnvironmentOutcome = {
  kind: "made",
  log: "done",
  arch: "arm64",
  sha256: "a".repeat(64),
  size: 10,
};
const WORKER = "10.0.0.9";
const PROXY = randomUUID();
const LEFT_PAD = {
  registry: "npm",
  name: "left-pad",
  version: "1.3.0",
  early: null,
};

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows these reads go by; their other foreign keys are not.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema });
  await db.insert(schema.catalogRepositories).values({
    id: "web",
    githubRepositoryId: 42,
    owner: "acme",
    name: "web",
    url: "https://github.com/acme/web.git",
    branch: "main",
    source: "seed",
  });
  await proxyRuns(PROXY);
});

afterEach(async () => {
  await client.close();
});

const proxyRuns = (instanceId: string) =>
  reportComponentAddresses(db, {
    instanceId,
    component: "egress-proxy",
    addresses: [],
  });

/** A workspace whose agent uses `web`, with a session of it at work. */
async function workspaceWithSession() {
  const agentReleaseId = await makeFixtureRelease(db);
  const { agentId, workspaceId } = await releaseAgent(db, agentReleaseId);
  await db
    .update(schema.agents)
    .set({ githubEnabled: true, packagesEnabled: true })
    .where(eq(schema.agents.id, agentId));
  await db.insert(schema.githubWorkspaceSettings).values({
    workspaceId,
    ceiling: GITHUB_CEILING_DEFAULT,
    repositoryCeiling: {
      repository_ids: ["web"],
      github_app_repositories: "listed",
    },
  });
  await db
    .update(schema.agentReleases)
    .set({ repositoryId: "web" })
    .where(eq(schema.agentReleases.id, agentReleaseId));
  const sessionId = randomUUID();
  const attemptId = `attempt-${sessionId}`;
  await db.insert(schema.sessions).values({
    id: sessionId,
    ownerId: workspaceId,
    workspaceId,
    agentReleaseId,
    repositoryId: "web",
    repoUrl: "https://github.com/acme/web.git",
    branch: "main",
    leaseEpoch: 1,
    executionGeneration: 1,
    ...sessionPinColumns(),
  });
  await db.insert(schema.attempts).values({
    id: attemptId,
    sessionId,
    executionId: attemptId,
    state: "running",
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 0,
    leaseExpiresAt: new Date(Date.now() + 60_000),
  });
  await db.insert(schema.workerLaunches).values({
    executionId: attemptId,
    generation: 1,
    sessionId,
    backend: "local-docker",
    image: IMAGE,
    resources: {},
  });
  return {
    agentId,
    workspaceId,
    sessionId,
    find: (over: { days?: number; arch?: string } = {}) =>
      createPostgresSessionEnvironmentStore(db).find({
        sessionId,
        attemptId,
        repositoryId: "web",
        minReleaseAgeDays: over.days ?? DAYS,
        arch: over.arch ?? "arm64",
      }),
  };
}

async function planned(workspaceId: string, plan = PLAN) {
  const plans = createPostgresEnvironmentPlanStore(db);
  await plans.track();
  await plans.savePlan(
    { workspaceId, repositoryId: "web" },
    { branch: "main", commitSha: "c1", plan },
  );
}

const candidates = () =>
  createPostgresEnvironmentBuildStore(db).candidates({
    image: IMAGE,
    minReleaseAgeDays: DAYS,
  });

/** A preparation of the workspace's `web`, its repository fetched. */
async function started(workspaceId: string) {
  const builds = createPostgresEnvironmentBuildStore(db);
  const runs = createPostgresEnvironmentRunStore(db);
  const facts = (await candidates()).find(
    (one) => one.workspaceId === workspaceId,
  );
  if (facts === undefined) throw new Error("nothing to prepare");
  const build = await builds.start(facts, { image: IMAGE, stops: 0 });
  if (build === null) throw new Error("another one stands");
  const nonce = await builds.issueNonce(build.id);
  const run = await runs.claim(hashToken(nonce));
  if (run === null) throw new Error("not claimed");
  const token = hashToken(run.token);
  await runs.bind(hashToken(run.traceId), WORKER);
  await runs.fetched(token);
  return {
    id: build.id,
    nonce,
    token,
    trace: hashToken(run.traceId),
    async state() {
      const [row] = await db
        .select()
        .from(schema.environmentBuilds)
        .where(eq(schema.environmentBuilds.id, build.id));
      if (row === undefined) throw new Error("no such row");
      return row;
    },
  };
}

const witness = (id: string, over = {}) => ({
  id,
  complete: true,
  hosts: [],
  refused: false,
  ...over,
});

async function made(workspaceId: string) {
  const build = await started(workspaceId);
  const runs = createPostgresEnvironmentRunStore(db);
  await runs.took(build.token, [LEFT_PAD]);
  await runs.finish(build.token, MADE);
  await runs.witnessed(PROXY, witness(build.id));
  await createPostgresEnvironmentBuildStore(db).released(build.id);
  return build;
}

describe("what a preparation leaves is kept by the proxies' record alone", () => {
  let workspaceId: string;
  const runs = () => createPostgresEnvironmentRunStore(db);

  beforeEach(async () => {
    ({ workspaceId } = await workspaceWithSession());
    await planned(workspaceId);
  });

  test("it is ready once every proxy that ran said it refused nothing", async () => {
    const other = randomUUID();
    await proxyRuns(other);
    const build = await started(workspaceId);
    await runs().finish(build.token, MADE);
    // One that started just before has said by then that it runs.
    expect(await runs().asked(PROXY)).toBeNull();
    await db.update(schema.environmentBuilds).set({
      claimedAt: new Date(Date.now() - 90_000),
      reportedAt: new Date(Date.now() - 20_000),
    });
    const question = await runs().asked(PROXY);
    expect(question).toMatchObject({ id: build.id, client: WORKER });
    // Until its worker told, and not what came to that address since.
    expect((question?.forMs ?? 0) - (question?.endedMs ?? 0)).toBeCloseTo(
      70_000,
      -3,
    );
    await runs().witnessed(PROXY, witness(build.id));
    expect((await build.state()).state).toBe("running");
    expect(await runs().asked(PROXY)).toBeNull();
    await runs().witnessed(other, witness(build.id));
    expect((await build.state()).state).toBe("ready");
  });

  test("commands that all passed are not enough where one address was refused", async () => {
    const build = await started(workspaceId);
    await runs().finish(build.token, MADE);
    await runs().witnessed(
      PROXY,
      witness(build.id, { hosts: ["b.example", "a.example", "b.example"] }),
    );
    expect(await build.state()).toMatchObject({
      state: "outside",
      hosts: ["a.example", "b.example"],
    });
  });

  test("nor where only the other proxy refused it", async () => {
    const other = randomUUID();
    await proxyRuns(other);
    const build = await started(workspaceId);
    await runs().finish(build.token, MADE);
    await runs().witnessed(other, witness(build.id, { hosts: ["a.example"] }));
    expect((await build.state()).state).toBe("running");
    await runs().witnessed(PROXY, witness(build.id));
    expect((await build.state()).state).toBe("outside");
  });

  test("nor where a proxy came meanwhile and does not know all of it", async () => {
    const build = await started(workspaceId);
    const added = randomUUID();
    await proxyRuns(added);
    await runs().finish(build.token, MADE);
    await runs().witnessed(PROXY, witness(build.id));
    expect((await build.state()).state).toBe("running");
    await runs().witnessed(added, witness(build.id, { complete: false }));
    expect(await build.state()).toMatchObject({ state: "stopped", stops: 1 });
  });

  test("nor where a package was", async () => {
    const build = await started(workspaceId);
    await runs().finish(build.token, MADE);
    await runs().witnessed(PROXY, witness(build.id, { refused: true }));
    expect((await build.state()).state).toBe("failed");
  });

  test("nor where a proxy lost a part of its record", async () => {
    const build = await started(workspaceId);
    await runs().finish(build.token, MADE);
    await runs().witnessed(PROXY, witness(build.id, { complete: false }));
    expect(await build.state()).toMatchObject({ state: "stopped", stops: 1 });
  });

  test("nor is one a failure whose command failed where a proxy could not tell", async () => {
    const build = await started(workspaceId);
    await runs().finish(build.token, {
      kind: "failed",
      log: "429 Too Many Requests",
      arch: "arm64",
      at: 1,
      exitCode: 1,
    });
    await runs().witnessed(PROXY, witness(build.id, { complete: false }));
    expect(await build.state()).toMatchObject({ state: "stopped", stops: 1 });
  });

  test("what the package rules kept from it is told, each once, and of it alone", async () => {
    const build = await started(workspaceId);
    const block = (name: string) => ({
      name,
      version: "1.3.1",
      reason: "known_malware" as const,
    });
    for (const name of ["left-pad", "left-pad", "right-pad"]) {
      expect(await runs().held(build.token, block(name))).toBe(true);
    }
    const other = hashToken(mint("environmentToken"));
    expect(await runs().held(other, block("x"))).toBe(false);
    for (let n = 0; n < 30; n += 1) {
      await runs().held(build.token, block(`many-${n}`));
    }
    const { blocked } = await build.state();
    expect(blocked).toHaveLength(20);
    expect(blocked.slice(0, 2)).toEqual([
      block("left-pad"),
      block("right-pad"),
    ]);
  });

  test("nor where a proxy that ran went without a word", async () => {
    const gone = randomUUID();
    await proxyRuns(gone);
    const build = await started(workspaceId);
    await runs().finish(build.token, MADE);
    await runs().witnessed(PROXY, witness(build.id));
    expect((await build.state()).state).toBe("running");
    await createPostgresEnvironmentBuildStore(db).end(build.id, "stopped");
    expect((await build.state()).state).toBe("stopped");
    await runs().witnessed(gone, witness(build.id));
    expect((await build.state()).state).toBe("stopped");
  });

  test("nor before one that stopped meanwhile has told", async () => {
    const [stopped, before] = [randomUUID(), randomUUID()];
    for (const instance of [stopped, before]) await proxyRuns(instance);
    const stops = (instance: string, at: Date) =>
      db
        .update(schema.installationComponentAddresses)
        .set({ stoppedAt: at })
        .where(eq(schema.installationComponentAddresses.instanceId, instance));
    await stops(before, new Date(Date.now() - 60_000));
    const build = await started(workspaceId);
    await stops(stopped, new Date(Date.now() + 1_000));
    await runs().finish(build.token, MADE);
    await runs().witnessed(PROXY, witness(build.id));
    expect((await build.state()).state).toBe("running");
    await runs().witnessed(stopped, witness(build.id));
    expect((await build.state()).state).toBe("ready");
  });

  test("nor of a worker that could still read the repository", async () => {
    const build = await started(workspaceId);
    await db.update(schema.environmentBuilds).set({ fetchedAt: null });
    expect(await runs().finish(build.token, MADE)).toBe(false);
    await runs().fetched(build.token);
    expect(await runs().finish(build.token, MADE)).toBe(true);
  });

  test("nor where the one that answers is on no list", async () => {
    const build = await started(workspaceId);
    await runs().finish(build.token, MADE);
    await db.delete(schema.installationComponentAddresses);
    await runs().witnessed(PROXY, witness(build.id));
    expect((await build.state()).state).toBe("running");
  });

  test("nor where the worker was cut before it told", async () => {
    const build = await started(workspaceId);
    await runs().witnessed(PROXY, witness(build.id));
    await createPostgresEnvironmentBuildStore(db).end(build.id, "stopped");
    expect(await runs().finish(build.token, MADE)).toBe(false);
    expect((await build.state()).state).toBe("stopped");
  });

  test("nor of a worker no proxy saw", async () => {
    const build = await started(workspaceId);
    await db.update(schema.environmentBuilds).set({ client: null });
    expect(await runs().finish(build.token, MADE)).toBe(false);
  });

  test("a command that failed is a failure even where no proxy tells", async () => {
    const build = await started(workspaceId);
    await runs().finish(build.token, {
      kind: "failed",
      log: "no such script",
      arch: "arm64",
      at: 2,
      exitCode: 1,
    });
    await createPostgresEnvironmentBuildStore(db).end(build.id, "stopped");
    expect(await build.state()).toMatchObject({
      state: "failed",
      stoppedAt: 2,
      exitCode: 1,
    });
  });

  test("its credentials work once, from one address, and while it runs", async () => {
    const build = await started(workspaceId);
    expect(await runs().claim(hashToken(build.nonce))).toBeNull();
    expect(await runs().bind(build.trace, WORKER)).toBe("bound");
    expect(await runs().bind(build.trace, "10.0.0.10")).toBe("elsewhere");
    expect((await runs().run(build.token))?.fetched).toBe(true);
    expect(await runs().run(hashToken(mint("environmentToken")))).toBeNull();
    await createPostgresEnvironmentBuildStore(db).end(build.id, "stopped");
    expect(await runs().run(build.token)).toBeNull();
    expect(await runs().bind(build.trace, WORKER)).toBeNull();
  });

  test("one runs at a time", async () => {
    const build = await started(workspaceId);
    const builds = createPostgresEnvironmentBuildStore(db);
    const [facts] = await candidates();
    if (facts === undefined) throw new Error("nothing to prepare");
    expect(await builds.start(facts, { image: IMAGE, stops: 0 })).toBeNull();
    await builds.end(build.id, "stopped");
    await builds.released(build.id);
    expect(await builds.standing()).toBeNull();
    expect(
      await builds.start(facts, { image: IMAGE, stops: 1 }),
    ).not.toBeNull();
  });
});

describe("who starts from it", () => {
  let mine: Awaited<ReturnType<typeof workspaceWithSession>>;

  beforeEach(async () => {
    mine = await workspaceWithSession();
    await planned(mine.workspaceId);
    await made(mine.workspaceId);
  });

  test("a session of the same workspace whose agent uses the repository", async () => {
    expect(await mine.find()).toMatchObject({
      sha256: "a".repeat(64),
      packages: [LEFT_PAD],
    });
  });

  test("not one of another workspace that uses the same repository", async () => {
    const other = await workspaceWithSession();
    await planned(other.workspaceId);
    expect(await other.find()).toBeNull();
  });

  test("not one whose agent may no longer use the repository", async () => {
    await db
      .update(schema.githubWorkspaceSettings)
      .set({
        repositoryCeiling: {
          repository_ids: [],
          github_app_repositories: "listed",
        },
      })
      .where(eq(schema.githubWorkspaceSettings.workspaceId, mine.workspaceId));
    expect(await mine.find()).toBeNull();
  });

  test("not once the repository is disconnected", async () => {
    await db.update(schema.catalogRepositories).set({ removedAt: new Date() });
    expect(await mine.find()).toBeNull();
    // Nor is it prepared, before anything lets go of it.
    expect(await candidates()).toEqual([]);
  });

  test("not where the agent's public packages are off", async () => {
    await db
      .update(schema.agents)
      .set({ packagesEnabled: false })
      .where(eq(schema.agents.id, mine.agentId));
    expect(await mine.find()).toBeNull();
  });

  test("not on another image or CPU", async () => {
    expect(await mine.find({ arch: "x64" })).toBeNull();
    await db.update(schema.workerLaunches).set({ image: "worker@sha256:two" });
    expect(await mine.find()).toBeNull();
  });

  test("not once another branch is registered, until that one is read", async () => {
    await db.update(schema.catalogRepositories).set({ branch: "next" });
    expect(await mine.find()).toBeNull();
    expect(await candidates()).toEqual([]);
  });

  test("not after the package rules changed: a version let in, or the days releases wait", async () => {
    expect(await mine.find({ days: DAYS + 1 })).toBeNull();
    expect(await mine.find()).not.toBeNull();
    await db.insert(schema.packageAllowances).values({
      id: randomUUID(),
      workspaceId: mine.workspaceId,
      registry: "npm",
      name: "right-pad",
      version: "1.0.0",
      reason: "release_too_new",
      allowedByUserId: randomUUID(),
      until: new Date(Date.now() + 60_000),
    });
    expect(await mine.find()).toBeNull();
  });

  test("not after an address was allowed or blocked", async () => {
    const bundleId = randomUUID();
    await db.insert(schema.egressBundleEntries).values({
      id: randomUUID(),
      bundleId,
      workspaceId: mine.workspaceId,
      host: "files.example",
      port: 443,
      network: "public",
    });
    expect(await mine.find()).not.toBeNull();
    await db.insert(schema.egressBundlePlaces).values({
      bundleId,
      workspaceId: mine.workspaceId,
      agentId: null,
    });
    expect(await mine.find()).toBeNull();
  });

  test("not where a command names a secret registered since", async () => {
    await planned(mine.workspaceId, {
      ...PLAN,
      commands: ["deploy $DEMO_KEY"],
    });
    expect(await mine.find()).not.toBeNull();
    await db.insert(schema.apiConnectionFields).values({
      connectionId: randomUUID(),
      workspaceId: mine.workspaceId,
      fieldNo: 1,
      envName: "DEMO_KEY",
      placement: "bearer",
    });
    expect(await mine.find()).toBeNull();
  });

  test("still, while a changed plan waits to be prepared", async () => {
    await planned(mine.workspaceId, { ...PLAN, hash: "plan-2" });
    expect(await mine.find()).not.toBeNull();
  });
});

describe("what is let go", () => {
  test("a newer one, a week unused and a repository no agent uses", async () => {
    const { workspaceId, agentId } = await workspaceWithSession();
    await planned(workspaceId);
    const plans = createPostgresEnvironmentPlanStore(db);
    const first = await made(workspaceId);
    const second = await made(workspaceId);
    expect(await plans.forget()).toBe(1);
    expect(await plans.standing([first.id, second.id])).toEqual(
      new Set([second.id]),
    );
    await db
      .update(schema.repositoryEnvironments)
      .set({ wantedAt: sql`now() - interval '8 days'` });
    expect(await plans.forget()).toBe(1);

    await planned(workspaceId);
    await db
      .update(schema.repositoryEnvironments)
      .set({ wantedAt: sql`now()` });
    await made(workspaceId);
    expect(await plans.forget()).toBe(0);
    await db
      .update(schema.agents)
      .set({ githubEnabled: false })
      .where(eq(schema.agents.id, agentId));
    await plans.track();
    expect(await plans.forget()).toBe(1);
  });

  test("one whose file is not there any more, so it is made again", async () => {
    const { workspaceId, find } = await workspaceWithSession();
    await planned(workspaceId);
    const { id } = await made(workspaceId);
    const plans = createPostgresEnvironmentPlanStore(db);
    const later = new Date(Date.now() + 1_000);
    await plans.lost([id], later);
    await plans.lost([], new Date(Date.now() - 60_000));
    expect(await find()).not.toBeNull();
    await plans.lost([randomUUID()], later);
    expect(await find()).toBeNull();
    expect((await candidates())[0]?.latest).toBeNull();
  });

  test("but not one that failed, nor one not over yet, for want of a file", async () => {
    const { workspaceId } = await workspaceWithSession();
    await planned(workspaceId);
    const { id } = await made(workspaceId);
    const builds = schema.environmentBuilds;
    for (const row of [
      { state: "failed", releasedAt: new Date() },
      { state: "ready", releasedAt: null },
    ] as const) {
      await db.update(builds).set(row).where(eq(builds.id, id));
      await createPostgresEnvironmentPlanStore(db).lost(
        [],
        new Date(Date.now() + 1_000),
      );
      expect([row.state, await db.$count(builds)]).toEqual([row.state, 1]);
    }
  });

  test("the file of one that was not kept", async () => {
    const { workspaceId } = await workspaceWithSession();
    await planned(workspaceId);
    const build = await started(workspaceId);
    const plans = createPostgresEnvironmentPlanStore(db);
    expect((await plans.standing([build.id])).size).toBe(1);
    await createPostgresEnvironmentBuildStore(db).end(build.id, "stopped");
    expect((await plans.standing([build.id])).size).toBe(0);
  });
});

test("a push to the registered branch has it read at once, and no other", async () => {
  const { workspaceId } = await workspaceWithSession();
  await planned(workspaceId);
  const plans = createPostgresEnvironmentPlanStore(db);
  await plans.claimReads(10);
  expect(await plans.claimReads(10)).toHaveLength(0);
  const pushed = (repositoryId: number, ref: string) =>
    plans.pushed({ repositoryId, ref });
  expect(await pushed(42, "refs/heads/other")).toBe(0);
  expect(await pushed(43, "refs/heads/main")).toBe(0);
  expect(await pushed(42, "refs/heads/main")).toBe(1);
  expect(await plans.claimReads(10)).toEqual([
    { workspaceId, repositoryId: "web", branch: "main", commitSha: "c1" },
  ]);
});
