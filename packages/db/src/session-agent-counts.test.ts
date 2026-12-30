import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite, Transaction } from "@electric-sql/pglite";
import type {
  CountSessionsQuery,
  SessionShareScope,
} from "@werft-ai/contracts";
import {
  countSessionsResponseSchema,
  TURN_WORKER_OWNERSHIP_LOST_REASON,
} from "@werft-ai/contracts";
import type { SessionViewer } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { agentSummaries } from "./agents/agent-summaries.ts";
import {
  createPostgresSessionFleet,
  createPostgresSessionReader,
  createPostgresTimelineStore,
  createPostgresUsageReader,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agentReleases,
  agents,
  agentUsage,
  attempts,
  executions,
  memberTeams,
  pendingRequests,
  sessionShares,
  sessionShareTargets,
  sessions,
  turns,
} from "./schema.ts";
import { idOf, joinTeam, person } from "./testing/people.ts";
import { seedSessionCleanup } from "./testing/session-cleanups.ts";
import { makeFixtureRelease, sessionPinColumns } from "./testing/spec-pins.ts";

const ws = randomUUID();
let client: PGlite;
let db: Database;
let member: string;
let colleague: string;
let inBothTeams: string;
const [ours, theirs] = [randomUUID(), randomUUID()];
const known = { id: "", releaseId: "", name: "known agent" };
const secrets = [
  { id: "", releaseId: "", name: `secret-${randomUUID()}` },
  { id: "", releaseId: "", name: `secret-${randomUUID()}` },
];

async function agentOf(teamId: string, agent: typeof known) {
  agent.releaseId = await makeFixtureRelease(db, { workspaceId: ws });
  const [release] = await db
    .select({ id: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, agent.releaseId));
  if (!release) throw new Error("no agent for the release");
  agent.id = release.id;
  await db
    .update(agents)
    .set({ managingTeamId: teamId, name: agent.name })
    .where(eq(agents.id, agent.id));
}

async function session(
  status: "running" | "idle" | "failed",
  releaseId: string | undefined,
  scope: SessionShareScope = "workspace",
  by = colleague,
) {
  const id = randomUUID();
  await db.insert(sessions).values({
    id,
    ownerId: ws,
    workspaceId: ws,
    repoUrl: "https://example.invalid/app.git",
    branch: "main",
    createdByUserId: by,
    status,
    ...(releaseId === undefined
      ? {}
      : { agentReleaseId: releaseId, ...sessionPinColumns() }),
  });
  await db
    .insert(sessionShares)
    .values({ sessionId: id, ownerId: ws, workspaceId: ws, scope });
  return id;
}

/** The session's one turn, a worker's lost lease having ended it. */
const cutOff = (sessionId: string) =>
  db.insert(turns).values({
    message: "go",
    sequence: 1,
    sessionId,
    status: "failed",
    terminalReason: TURN_WORKER_OWNERSHIP_LOST_REASON,
  });

/** The session waits for an answer to a question it was parked on. */
async function asking(sessionId: string) {
  const [turn] = await db
    .insert(turns)
    .values({ message: "go", sequence: 1, sessionId, status: "queued" })
    .returning({ id: turns.id });
  if (!turn) throw new Error("no turn");
  const [executionId, attemptId] = [randomUUID(), randomUUID()];
  await db.insert(executions).values({
    id: executionId,
    sessionId,
    backend: "local_docker",
    generation: 1,
    desiredState: "stopped",
    observedState: "stopped",
  });
  await db.insert(attempts).values({
    id: attemptId,
    sessionId,
    executionId,
    leaseEpoch: 0,
    executionGeneration: 0,
    authRevision: 0,
    state: "exited",
    leaseExpiresAt: new Date(0),
  });
  await db.insert(pendingRequests).values({
    requestId: randomUUID(),
    sessionId,
    turnId: turn.id,
    attemptId,
    kind: "question",
    payload: {},
    inputHash: "h",
    parkedAt: new Date(),
    expiresAt: sql`now() + interval '1 day'`,
  });
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await makeFixtureRelease(db, { workspaceId: ws });
  await db.insert(memberTeams).values([
    { id: ours, workspaceId: ws, name: "Ours" },
    { id: theirs, workspaceId: ws, name: "Theirs" },
  ]);
  const manager = await person(db, ws, "owner");
  const mine = await person(db, ws, "member");
  await joinTeam(db, manager, ours, manager);
  await joinTeam(db, manager, theirs, manager);
  await joinTeam(db, manager, ours, mine);
  member = idOf(mine);
  const both = await person(db, ws, "member");
  for (const team of [ours, theirs]) await joinTeam(db, manager, team, both);
  inBothTeams = idOf(both);
  colleague = idOf(await person(db, ws, "member"));
  await agentOf(ours, known);
  for (const secret of secrets) {
    await agentOf(theirs, secret);
    await db
      .insert(agentUsage)
      .values({ agentId: secret.id, workspaceId: ws, scope: "private" });
  }

  await session("running", known.releaseId);
  await session("idle", known.releaseId);
  await session("idle", known.releaseId);
  // Ended: in the counts, in no agent's row.
  await session("failed", known.releaseId);
  // Started by the member before the agents went to a team they are not in.
  await session("running", secrets[0]?.releaseId, "private", member);
  await session("running", secrets[1]?.releaseId, "private", member);
  await session("idle", secrets[1]?.releaseId, "private", member);
  await session("idle", undefined);
  // Nobody but its maker sees it, so it is in no figure at all.
  await session("running", known.releaseId, "private");
}, 60_000);

