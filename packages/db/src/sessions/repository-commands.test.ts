import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  BEFORE_INPUT_TURN_REASONS,
  GITHUB_CEILING_DEFAULT,
  isRecord,
} from "@werft-ai/contracts";
import {
  apiConnectionStandIn,
  apiConnectionStandInKey,
  createWerftMcpServer,
  environmentStopped,
  repositoryCommandsPart,
  SecretKey,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { testDatabaseUrl, withTempDatabase } from "@werft-ai/testkit/postgres";
import { eq, getTableColumns } from "drizzle-orm";
import { drizzle as postgres } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import {
  makeFixtureRelease,
  releaseAgent,
  sessionPinColumns,
} from "../testing/spec-pins.ts";
import {
  claimRepositoryEnvironment,
  commandHistory,
  createPostgresRepositoryCommandStore,
  finishRepositoryCommands,
  finishTurnRepositoryCommands,
  repositoryTurnInstructions,
  sessionStartCommands,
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
      logQuery(query, params) {
        queries.push(query, JSON.stringify(params));
      },
    },
  });
  await seed(db);
});

async function seed(db: Database) {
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
}

afterEach(async () => {
  await client.close();
});

test("the worker is told the start lines a resume runs again, and no other line", async () => {
  expect(await sessionStartCommands(db, id)).toEqual(["restart"]);
  expect(await sessionStartCommands(db, crypto.randomUUID())).toEqual([]);

  const [row] = await db.select().from(schema.repositoryConfigs);
  if (!row?.goodConfig) throw new Error("no config");
  await db.update(schema.repositoryConfigs).set({
    goodConfig: {
      ...row.goodConfig,
      start: [
        { run: "both", when: ["session_start", "resume"] },
        { run: "once", when: ["session_start"] },
        { run: "asked", when: "on_request" },
      ],
    },
  });
  expect(await sessionStartCommands(db, id)).toEqual(["both"]);
});

