import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionViewer, UsageSummaryFilter } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agents,
  memberTeams,
  providerUsage,
  sessionShares,
  sessions,
  turns,
} from "../schema.ts";
import { idOf, joinTeam, person } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { makeFixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

const ws = randomUUID();
const teamId = randomUUID();
const period = {
  since: new Date("2026-10-05T00:00:00.000Z"),
  until: new Date("2026-10-12T00:00:00.000Z"),
};

let client: PGlite;
let db: Database;
let agent: { id: string; releaseId: string };
let admin: string;
let maker: string;
let colleague: string;
let outsider: string;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  const releaseId = await makeFixtureRelease(db, { workspaceId: ws });
  const [release] = await db
    .select({ id: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (!release) throw new Error("no agent for the release");
  agent = { id: release.id, releaseId };
  await db
    .insert(memberTeams)
    .values({ id: teamId, workspaceId: ws, name: "Search" });
  const manager = await person(db, ws, "admin");
  const teammate = await person(db, ws, "member");
  await joinTeam(db, manager, teamId, manager);
  await joinTeam(db, manager, teamId, teammate);
  admin = idOf(manager);
  colleague = idOf(teammate);
  maker = idOf(await person(db, ws, "member"));
  outsider = idOf(await person(db, ws, "member"));
  await db
    .update(agents)
    .set({ managingTeamId: teamId })
    .where(eq(agents.id, agent.id));
});
afterAll(() => client.close());

async function session(
  title: string,
  costUsd: number,
  more: {
    readonly by?: string;
    readonly share?: "private" | "workspace";
    readonly at?: string;
    readonly ownerId?: string;
    readonly noAgent?: boolean;
  } = {},
) {
  const id = randomUUID();
  const ownerId = more.ownerId ?? ws;
  await db.insert(sessions).values({
    id,
    ownerId,
    workspaceId: ws,
    title,
    repoUrl: "https://example.invalid/app.git",
    branch: "main",
    createdByUserId: more.by ?? maker,
    costUsd,
    providerTokens: costUsd * 100,
    createdAt: new Date(more.at ?? "2026-10-06T00:00:00Z"),
    ...(more.noAgent
      ? {}
      : { agentReleaseId: agent.releaseId, ...sessionPinColumns() }),
  });
  await db.insert(sessionShares).values({
    sessionId: id,
    ownerId,
    workspaceId: ws,
    scope: more.share ?? "private",
  });
  return id;
}

const viewerOf = (userId: string): SessionViewer => ({
  userId,
  apiKeyId: null,
  agentIds: [agent.id],
});

async function read(
  userId: string,
  options: {
    readonly filter?: UsageSummaryFilter;
    readonly limit?: number;
  } = {},
) {
  const { sessions: listed } = await createPostgresUsageReader(
    db,
  ).usageSessions(options.filter ?? { kind: "installation" }, {
    period,
    limit: options.limit ?? 10,
    ownerId: ws,
    viewer: viewerOf(userId),
  });
  return listed;
}
const titles = async (...args: Parameters<typeof read>) =>
  (await read(...args)).map((row) => row.title);

test("each reader is listed only what they may open and price, and the limit gives nothing away", async () => {
  await session("private, dearest", 90);
  await session("shared with everyone", 50, { share: "workspace" });
  await session("a colleague's own", 40, { by: colleague });
  // From the period's first moment.
  await session("the outsider's own", 10, {
    by: outsider,
    at: "2026-10-05T00:00:00Z",
  });
  const cleaned = await session("cleaned up", 80, { share: "workspace" });
  await seedSessionCleanup(db, {
    sessionId: cleaned,
    workspaceId: ws,
    state: "deleted",
  });
  await session("free", 0);
  await session("the week before", 70, { at: "2026-10-04T23:59:59Z" });
  await session("the week after", 70, { at: "2026-10-12T00:00:00Z" });
  await session("another owner's", 95, { ownerId: randomUUID() });

  expect(await titles(maker)).toEqual([
    "private, dearest",
    "shared with everyone",
  ]);
  // Of the agent's team: priced to them, but not the private one, which no
  // one but its maker opens.
  expect(await titles(colleague)).toEqual([
    "shared with everyone",
    "a colleague's own",
  ]);
  // Opens the shared one, and is not told what it cost.
  expect(await titles(outsider)).toEqual(["the outsider's own"]);
  // Two are asked for and two come, the dearer hidden ones taking no place.
  expect(await titles(colleague, { limit: 2 })).toHaveLength(2);
  expect(await titles(colleague, { limit: 1 })).toEqual([
    "shared with everyone",
  ]);
  // An admin reads every cost, and still opens only what is open to them.
  expect(await titles(admin)).toEqual(["shared with everyone"]);
});

test("a person's own scope and a narrowing keep the others out", async () => {
  await session("of no agent", 5, { noAgent: true });
  expect(
    await titles(maker, {
      filter: { kind: "user", ownerId: ws, userId: colleague },
    }),
  ).toEqual([]);
  const own: UsageSummaryFilter = { kind: "user", ownerId: ws, userId: maker };
  expect(await titles(maker, { filter: own })).toEqual([
    "private, dearest",
    "shared with everyone",
    "of no agent",
  ]);
  expect(
    await titles(maker, {
      filter: { ...own, narrow: { ownerId: ws, agentId: agent.id } },
    }),
  ).toEqual(["private, dearest", "shared with everyone"]);
});

test("a session's run time and starter come with it, and an unreported turn leaves its cost open", async () => {
  const id = await session("two turns", 100, { share: "workspace" });
  const turn = (sequence: number, minutes: number, cost: number | null) => ({
    sessionId: id,
    sequence,
    message: "go",
    status: "completed" as const,
    // The colleague sent the first message of a session the maker now keeps.
    actorId: sequence === 1 ? colleague : maker,
    startedAt: new Date("2026-10-06T01:00:00Z"),
    endedAt: new Date(Date.parse("2026-10-06T01:00:00Z") + minutes * 60_000),
    resultJson: cost === null ? null : { cost_usd: cost },
  });
  await db.insert(turns).values(turn(1, 10, 60));
  // The maker keeps it now, and what it cost is still the starter's to read.
  expect(await titles(maker)).not.toContain("two turns");
  const [complete] = await read(colleague);
  expect(complete).toMatchObject({
    sessionId: id,
    agent: { id: agent.id },
    createdBy: { userId: colleague },
    createdAt: new Date("2026-10-06T00:00:00Z"),
    costUsd: "100.000000",
    costComplete: true,
    providerTokens: 10_000,
    runSeconds: 600,
  });
  await db.insert(turns).values(turn(2, 5, null));
  const [open] = await read(colleague);
  expect(open).toMatchObject({ costComplete: false, runSeconds: 900 });
});

test("a call on a model of no known price leaves the session's cost open", async () => {
  const id = await session("an unpriced call", 200, { by: colleague });
  expect((await read(colleague))[0]).toMatchObject({
    sessionId: id,
    costComplete: true,
  });
  // The call stands alone here, without the attempt it belongs to.
  await client.exec("SET session_replication_role = replica");
  await db.insert(providerUsage).values({
    exchangeId: randomUUID(),
    sessionId: id,
    attemptId: randomUUID(),
    model: "claude-sonnet-5",
    inputTokens: 10,
    outputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheCreation1hInputTokens: 0,
    cacheReadInputTokens: 0,
    estimated: false,
    costUsd: 0,
    pricedBy: "unknown",
    priceUnknown: true,
  });
  await client.exec("SET session_replication_role = origin");
  expect((await read(colleague))[0]).toMatchObject({
    sessionId: id,
    costComplete: false,
  });
});
