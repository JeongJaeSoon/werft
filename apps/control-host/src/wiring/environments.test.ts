import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { GITHUB_CEILING_DEFAULT } from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import { reportComponentAddresses } from "@werft-ai/db/component-addresses";
import {
  createPostgresEnvironmentBuildStore,
  createPostgresEnvironmentPlanStore,
  createPostgresEnvironmentRunStore,
} from "@werft-ai/db/environments";
import * as schema from "@werft-ai/db/schema";
import {
  makeFixtureRelease,
  releaseAgent,
  sessionPinColumns,
} from "@werft-ai/db/testing/spec-pins";
import { type EnvironmentFile, hashToken } from "@werft-ai/platform";
import { mint } from "@werft-ai/system";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { wireEnvironments } from "./environments.ts";

const IMAGE = "worker@sha256:one";
const PROXY = crypto.randomUUID();
const FILE: EnvironmentFile = {
  verdict: "compared",
  reason: null,
  method: "GET",
  url: "https://files.example/tool.tar.gz?v=1",
  userAgent: null,
  accept: null,
  status: 200,
  location: null,
  told: "[]",
  sha256: "b".repeat(64),
};

let client: PGlite;
let db: Database;
let environments: ReturnType<typeof wireEnvironments>;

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
  await reportComponentAddresses(db, {
    instanceId: PROXY,
    component: "egress-proxy",
    addresses: [],
  });
  environments = wireEnvironments(db, {
    advisories: async () => null,
    fetchedFiles: async () => null,
    allowances: async () => [],
    minReleaseAgeDays: async () => 7,
    tookPackages: () => {},
  });
});
afterEach(() => client.close());

/** A workspace with `web` prepared, and a session of it whose worker is at `address`. */
async function prepared(address: string) {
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
  const sessionId = crypto.randomUUID();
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
  const token = mint("egressTraceId");
  await db.insert(schema.workerCredentials).values({
    tokenHash: Buffer.from(hashToken(token)),
    attemptId,
    purpose: "egress_report",
    binding: address,
    expiresAt: new Date(Date.now() + 60_000),
  });

  const plans = createPostgresEnvironmentPlanStore(db);
  await plans.track();
  await plans.savePlan(
    { workspaceId, repositoryId: "web" },
    {
      branch: "main",
      commitSha: "c1",
      plan: { commands: ["make"], env: {}, tools: [], hash: "p1" },
    },
  );
  const builds = createPostgresEnvironmentBuildStore(db);
  const runs = createPostgresEnvironmentRunStore(db);
  const facts = (
    await builds.candidates({ image: IMAGE, minReleaseAgeDays: 7 })
  ).find((one) => one.workspaceId === workspaceId);
  const build =
    facts && (await builds.start(facts, { image: IMAGE, stops: 0 }));
  if (!build) throw new Error("nothing to prepare");
  const run = await runs.claim(hashToken(await builds.issueNonce(build.id)));
  if (run === null) throw new Error("not claimed");
  await runs.bind(hashToken(run.traceId), "10.9.9.9");
  await runs.fetched(hashToken(run.token));
  await runs.sawFiles(PROXY, build.id, [FILE]);
  await runs.finish(hashToken(run.token), {
    kind: "made",
    log: "",
    arch: "arm64",
    sha256: "a".repeat(64),
    size: 10,
  });
  await runs.witnessed(PROXY, {
    id: build.id,
    complete: true,
    hosts: [],
    refused: false,
  });
  await builds.released(build.id);
  const start = (compares = true) =>
    environments.start({
      sessionId,
      attemptId,
      repositoryId: "web",
      arch: "arm64",
      compares,
    });
  return { id: build.id, token, client: address, start };
}

test("a session's own worker has what it starts from compared, and let go of for everyone once it is not the same", async () => {
  const { start, ...mine } = await prepared("10.0.0.1");
  expect(await start(false)).toBeNull();
  expect(await start()).toMatchObject({ compare: mine.id });
  const { comparison, differs } = environments.comparisons;
  expect((await comparison(mine))?.files).toEqual([FILE]);
  expect(await differs(mine)).toBe(true);
  expect(await start()).toBeNull();
  expect(await comparison(mine)).toBeNull();
});

test("[보안] nobody else is given its addresses, nor has it let go of", async () => {
  const mine = await prepared("10.0.0.1");
  const theirs = await prepared("10.0.0.2");
  const { comparison, differs } = environments.comparisons;
  for (const of of [
    { ...theirs, id: mine.id },
    { ...mine, client: theirs.client },
    { ...mine, client: "no address" },
    { ...mine, token: mint("egressTraceId") },
    { ...mine, id: crypto.randomUUID() },
  ]) {
    const { id, token, client } = of;
    expect(await comparison({ id, token, client })).toBeNull();
    expect(await differs({ id, token, client })).toBe(false);
  }
  expect(await mine.start()).not.toBeNull();
  expect(await theirs.start()).not.toBeNull();
});