afterAll(() => client.close());

const viewerOf = (userId: string): SessionViewer => ({
  userId,
  apiKeyId: null,
  agentIds: [],
  privateChannels: [],
});
const count = async (userId: string, query: CountSessionsQuery) =>
  countSessionsResponseSchema.parse(
    await createPostgresSessionReader(db).countSessions(
      ws,
      query,
      viewerOf(userId),
    ),
  );

test("the agents a member may not see stand in one row, and no part of the answer names them", async () => {
  const read = await count(member, { by: "agent" });
  expect(read.agents).toEqual([
    {
      agent: { id: known.id, name: known.name },
      agent_hidden: false,
      sessions: { running: 1, needs_input: 0, idle: 2 },
    },
    {
      agent: null,
      agent_hidden: false,
      sessions: { running: 0, needs_input: 0, idle: 1 },
    },
    {
      agent: null,
      agent_hidden: true,
      sessions: { running: 2, needs_input: 0, idle: 1 },
    },
  ]);
  const sent = JSON.stringify(read);
  for (const { id, name, releaseId } of secrets) {
    expect(sent).not.toContain(id);
    expect(sent).not.toContain(name);
    expect(sent).not.toContain(releaseId);
  }
});

test.each([
  ["a member", () => member],
  ["a colleague", () => colleague],
])(
  "the rows add up to the counts for %s, whatever the filter",
  async (_, userId) => {
    for (const filter of [
      {},
      { status: "idle" },
      { relation: "started" },
      { agent_id: known.id },
      // Naming a hidden agent finds none of its sessions.
      { agent_id: secrets[0]?.id },
    ] as CountSessionsQuery[]) {
      const { agents = [], counts } = await count(userId(), {
        ...filter,
        by: "agent",
      });
      for (const status of ["running", "needs_input", "idle"] as const)
        expect(
          agents.reduce((sum, row) => sum + row.sessions[status], 0),
          `${JSON.stringify(filter)} ${status}`,
        ).toBe(counts[status]);
      expect(await count(userId(), filter)).toEqual({
        counts,
        total: Object.entries(counts).reduce(
          (sum, [status, n]) => sum + (status === "cut_off" ? 0 : n),
          0,
        ),
      });
    }
  },
);

test("naming a hidden agent gives no row", async () => {
  expect(
    (await count(member, { agent_id: secrets[0]?.id, by: "agent" })).agents,
  ).toEqual([]);
});

test("the counts, the fleet's figures and the timeline are read with JIT off, and the connection they ran on keeps its own setting", async () => {
  const settingOf = async (on: Pick<PGlite, "query">) =>
    (await on.query<{ jit: string }>("SHOW jit")).rows[0]?.jit;
  const readWith: (string | undefined)[] = [];
  // Asked on the transaction itself just before each read is.
  const watched = new Proxy(client, {
    get(target, key) {
      if (key !== "transaction") {
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      }
      return (run: (tx: Transaction) => Promise<unknown>) =>
        target.transaction((tx) =>
          run({
            ...tx,
            query: async (text, params, options) => {
              if (/^\s*(select|with)\b/i.test(text))
                readWith.push(await settingOf(tx));
              return tx.query(text, params, options);
            },
          }),
        );
    },
  });
  await client.exec("SET jit = on");
  const through = drizzle(watched, { schema }) as unknown as Database;
  const viewer = viewerOf(member);
  await createPostgresSessionReader(through).countSessions(
    ws,
    { by: "agent" },
    viewer,
  );
  expect(readWith.splice(0)).toEqual(["off", "off", "off"]);
  const fleet = createPostgresSessionFleet(through);
  await fleet.costOf(ws, {}, viewer);
  expect(readWith.splice(0)).toEqual(["off"]);
  await fleet.agentFleet(ws, [known.id], viewer);
  expect(readWith.splice(0)).toEqual(["off", "off", "off", "off"]);
  // The live counts and the parked ones; the small reads beside them stay out.
  await agentSummaries(through, ws, [known.id], viewer);
  expect(readWith.splice(0)).toEqual(["off", "off"]);
  await createPostgresTimelineStore(through).sessionEvents({
    workspaceId: ws,
    since: new Date(0).toISOString(),
    until: new Date().toISOString(),
    agentId: null,
    outcome: null,
    cursor: undefined,
    limit: 50,
    viewer,
  });
  expect(readWith).toEqual(["off"]);
  expect(await settingOf(client)).toBe("on");
});

