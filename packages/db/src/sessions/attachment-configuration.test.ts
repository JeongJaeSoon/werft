import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { GITHUB_CEILING_DEFAULT, type WerftConfig } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  makeFixtureRelease,
  releaseAgent,
  sessionPinColumns,
} from "../testing/spec-pins.ts";
import { attachmentConfigurationDelivery } from "./attachment-configuration.ts";
import { createPostgresRepositoryAttachments } from "./repository-attachments.ts";
import {
  attachedRepositoryEnvironment,
  claimRepositoryEnvironment,
  repositoryTurnInstructions,
} from "./repository-commands.ts";

let client: PGlite;
let db: Database;
let workspaceId: string;
let receiptId: string;
const sessionId = crypto.randomUUID();
const attemptId = "worker";
const repositoryId = "docs";
const ids = ["web", "api", repositoryId];
const fence = {
  sessionId,
  attemptId,
  leaseEpoch: 1,
  executionGeneration: 1,
  authRevision: 0,
};
const unique = crypto.randomUUID();
const hidden = crypto.randomUUID();
function config(id: string): WerftConfig {
  return {
    version: 1,
    tools: { node: id === "docs" ? "22" : "20" },
    docker: id === "docs",
    env:
      id === "docs"
        ? { MODE: unique, EXTRA: "attached", PATH: hidden }
        : { MODE: "original" },
    setup: [
      { run: `prepare-${id}`, when: ["session_start"] },
      { run: `manual-${id}`, when: "on_request" },
    ],
    start: [{ run: `resume-${id}`, when: ["resume"] }],
  };
}
beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  const agentReleaseId = await makeFixtureRelease(db, {
    policyPins: {
      github: {
        repositories: ids,
        features: {
          workflows: false,
          actions: false,
          checks: false,
          issues: false,
          review: false,
        },
        actions_allow: [],
      },
    },
  });
  const release = await releaseAgent(db, agentReleaseId);
  workspaceId = release.workspaceId;
  await db.update(schema.agents).set({ githubEnabled: true });
  await db.insert(schema.githubWorkspaceSettings).values({
    workspaceId,
    ceiling: GITHUB_CEILING_DEFAULT,
    repositoryCeiling: {
      repository_ids: ids,
      github_app_repositories: "listed",
    },
  });
  for (const id of ids) {
    await db.insert(schema.catalogRepositories).values({
      id,
      owner: "acme",
      name: id,
      url: `https://github.com/acme/${id}.git`,
      branch: "main",
      source: "seed",
    });
    await db.insert(schema.repositoryConfigs).values({
      workspaceId,
      repositoryId: id,
      branch: "main",
      checkedAt: new Date(),
      outcome: "ok",
      headCommit: "c1",
      goodCommit: "c1",
      goodAt: new Date(),
      goodConfig: config(id),
    });
  }
  await db.insert(schema.sessions).values({
    id: sessionId,
    workspaceId,
    ownerId: workspaceId,
    agentReleaseId,
    repositoryId: "web",
    attachedRepositoryIds: ["api"],
    repoUrl: "https://github.com/acme/web.git",
    branch: "main",
    leaseEpoch: 1,
    executionGeneration: 1,
    ...sessionPinColumns(),
  });
  await db.insert(schema.attempts).values({
    id: attemptId,
    sessionId,
    executionId: "exec",
    state: "running",
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 0,
    acceptsSessionEnvironment: true,
    leaseExpiresAt: new Date(Date.now() + 60000),
  });
  await db.insert(schema.turns).values({
    sessionId,
    attemptId,
    sequence: 1,
    status: "running",
    message: "person",
  });
  const store = createPostgresRepositoryAttachments(db);
  const attached = await store.request({
    sessionId,
    attemptId,
    ownerId: workspaceId,
    repositoryId,
    branch: "main",
    actor: {
      principal: { kind: "user", id: "user" },
      actor_user_id: "user",
      agent_id: null,
    },
    requestId: crypto.randomUUID(),
    result: { repository_id: repositoryId },
  });
  if (attached.outcome !== "requested")
    throw new Error("expected a new request");
  receiptId = attached.row.receiptId;
  expect(
    await store.settle(fence, [
      {
        repository_id: repositoryId,
        receipt_id: receiptId,
        status: "attached",
        commit: "c".repeat(40),
      },
    ]),
  ).toEqual({ outcome: "ok" });
});
afterEach(async () => {
  await client.close();
});

