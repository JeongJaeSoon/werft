import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { GITHUB_CEILING_DEFAULT } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, getTableColumns } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  makeFixtureRelease,
  releaseAgent,
  sessionPinColumns,
} from "../testing/spec-pins.ts";
import {
  claimRepositoryEnvironment,
  repositoryTurnInstructions,
} from "./repository-commands.ts";

let client: PGlite;
let db: Database;
const queries: string[] = [];
const id = crypto.randomUUID();
const scope = {
  session_id: id,
  attempt_id: "worker",
  turn_id: "1",
  lease_epoch: 1,
  execution_generation: 1,
  auth_revision: 0,
};
const secret = crypto.randomUUID();
const publicValue = crypto.randomUUID();

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, {
    schema,
    logger: {
      logQuery(query) {
        queries.push(query);
      },
    },
  });
  const agentReleaseId = await makeFixtureRelease(db);
  const { agentId, workspaceId } = await releaseAgent(db, agentReleaseId);
  await db
    .update(schema.agents)
    .set({ githubEnabled: true })
    .where(eq(schema.agents.id, agentId));
  await db.insert(schema.githubWorkspaceSettings).values({
    workspaceId,
    ceiling: GITHUB_CEILING_DEFAULT,
    repositoryCeiling: {
      repository_ids: ["web"],
      github_app_repositories: "listed",
    },
  });
  const url = "https://github.com/acme/web.git";
  await db.insert(schema.catalogRepositories).values({
    id: "web",
    owner: "acme",
    name: "web",
    url,
    branch: "main",
    source: "seed",
  });
  await db.insert(schema.sessions).values({
    id,
    ownerId: workspaceId,
    workspaceId,
    agentReleaseId,
    repositoryId: "web",
    repoUrl: url,
    branch: "main",
    leaseEpoch: 1,
    executionGeneration: 1,
    ...sessionPinColumns(),
  });
  await db.insert(schema.attempts).values({
    id: "worker",
    sessionId: id,
    executionId: "exec",
    state: "running",
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 0,
    leaseExpiresAt: new Date(Date.now() + 60000),
  });
  await db.insert(schema.turns).values({
    sessionId: id,
    attemptId: "worker",
    sequence: 1,
    status: "running",
    message: "person",
  });
  const connectionId = crypto.randomUUID();
  await db
    .insert(schema.apiConnections)
    .values({ id: connectionId, workspaceId, name: "demo" });
  await db.insert(schema.apiConnectionFields).values({
    connectionId,
    workspaceId,
    fieldNo: 1,
    envName: "ACCESS_TOKEN",
    placement: "bearer",
  });
  await db.insert(schema.repositoryConfigs).values({
    workspaceId,
    repositoryId: "web",
    branch: "main",
    checkedAt: new Date(),
    outcome: "ok",
    headCommit: "c1",
    goodCommit: "c1",
    goodAt: new Date(),
    goodConfig: {
      version: 1,
      tools: {},
      docker: false,
      env: { ACCESS_TOKEN: secret, STAGE: publicValue, PATH: "forbidden" },
      setup: [{ run: "prepare", when: ["session_start"] }],
      start: [{ run: "restart", when: ["resume"] }],
    },
  });
});

afterEach(async () => {
  await client.close();
});

test("only names cross the API connection boundary and history holds no commands or variable values", async () => {
  queries.length = 0;
  const response = await claimRepositoryEnvironment(db, scope, true, false);
  expect(response).toEqual({
    session_environment: [
      { name: "STAGE", value: publicValue, source: "repository_file" },
    ],
  });
  const line = await repositoryTurnInstructions(db, scope, 1);
  expect(line).toContain("prepare");
  expect(line).not.toContain("restart");
  expect(line).not.toContain(secret);
  expect(line).not.toContain(publicValue);
  expect(await repositoryTurnInstructions(db, scope, 1)).toEqual(line);
  const reads = queries.filter((q) => q.includes("api_connection_fields"));
  expect(reads.length).toBeGreaterThan(0);
  for (const query of reads)
    expect(query).toMatch(/^select "env_name" from "api_connection_fields"/);
  expect(queries.join("\n")).not.toMatch(/secret_values|api_connection_keys/);
  const commands = await db.select().from(schema.sessionRepositoryCommands);
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    repositoryId: "web",
    moment: "session_start",
    configCommit: "c1",
    outcome: null,
  });
  const events = await db.select().from(schema.events);
  expect(events).toHaveLength(1);
  expect(events[0]?.payload).toMatchObject({
    repository: "web",
    skipped: expect.arrayContaining(["secret_name", "reserved"]),
  });
  const stored = JSON.stringify([commands, events]);
  for (const text of [publicValue, secret, "prepare", "forbidden"])
    expect(stored).not.toContain(text);
  expect(
    Object.keys(getTableColumns(schema.sessionRepositoryCommands)).sort(),
  ).toEqual([
    "attemptId",
    "canReport",
    "configCommit",
    "configHash",
    "createdAt",
    "moment",
    "outcome",
    "reportedAt",
    "repositoryId",
    "sessionId",
    "turnId",
  ]);
  expect((await db.select().from(schema.turns))[0]?.message).toBe("person");
  await db.insert(schema.turns).values({
    sessionId: id,
    attemptId: "worker",
    sequence: 2,
    status: "queued",
    message: "again",
  });
  expect(await repositoryTurnInstructions(db, scope, 2)).toBeNull();
});

test("old workers receive only safe values in the prompt, and a stale fence gets neither", async () => {
  expect(await claimRepositoryEnvironment(db, scope, false, false)).toEqual({});
  const stale = { ...scope, auth_revision: 10 };
  expect(await claimRepositoryEnvironment(db, stale, true, true)).toEqual({});
  expect(await repositoryTurnInstructions(db, stale, 1)).toBeNull();
  const line = await repositoryTurnInstructions(db, scope, 1);
  expect(line).toContain(publicValue);
  expect(line).not.toContain(secret);
  expect(line).not.toContain("forbidden");
});
