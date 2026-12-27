import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { usagePeriod } from "../apps/web/src/routes/usage.tsx";
import {
  FLEET_COST_DAYS,
  lastDaysSince,
} from "../packages/contracts/src/index.ts";
import {
  agentReleases,
  createPostgresUsageReader,
  type Database,
  sessions,
  workspaces,
} from "../packages/db/src/index.ts";
import * as schema from "../packages/db/src/schema.ts";
import { fixtureAgent } from "../packages/db/src/testing/fixture-agent.ts";
import { fixtureTeam } from "../packages/db/src/testing/fixture-team.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../packages/db/src/testing/spec-pins.ts";
import {
  callerFor,
  createUsageService,
} from "../packages/platform/src/index.ts";
import { migratedPGlite } from "../packages/testkit/src/pglite.ts";

// One agent's 30-day cost: what the agent list and the agent's page read, and
// what the usage screen adds up when it is opened on 30 days.

const workspaceId = randomUUID();
const agentId = randomUUID();
const releaseId = `rel-${randomUUID()}`;
let client: PGlite;
let db: Database;

const admin = callerFor(
  {
    kind: "user",
    id: randomUUID(),
    workspace_id: workspaceId,
    role: "admin",
    scopes: [],
  },
  { kind: "web" },
  randomUUID(),
);

const usage = () =>
  createUsageService({
    authorization: {
      authorize: async () =>
        ({
          outcome: "allow",
          reason_code: "ok",
          effective_scopes: [],
        }) as never,
    },
    reader: createPostgresUsageReader(db),
    limits: {} as never,
  });

const spend = async (at: string, cost: number) => {
  await db.insert(sessions).values({
    id: randomUUID(),
    ownerId: workspaceId,
    workspaceId,
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    agentReleaseId: releaseId,
    costUsd: cost,
    createdAt: new Date(at),
  });
  await client.query(
    `INSERT INTO conversation_calls (id, workspace_id, agent_id, token_hash,
       root_kind, connection_id, path, model, max_tokens, max_request_bytes,
       state, exchange_id, expires_at, usage, cost_usd, tokens, created_at,
       started_at, ended_at)
     VALUES ($1::uuid, $2, $3, convert_to($1::uuid::text, 'UTF8'), 'none', 'conn',
       '/v1/messages', 'model', 100, 1000, 'settled', $4,
       $5::timestamptz + interval '1 minute', '{}', $6, 10, $5::timestamptz,
       $5::timestamptz, $5::timestamptz)`,
    [randomUUID(), workspaceId, agentId, randomUUID(), at, cost / 10],
  );
};

beforeAll(async () => {
  setSystemTime(new Date("2026-12-17T15:30:00.000Z"));
  client = await migratedPGlite();
  // Sessions and calls stand alone here: no foreign keys or triggers.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: "acme", name: "Acme" });
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: "reporter",
    name: "Reporter",
  });
  await db.insert(agentReleases).values({
    id: releaseId,
    agentId,
    versionId: randomUUID(),
    cardSha256: "a".repeat(64),
    connectionId: TEST_CONNECTION_ID,
    ...releaseSpecColumns(),
    runtimeConfigSnapshot: {},
    effectiveTools: { tools: [], mcp: [] },
  });
  // The day before the thirty, its first instant, and today.
  await spend("2026-11-17T23:59:59.999Z", 100);
  await spend("2026-11-18T00:00:00.000Z", 10);
  await spend("2026-12-17T15:00:00.000Z", 1);
});

afterAll(async () => {
  setSystemTime();
  await client.close();
});

test("the agent list, the agent's page and the usage screen sum the same thirty UTC days, today's too", async () => {
  const listed = await usage().getUsageAgentCosts(admin, { ids: [agentId] });
  const { since, until } = usagePeriod(FLEET_COST_DAYS);
  expect(listed.since).toBe("2026-11-18T00:00:00.000Z");
  expect(since).toBe(listed.since);

  const opened = await usage().getUsageBreakdown(admin, {
    scope: "installation",
    by: "agent",
    agent_id: agentId,
    since: new Date(since),
    until: new Date(until),
  } as never);
  const [row] = opened.rows;
  const total =
    Number(row?.cost_usd) + Number(row?.conversation?.cost_usd ?? Number.NaN);
  expect(listed.items).toEqual([
    { agent_id: agentId, cost_micros: Math.round(total * 1_000_000) },
  ]);
  expect(total).toBeCloseTo(12.1, 6);
});

test("the two starts agree at every hour, across a month's and a year's end", () => {
  for (const at of [
    "2026-12-18T00:00:00.000Z",
    "2026-12-18T23:59:59.999Z",
    "2027-01-01T00:00:00.000Z",
    "2027-01-12T12:00:00.000Z",
    "2028-03-01T09:00:00.000Z",
  ]) {
    const now = new Date(at);
    expect(lastDaysSince(FLEET_COST_DAYS, now).toISOString(), at).toBe(
      usagePeriod(FLEET_COST_DAYS, now).since,
    );
  }
});