test("only the newly attached repository receives commands and scoped values, with a single replayable delivery", async () => {
  const deliver = attachmentConfigurationDelivery(db);
  const input = { sessionId, attemptId, repositoryId, receiptId };
  const seen: string[] = [];
  const refresh = async (key: { repositoryId: string }) => {
    seen.push(key.repositoryId);
    return "ok" as const;
  };
  const first = await deliver(input, refresh);
  for (const text of [
    "prepare-docs",
    "manual-docs",
    unique,
    "EXTRA",
    "cannot provide",
    "earlier repository",
  ])
    expect(first).toContain(text);
  for (const text of [
    "prepare-web",
    "prepare-api",
    "resume-docs",
    "original",
    hidden,
  ])
    expect(first).not.toContain(text);
  expect(await deliver(input, refresh)).toBe(first);
  expect(seen).toEqual(["docs"]);
  expect(await db.select().from(schema.sessionRepositoryCommands)).toHaveLength(
    1,
  );
  await db
    .update(schema.sessionRepositoryCommands)
    .set({ outcome: "succeeded", reportedAt: new Date() });
  expect(await deliver(input, refresh)).toBeNull();
  expect(seen).toEqual(["docs"]);
  const events = await db.select().from(schema.events);
  expect(events.map((row) => row.payload)).toContainEqual({
    type: "system",
    subtype: "repository_attachment_config",
    repository: "docs",
    outcome: "ok",
    commit: "c1",
  });
  const stored = JSON.stringify([
    events,
    await db.select().from(schema.receipts),
  ]);
  for (const text of ["prepare-docs", unique, hidden])
    expect(stored).not.toContain(text);
});

test("an older worker is told to wait for the attached repository's values", async () => {
  await db.update(schema.attempts).set({ acceptsSessionEnvironment: false });
  const answer = await attachmentConfigurationDelivery(db)(
    { sessionId, attemptId, repositoryId, receiptId },
    async () => "ok",
  );
  expect(answer).toContain("after the session has moved to a new worker");
  expect(answer).toContain("prepare-docs");
  expect(answer).not.toContain(unique);
});

test("a worker that sets the values is told their names, and fetches them under its fence", async () => {
  const scope = {
    session_id: sessionId,
    attempt_id: attemptId,
    lease_epoch: 1,
    execution_generation: 1,
    auth_revision: 0,
  };
  await claimRepositoryEnvironment(db, scope, true, true, null, true);
  const answer = await attachmentConfigurationDelivery(db)(
    { sessionId, attemptId, repositoryId, receiptId },
    async () => "ok",
  );
  expect(answer).toContain("prepare-docs");
  expect(answer).toContain('while a branch of "docs" is checked out');
  expect(answer).toContain('["MODE","EXTRA"]');
  for (const text of [unique, "attached", hidden])
    expect(answer).not.toContain(text);

  // The claim's own repositories are not listed: their values are set already.
  expect(await attachedRepositoryEnvironment(db, fence)).toEqual([
    {
      repository_id: "docs",
      commit: "c".repeat(40),
      env: { MODE: unique, EXTRA: "attached" },
    },
  ]);
  for (const stale of [
    { attemptId: "other" },
    { leaseEpoch: 2 },
    { executionGeneration: 2 },
    { authRevision: 1 },
  ])
    expect(
      await attachedRepositoryEnvironment(db, { ...fence, ...stale }),
    ).toEqual([]);
});

test("a connection's variable name is not set from an attached repository's file", async () => {
  const connectionId = crypto.randomUUID();
  await db
    .insert(schema.apiConnections)
    .values({ id: connectionId, workspaceId, name: "demo" });
  await db.insert(schema.apiConnectionFields).values({
    connectionId,
    workspaceId,
    fieldNo: 1,
    envName: "EXTRA",
    placement: "bearer",
  });
  const [attached] = await attachedRepositoryEnvironment(db, fence);
  expect(attached?.env).toEqual({ MODE: unique });
});