test("only names cross the API connection boundary and history holds no commands or variable values", async () => {
  queries.length = 0;
  const response = await claimRepositoryEnvironment(
    db,
    scope,
    true,
    false,
    null,
  );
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
    "reason",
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

test("a public-looking API connection name is excluded from claim and marked secret_name", async () => {
  await db.update(schema.apiConnectionFields).set({ envName: "API_BASE" });
  await db.update(schema.repositoryConfigs).set({
    goodConfig: {
      version: 1,
      tools: {},
      docker: false,
      env: { API_BASE: "https://example.invalid", STAGE: publicValue },
      setup: [{ run: "prepare", when: ["session_start"] }],
      start: [],
    },
  });
  expect(
    await claimRepositoryEnvironment(db, scope, true, false, null),
  ).toEqual({
    session_environment: [
      { name: "STAGE", value: publicValue, source: "repository_file" },
    ],
  });
  expect(await repositoryTurnInstructions(db, scope, 1)).toContain("prepare");
  const [event] = await db.select().from(schema.events);
  expect(event?.payload).toMatchObject({ skipped: ["secret_name"] });
});

test("only the session's own agent's and the workspace's connection names keep a repository value out", async () => {
  const [own] = await db.select().from(schema.sessions);
  const [fields] = await db.select().from(schema.apiConnectionFields);
  if (!own?.workspaceId || !fields) throw new Error("missing seed");
  const { workspaceId } = own;
  const mine = (await releaseAgent(db, own.agentReleaseId as string)).agentId;
  const theirs = (
    await releaseAgent(db, await makeFixtureRelease(db, { workspaceId }))
  ).agentId;
  const agentsOwn = async (agentId: string, envName: string) => {
    const connectionId = crypto.randomUUID();
    await db
      .insert(schema.apiConnections)
      .values({ id: connectionId, workspaceId, agentId, name: envName });
    await db.insert(schema.apiConnectionFields).values({
      connectionId,
      workspaceId,
      agentId,
      fieldNo: 1,
      envName,
      placement: "bearer",
    });
  };
  const given = async () => {
    const claim = await claimRepositoryEnvironment(
      db,
      scope,
      true,
      false,
      null,
    );
    return claim.session_environment?.map(({ name }) => name);
  };
  await agentsOwn(theirs, "STAGE");
  // Another workspace's connection of the same name takes nothing from this one.
  const elsewhere = await releaseAgent(
    db,
    await makeFixtureRelease(db, { workspaceId: crypto.randomUUID() }),
  );
  const elsewhereId = crypto.randomUUID();
  await db.insert(schema.apiConnections).values({
    id: elsewhereId,
    workspaceId: elsewhere.workspaceId,
    name: "STAGE",
  });
  await db.insert(schema.apiConnectionFields).values({
    connectionId: elsewhereId,
    workspaceId: elsewhere.workspaceId,
    fieldNo: 1,
    envName: "STAGE",
    placement: "bearer",
  });
  expect(await given()).toEqual(["STAGE"]);
  await agentsOwn(mine, "STAGE");
  expect(await given()).toBeUndefined();
});

test("old workers receive no values, only a note, and a stale fence gets neither", async () => {
  expect(
    await claimRepositoryEnvironment(db, scope, false, false, null),
  ).toEqual({});
  const stale = { ...scope, auth_revision: 10 };
  expect(await claimRepositoryEnvironment(db, stale, true, true, null)).toEqual(
    {},
  );
  expect(await repositoryTurnInstructions(db, stale, 1)).toBeNull();
  const line = await repositoryTurnInstructions(db, scope, 1);
  expect(line).toContain("after the session has moved to a new worker");
  expect(line).not.toContain(publicValue);
  expect(line).not.toContain(secret);
  expect(line).not.toContain("forbidden");
});

test("a workspace connection reaches the session as its stand-in once it has a key", async () => {
  const standInKey = await apiConnectionStandInKey(
    SecretKey.fromHex(randomBytes(32).toString("hex"), "test"),
  );
  await db.delete(schema.repositoryConfigs);
  // With GitHub on, the session has GitHub's own stand-ins too.
  await db.update(schema.agents).set({ githubEnabled: false });
  const [connection] = await db.select().from(schema.apiConnections);
  if (!connection) throw new Error("missing seed");
  const { id: connectionId, workspaceId } = connection;
  const claim = () =>
    claimRepositoryEnvironment(db, scope, true, true, standInKey);
  const standIn = {
    session_environment: [
      {
        name: "ACCESS_TOKEN",
        value: apiConnectionStandIn(
          standInKey,
          { sessionId: id, connectionId, fieldNo: 1 },
          { fakePrefix: "", fakeLength: null },
        ),
        source: "api_connection" as const,
      },
    ],
  };

  expect(await claim()).toEqual({});
  await db
    .insert(schema.apiConnectionKeys)
    .values({ connectionId, workspaceId, subject: "workspace" });
  expect(await claim()).toEqual(standIn);

  // A row stored before its name was blocked is not set in the session.
  for (const envName of ["EDITOR", "NPM_CONFIG_TOKEN"]) {
    await db.update(schema.apiConnectionFields).set({ envName });
    expect(await claim()).toEqual({});
  }
  await db.update(schema.apiConnectionFields).set({ envName: "ACCESS_TOKEN" });
  expect(await claim()).toEqual(standIn);

  // A workspace connection sends no agent's key.
  await db
    .update(schema.apiConnectionKeys)
    .set({ subject: `agent:${crypto.randomUUID()}` });
  expect(await claim()).toEqual({});
});

const grant = { sessionId: id, attemptId: scope.attempt_id };
const failure = { repository: "web", outcome: "failed" } as const;

async function closeTurn(
  status:
    | "completed"
    | "failed"
    | "interrupted"
    | "outcome_unknown" = "completed",
) {
  await db.transaction(async (tx) => {
    const now = new Date();
    const [ended] = await tx
      .update(schema.turns)
      .set({
        status,
        endedAt: now,
        outcomeUnknown: status === "outcome_unknown",
      })
      .where(eq(schema.turns.status, "running"))
      .returning({ id: schema.turns.id });
    if (!ended) throw new Error("missing turn");
    await finishRepositoryCommands(tx, slackSessionThreadNotices, {
      ...grant,
      turnId: ended.id,
      now,
    });
  });
}

async function deliver(sequence: number, canReport = true) {
  if (sequence > 1)
    await db.insert(schema.turns).values({
      sessionId: id,
      attemptId: grant.attemptId,
      sequence,
      status: "running",
      message: "again",
    });
  await claimRepositoryEnvironment(db, scope, true, canReport, null);
  return repositoryTurnInstructions(db, scope, sequence, "web");
}

test.each([
  ["refused", true],
  ["failed", false],
] as const)(
  "the agent's reason is kept, masked, only on a refusal (%s)",
  async (outcome, kept) => {
    await deliver(1);
    const value = crypto.randomUUID();
    const store = createPostgresRepositoryCommandStore(db);
    await store.record(grant, {
      repository: "web",
      outcome,
      reason: ` it wants token=${value} first `,
    });
    await closeTurn();
    const [result] = (await db.select().from(schema.events))
      .map((event) => event.payload as Record<string, unknown>)
      .filter((data) => data.subtype === "repository_command_result");
    expect(result?.reason).toBe(
      kept ? "it wants token=[REDACTED] first" : undefined,
    );
    const rows = await db.select().from(schema.sessionRepositoryCommands);
    expect(JSON.stringify([rows, result])).not.toContain(value);
  },
);

test("a new worker still gets the setup of a delivery whose turn was cut before it was judged", async () => {
  expect(await deliver(1)).toContain("prepare");
  // Cut and carried on: the turn ended with no judgment of its commands.
  await db
    .update(schema.turns)
    .set({ status: "completed", endedAt: new Date() });
  await db.update(schema.attempts).set({ endedAt: new Date(), state: "ended" });
  await db.update(schema.sessions).set({ checkpointRevision: 1 });
  await db.insert(schema.attempts).values({
    id: "next",
    sessionId: id,
    executionId: "exec-2",
    state: "running",
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 0,
    leaseExpiresAt: new Date(Date.now() + 60000),
  });
  await db.insert(schema.turns).values({
    sessionId: id,
    attemptId: "next",
    sequence: 2,
    status: "running",
    message: "go on",
  });
  const line = await repositoryTurnInstructions(
    db,
    { ...scope, attempt_id: "next" },
    2,
  );
  expect(line).toContain("prepare");
  expect(line).not.toContain("restart");
});

test("a turn whose input never reached the engine records no judgment", async () => {
  await deliver(1);
  const fence = {
    sessionId: id,
    attemptId: scope.attempt_id,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 0,
  } as Parameters<typeof finishTurnRepositoryCommands>[2];
  const [turn] = await db.select().from(schema.turns);
  const finish = (reason: string | null) =>
    finishTurnRepositoryCommands(db, slackSessionThreadNotices, fence, turn, {
      reason,
      now: new Date(),
    });
  const outcome = async () =>
    (await db.select().from(schema.sessionRepositoryCommands))[0]?.outcome;
  await finish(BEFORE_INPUT_TURN_REASONS[0] ?? null);
  expect(await outcome()).toBeNull();
  await finish(null);
  expect(await outcome()).toBe("no_result");
});

// An engine lists the server's tools once, before its first input.
test("a worker that reports results sees the tool before anything is delivered to it", async () => {
  const store = createPostgresRepositoryCommandStore(db);
  await claimRepositoryEnvironment(db, scope, true, true, null);
  expect(await store.available(grant)).toBe(true);
  expect(await store.record(grant, failure)).toBeNull();
});

test("an attempt that supports reporting cannot report a delivery that does not", async () => {
  const store = createPostgresRepositoryCommandStore(db);
  await deliver(1, false);
  await claimRepositoryEnvironment(db, scope, true, true, null);
  expect(
    (await db.select().from(schema.attempts))[0]?.reportsRepositoryCommands,
  ).toBe(true);
  expect(
    (await db.select().from(schema.sessionRepositoryCommands))[0]?.canReport,
  ).toBe(false);
  expect(await store.record(grant, failure)).toBeNull();
});

test("only the current delivery accepts a result and rejects extra fields without logging them", async () => {
  const store = createPostgresRepositoryCommandStore(db);
  expect(await store.available(grant)).toBe(false);
  expect(await deliver(1)).toContain("report_repository_commands");
  expect(await store.available(grant)).toBe(true);
  for (const stale of [
    { ...grant, attemptId: "old" },
    { ...grant, sessionId: crypto.randomUUID() },
  ]) {
    expect(await store.available(stale)).toBe(false);
    expect(await store.record(stale, failure)).toBeNull();
  }
  const sentinel = crypto.randomUUID();
  queries.length = 0;
  expect(
    await store.record(grant, { ...failure, repository: sentinel }),
  ).toBeNull();
  const errors: unknown[] = [];
  const handle = createWerftMcpServer({
    version: "test",
    parts: [repositoryCommandsPart(store)],
    onInternalError: (error) => errors.push(error),
  });
  const result = await handle(
    grant,
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "report_repository_commands",
        arguments: { ...failure, output: sentinel },
      },
    },
    "test",
  );
  expect(result?.result).toMatchObject({ isError: true });
  expect(await store.record(grant, { ...failure, outcome: "succeeded" })).toBe(
    "succeeded",
  );
  expect(await store.record(grant, failure)).toBe("succeeded");
  expect((await commandHistory(db, id, "web")).runs).toEqual([]);
  await closeTurn();
  expect(await store.record(grant, failure)).toBeNull();
  const events = await db.select().from(schema.events);
  const rows = await db.select().from(schema.sessionRepositoryCommands);
  expect(rows[0]?.outcome).toBe("succeeded");
  expect(events.map((e) => e.payload)).toContainEqual({
    type: "system",
    subtype: "repository_command_result",
    repository: "web",
    moment: "session_start",
    outcome: "succeeded",
  });
  expect(JSON.stringify([queries, events, rows, result, errors])).not.toContain(
    sentinel,
  );
  await deliver(2);
  await db.update(schema.sessions).set({ authRevision: 1 });
  expect(await store.record(grant, failure)).toBeNull();
  expect(
    await db
      .select()
      .from(schema.sessionRepositoryCommands)
      .where(eq(schema.sessionRepositoryCommands.outcome, "succeeded")),
  ).toHaveLength(1);
});

