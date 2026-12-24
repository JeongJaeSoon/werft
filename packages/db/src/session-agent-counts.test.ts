import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { CountSessionsQuery } from "@werft-ai/contracts";
import { countSessionsResponseSchema } from "@werft-ai/contracts";
import type { SessionViewer } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionReader } from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agentReleases,
  agents,
  memberTeams,
  sessionShares,
  sessions,
} from "./schema.ts";
import { idOf, joinTeam, person } from "./testing/people.ts";
import { makeFixtureRelease, sessionPinColumns } from "./testing/spec-pins.ts";

const ws = randomUUID();
let client: PGlite;
let db: Database;
let member: string;
let colleague: string;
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
  scope: "private" | "workspace" = "workspace",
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
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  const [ours, theirs] = [randomUUID(), randomUUID()];
  await makeFixtureRelease(db, { workspaceId: ws });
  await db.insert(memberTeams).values([
    { id: ours, workspaceId: ws, name: "Ours" },
    { id: theirs, workspaceId: ws, name: "Theirs" },
  ]);
  const manager = await person(db, ws, "admin");
  const mine = await person(db, ws, "member");
  await joinTeam(db, manager, ours, manager);
  await joinTeam(db, manager, theirs, manager);
  await joinTeam(db, manager, ours, mine);
  member = idOf(mine);
  colleague = idOf(await person(db, ws, "member"));
  await agentOf(ours, known);
  for (const secret of secrets) await agentOf(theirs, secret);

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

test("the rows add up to the counts, for each reader and filter", async () => {
  for (const userId of [member, colleague])
    for (const filter of [
      {},
      { status: "idle" },
      { relation: "started" },
      { agent_id: known.id },
      // Naming a hidden agent finds none of its sessions.
      { agent_id: secrets[0]?.id },
    ] as CountSessionsQuery[]) {
      const { agents = [], counts } = await count(userId, {
        ...filter,
        by: "agent",
      });
      for (const status of ["running", "needs_input", "idle"] as const)
        expect(
          agents.reduce((sum, row) => sum + row.sessions[status], 0),
          `${JSON.stringify(filter)} ${status}`,
        ).toBe(counts[status]);
      expect(await count(userId, filter)).toEqual({
        counts,
        total: Object.entries(counts).reduce(
          (sum, [status, n]) => sum + (status === "cut_off" ? 0 : n),
          0,
        ),
      });
    }
  expect(
    (await count(member, { agent_id: secrets[0]?.id, by: "agent" })).agents,
  ).toEqual([]);
});