test("each attached repository keeps its own value of a name they share, and one without a file is listed bare", async () => {
  for (const [id, commit] of [
    ["api", "a".repeat(40)],
    ["bare", "b".repeat(40)],
  ] as const) {
    await db.insert(schema.sessionRepositoryAttachments).values({
      sessionId,
      repositoryId: id,
      attemptId,
      branch: "main",
      status: "attached",
      gitCommit: commit,
      receiptId,
      settledAt: new Date(),
    });
  }
  expect(await attachedRepositoryEnvironment(db, fence)).toEqual([
    {
      repository_id: "docs",
      commit: "c".repeat(40),
      env: { MODE: unique, EXTRA: "attached" },
    },
    {
      repository_id: "api",
      commit: "a".repeat(40),
      env: { MODE: "original" },
    },
    { repository_id: "bare", commit: "b".repeat(40), env: {} },
  ]);
});

test("a repository revoked, attached by an earlier attempt, or asked for between turns gives no value", async () => {
  await db.update(schema.agents).set({ githubEnabled: false });
  expect(await attachedRepositoryEnvironment(db, fence)).toEqual([
    { repository_id: "docs", commit: "c".repeat(40), env: {} },
  ]);
  await db.update(schema.agents).set({ githubEnabled: true });
  await db
    .update(schema.sessionRepositoryAttachments)
    .set({ attemptId: "earlier" });
  expect(await attachedRepositoryEnvironment(db, fence)).toEqual([]);
  await db.update(schema.sessionRepositoryAttachments).set({ attemptId });
  await db
    .update(schema.turns)
    .set({ status: "completed", endedAt: new Date() });
  expect(await attachedRepositoryEnvironment(db, fence)).toEqual([]);
});

test("the next worker inherits the new values and resumes the attached repository", async () => {
  const deliver = attachmentConfigurationDelivery(db);
  const first = await deliver(
    { sessionId, attemptId, repositoryId, receiptId },
    async () => "unreachable",
  );
  expect(first).toContain("last valid configuration");
  expect(first).toContain("prepare-docs");
  // The commands ran: only a judged delivery is resumed from.
  await db
    .update(schema.sessionRepositoryCommands)
    .set({ outcome: "succeeded", reportedAt: new Date() });
  await db
    .update(schema.turns)
    .set({ status: "completed", endedAt: new Date() });
  await db
    .update(schema.attempts)
    .set({ endedAt: new Date(), state: "completed" });
  await db
    .update(schema.sessions)
    .set({ leaseEpoch: 2, executionGeneration: 2, checkpointRevision: 1 });
  await db.insert(schema.attempts).values({
    id: "new",
    sessionId,
    executionId: "exec2",
    state: "running",
    leaseEpoch: 2,
    executionGeneration: 2,
    authRevision: 0,
    leaseExpiresAt: new Date(Date.now() + 60000),
  });
  await db.insert(schema.turns).values({
    sessionId,
    attemptId: "new",
    sequence: 2,
    status: "running",
    message: "next",
  });
  const scope = {
    session_id: sessionId,
    attempt_id: "new",
    turn_id: "2",
    lease_epoch: 2,
    execution_generation: 2,
    auth_revision: 0,
  };
  expect(await claimRepositoryEnvironment(db, scope, true, true, null)).toEqual(
    {
      session_environment: [
        { name: "MODE", value: "original", source: "repository_file" },
        { name: "EXTRA", value: "attached", source: "repository_file" },
      ],
    },
  );
  const instructions = await repositoryTurnInstructions(db, scope, 2);
  expect(instructions).toContain("resume-docs");
  expect(instructions).not.toContain("prepare-docs");
});

test("a revoked repository receives no commands even if the read succeeded", async () => {
  const deliver = attachmentConfigurationDelivery(db);
  const input = { sessionId, attemptId, repositoryId, receiptId };
  expect(
    await deliver(input, async () => {
      await db.update(schema.agents).set({ githubEnabled: false });
      return "ok";
    }),
  ).toBeNull();
  expect(await db.select().from(schema.sessionRepositoryCommands)).toHaveLength(
    0,
  );
});

test("a different receipt or a turn that ended during the read receives nothing", async () => {
  const deliver = attachmentConfigurationDelivery(db);
  const input = { sessionId, attemptId, repositoryId, receiptId };
  expect(
    await deliver({ ...input, receiptId: crypto.randomUUID() }, async () => {
      throw new Error("wrong receipt");
    }),
  ).toBeNull();
  expect(
    await deliver(input, async () => {
      await db
        .update(schema.turns)
        .set({ endedAt: new Date(), status: "completed" })
        .where(eq(schema.turns.sessionId, sessionId));
      return "ok";
    }),
  ).toBeNull();
  expect(await db.select().from(schema.sessionRepositoryCommands)).toHaveLength(
    0,
  );
});