test("legacy silence never counts, and a new worker's three missing reports stop only web", async () => {
  const store = createPostgresRepositoryCommandStore(db);
  for (let n = 1; n <= 6; n++) {
    expect(await deliver(n, n > 3)).toContain("prepare");
    expect(await store.available(grant)).toBe(n > 3);
    await closeTurn();
    expect((await commandHistory(db, id, "web")).runs).toHaveLength(
      Math.max(0, n - 3),
    );
  }
  const rows = await db.select().from(schema.sessionRepositoryCommands);
  expect(rows.every((row) => row.outcome === "no_result")).toBe(true);
  expect(await deliver(7)).not.toContain("prepare");
  expect((await commandHistory(db, id, "api")).runs).toEqual([]);
  expect(await db.select().from(schema.slackOutbox)).toEqual([]);
});

test.each([
  ["completed", false, 1],
  ["failed", false, 0],
  ["interrupted", false, 0],
  ["outcome_unknown", false, 0],
  ["completed", true, 1],
  ["failed", true, 1],
  ["interrupted", true, 1],
] as const)(
  "a turn that ended %s, failure reported %p, counts %p",
  async (status, reported, counted) => {
    const store = createPostgresRepositoryCommandStore(db);
    await deliver(1);
    if (reported) await store.record(grant, failure);
    await closeTurn(status);
    expect((await commandHistory(db, id, "web")).runs).toHaveLength(counted);
    expect((await commandHistory(db, id, "web")).handedOver).toBe(
      counted === 1,
    );
  },
);