/** The list a figure opens, read to its end. */
async function listed(
  userId: string,
  status: "running" | "needs_input" | "idle",
) {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await createPostgresSessionReader(db).listSessions(
      ws,
      { status, limit: 2, ...(cursor === undefined ? {} : { cursor }) },
      viewerOf(userId),
    );
    ids.push(...page.items.map(({ id }) => id));
    cursor = page.next_cursor ?? undefined;
  } while (cursor !== undefined);
  return ids;
}

test("each figure is the length of the list it opens, for readers of different rights, with sessions hidden, cleaned up, cut off and waiting", async () => {
  const installed = async () =>
    (
      await createPostgresUsageReader(db).installationUsage({
        costUsd: Number.POSITIVE_INFINITY,
        tokens: null,
      })
    ).sessions;
  const before = await installed();
  const [hidden] = secrets;
  const lost = [
    await session("idle", known.releaseId),
    await session("idle", hidden?.releaseId, "private", member),
  ];
  for (const id of lost) await cutOff(id);
  const waiting = [
    await session("running", known.releaseId),
    await session("running", hidden?.releaseId, "private", member),
  ];
  for (const id of waiting) await asking(id);
  const cleaned = [
    await session("idle", known.releaseId),
    await session("idle", hidden?.releaseId, "private", member),
    await session("running", known.releaseId),
  ];
  for (const sessionId of cleaned)
    await seedSessionCleanup(db, {
      sessionId,
      workspaceId: ws,
      state: "deleted",
    });

  const figures = async (userId: string) => {
    const { counts, agents = [] } = await count(userId, { by: "agent" });
    const lists: Record<string, number> = {};
    for (const status of ["running", "needs_input", "idle"] as const) {
      const ids = await listed(userId, status);
      expect(new Set(ids).size, status).toBe(ids.length);
      for (const id of cleaned) expect(ids).not.toContain(id);
      expect(ids.length, status).toBe(counts[status]);
      expect(
        agents.reduce((sum, row) => sum + row.sessions[status], 0),
        status,
      ).toBe(ids.length);
      lists[status] = ids.length;
    }
    const card = (
      await agentSummaries(db, ws, [known.id], viewerOf(userId))
    ).get(known.id);
    const row = agents.find(({ agent }) => agent?.id === known.id)?.sessions;
    // Outside the team that manages the agent there is no card at all.
    expect([card?.running_count, card?.needs_input_count]).toEqual(
      userId === colleague
        ? [undefined, undefined]
        : [row?.running, row?.needs_input],
    );
    return lists;
  };
  expect(await listed(member, "idle")).toEqual(expect.arrayContaining(lost));
  expect(await figures(member)).toEqual({
    running: 3,
    needs_input: 2,
    idle: 6,
  });
  // Outside the team that manages the known agent, and of the hidden ones.
  expect(await figures(colleague)).not.toEqual(await figures(member));

  // The installation's own figures take the same sessions for idle.
  const after = await installed();
  expect(after.counted.idle - before.counted.idle).toBe(lost.length);
  expect(after.needsInput - before.needsInput).toBe(waiting.length);
  expect(after.running).toBe(before.running);

  // Let in several ways at once: each session still counts once.
  const unshared = await figures(inBothTeams);
  const target = { workspaceId: ws, addedBy: colleague };
  for (const release of [known.releaseId, hidden?.releaseId]) {
    // Made by them and inside its agent.
    await session("idle", release, "workspace", inBothTeams);
    // Made by them and naming them.
    const named = await session("idle", release, "people", inBothTeams);
    // Shared with both their teams.
    const teamed = await session("idle", release, "team");
    await db.insert(sessionShareTargets).values([
      { ...target, id: randomUUID(), sessionId: named, userId: inBothTeams },
      { ...target, id: randomUUID(), sessionId: teamed, teamId: ours },
      { ...target, id: randomUUID(), sessionId: teamed, teamId: theirs },
    ]);
  }
  expect(await figures(inBothTeams)).toEqual({
    ...unshared,
    idle: Number(unshared.idle) + 6,
  });
});