test("an uncounted turn neither adds to the count nor starts it over", async () => {
  let sequence = 0;
  for (const status of [
    "completed",
    "completed",
    "failed",
    "interrupted",
  ] as const) {
    expect(await deliver(++sequence)).toContain("prepare");
    await closeTurn(status);
  }
  const stops = async () =>
    (await db.select().from(schema.events)).filter(
      (e) =>
        (e.payload as { subtype?: string }).subtype ===
        "repository_commands_stopped",
    ).length;
  expect(await stops()).toBe(0);
  expect(await deliver(++sequence)).toContain("prepare");
  await closeTurn();
  expect(await stops()).toBe(1);
  // The stop was told once, and a later uncounted turn does not tell it again.
  expect(await deliver(++sequence)).not.toContain("prepare");
});

test("a delivery with nothing due expects no result and counts none", async () => {
  await db.update(schema.repositoryConfigs).set({
    goodConfig: {
      version: 1,
      tools: {},
      docker: false,
      env: {},
      setup: [],
      start: [{ run: "serve", when: "on_request" }],
    },
  });
  const store = createPostgresRepositoryCommandStore(db);
  for (let n = 1; n <= 4; n++) {
    expect(await deliver(n)).toContain("serve");
    expect(await store.record(grant, failure)).toBeNull();
    await closeTurn();
  }
  expect((await commandHistory(db, id, "web")).runs).toEqual([]);
  expect((await commandHistory(db, id, "web")).handedOver).toBe(true);
  expect(
    (await db.select().from(schema.events)).map(
      (e) => (e.payload as { subtype?: string }).subtype,
    ),
  ).toEqual(Array(4).fill("repository_commands"));
});

test("a success, a new reason or edited commands restart the count and a thread hears only the first stop", async () => {
  const [session] = await db.select().from(schema.sessions);
  const releaseId = session?.agentReleaseId;
  if (!releaseId) throw new Error("missing release");
  const { agentId, workspaceId } = await releaseAgent(db, releaseId);
  const installationId = crypto.randomUUID();
  const surfaceBindingId = crypto.randomUUID();
  await db.insert(schema.slackApps).values({
    id: crypto.randomUUID(),
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId: "A123",
    clientId: "1.123",
    redirectUrl: "https://example.invalid/slack",
  });
  await db
    .insert(schema.slackInstallations)
    .values({ id: installationId, workspaceId, appId: "A123", teamId: "T123" });
  await db.insert(schema.surfaceBindings).values({
    id: surfaceBindingId,
    workspaceId,
    agentId,
    surface: "slack",
    installationId,
    externalSurfaceId: "C123",
    surfaceKind: "public_channel",
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
  });
  await db.insert(schema.sessionLinks).values({
    id: crypto.randomUUID(),
    workspaceId,
    ownerId: workspaceId,
    sessionId: id,
    installationId,
    surfaceBindingId,
    surfaceRef: "slack:T123:C123:1.0",
    channelId: "C123",
    threadId: "1.0",
    openedByTs: "1.0",
    agentId,
    releaseId,
    reportMode: "per_step",
  });
  const store = createPostgresRepositoryCommandStore(db);
  let sequence = 0;
  for (const outcome of [
    "failed",
    "failed",
    "succeeded",
    "failed",
    "failed",
    // Silence is another reason, so the count starts over at one.
    null,
    "failed",
    // A refusal is no failed command: it neither counts nor starts over.
    "refused",
    "failed",
    "failed",
  ] as const) {
    expect(await deliver(++sequence)).toContain("prepare");
    if (outcome !== null)
      expect(await store.record(grant, { repository: "web", outcome })).toBe(
        outcome,
      );
    await closeTurn();
  }
  const { runs } = await commandHistory(db, id, "web");
  expect(environmentStopped(runs, runs[0]?.environmentHash ?? "")).toBe(true);
  expect(await deliver(++sequence)).not.toContain("prepare");
  await closeTurn();
  const [memory] = await db.select().from(schema.repositoryConfigs);
  if (!memory?.goodConfig) throw new Error("missing config");
  await db.update(schema.repositoryConfigs).set({
    goodConfig: {
      ...memory.goodConfig,
      setup: [{ run: "changed", when: ["session_start"] }],
    },
  });
  // The old stop is still the last thing counted, and is not told again.
  expect(await deliver(++sequence)).toContain("changed");
  await closeTurn("interrupted");
  for (let i = 0; i < 3; i++) {
    expect(await deliver(++sequence)).toContain("changed");
    expect(await store.record(grant, failure)).toBe("failed");
    await closeTurn();
  }
  const events = (await db.select().from(schema.events))
    .map((e) => e.payload)
    .filter(isRecord);
  expect(
    events.filter((e) => e.subtype === "repository_commands_stopped"),
  ).toEqual([
    {
      type: "system",
      subtype: "repository_commands_stopped",
      repository: "web",
      reason: "command_failed",
    },
  ]);
  expect(events.filter((e) => e.outcome === "command_failed")).toHaveLength(10);
  const outbox = await db.select().from(schema.slackOutbox);
  expect(outbox).toHaveLength(1);
  expect(outbox[0]).toMatchObject({
    threadTs: "1.0",
    dedupeKey: `repository-stop:${id}:web`,
  });
  expect(JSON.stringify(outbox[0]?.body)).toContain("web");
});

test.skipIf(!testDatabaseUrl())(
  "PostgreSQL serializes competing reports and returns the same outcome to both",
  async () => {
    await withTempDatabase(async ({ url }) => {
      const pool = new Pool({ connectionString: url });
      try {
        const pg = postgres(pool, { schema });
        await seed(pg);
        await claimRepositoryEnvironment(pg, scope, true, true, null);
        await repositoryTurnInstructions(pg, scope, 1);
        const store = createPostgresRepositoryCommandStore(pg);
        const outcomes = await Promise.all([
          store.record(grant, failure),
          store.record(grant, { ...failure, outcome: "refused" }),
        ]);
        expect(["failed", "refused"]).toContain(outcomes[0] ?? "");
        expect(outcomes[0]).toBe(outcomes[1]);
        expect(
          await pg.select().from(schema.sessionRepositoryCommands),
        ).toMatchObject([
          { outcome: outcomes[0] === "failed" ? "command_failed" : "refused" },
        ]);
      } finally {
        await pool.end();
      }
    });
  },
  60000,
);
