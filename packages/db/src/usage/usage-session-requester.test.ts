import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  SessionByRequesterRecord,
  UsageTotalsFilter,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agentReleases, sessions } from "../schema.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

// The sessions' cost split by who started each: a person or an API key
// against neither. The two add up to the summary's cost on every read that
// carries them, and a read narrowed to one person, key or agent sees only
// its own owner's sessions.
describe("session cost by requester on the usage reads", () => {
  let client: PGlite;
  let db: Database;
  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const agentA = randomUUID();
  const agentB = randomUUID();
  const person = randomUUID();
  const key = randomUUID();
  const period = {
    since: new Date("2026-10-20T00:00:00.000Z"),
    until: new Date("2026-10-22T00:00:00.000Z"),
  };
  const inside = "2026-10-20T09:00:00Z";
  const releases = new Map<string, string>();

  async function session(s: {
    ownerId: string;
    agentId: string;
    costUsd: number;
    userId?: string;
    apiKeyId?: string;
    createdAt?: string;
  }) {
    await db.insert(sessions).values({
      id: randomUUID(),
      ownerId: s.ownerId,
      repoUrl: "https://github.com/acme/app.git",
      branch: "main",
      repositoryId: "app",
      checkpointRevision: 1,
      agentReleaseId: releases.get(s.agentId),
      createdByUserId: s.userId ?? null,
      createdByApiKeyId: s.apiKeyId ?? null,
      costUsd: s.costUsd,
      createdAt: new Date(s.createdAt ?? inside),
    });
  }

  beforeAll(async () => {
    client = await migratedPGlite();
    // Sessions and releases stand alone here: no foreign keys or triggers.
    await client.exec("SET session_replication_role = replica");
    db = drizzle(client, { schema }) as unknown as Database;
    for (const agentId of [agentA, agentB]) {
      const releaseId = `rel-${randomUUID()}`;
      releases.set(agentId, releaseId);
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
    }
    // Owner A: a person's, a key's, and two of the agent's own (a routine's
    // or a Slack bot's carry neither), and a person's outside the period.
    await session({
      ownerId: ownerA,
      agentId: agentA,
      costUsd: 1.25,
      userId: person,
    });
    await session({
      ownerId: ownerA,
      agentId: agentA,
      costUsd: 2.5,
      apiKeyId: key,
    });
    await session({ ownerId: ownerA, agentId: agentA, costUsd: 0.75 });
    await session({ ownerId: ownerA, agentId: agentA, costUsd: 0.5 });
    await session({
      ownerId: ownerA,
      agentId: agentA,
      costUsd: 9,
      userId: person,
      createdAt: "2026-10-25T09:00:00Z",
    });
    // Owner B, under the same person and key ids.
    await session({
      ownerId: ownerB,
      agentId: agentB,
      costUsd: 4,
      userId: person,
    });
    await session({
      ownerId: ownerB,
      agentId: agentB,
      costUsd: 3,
      apiKeyId: key,
    });
  });

  afterAll(async () => {
    await client.close();
  });

  const reader = () => createPostgresUsageReader(db);
  const usd = (split: SessionByRequesterRecord | undefined) => ({
    person: Number(split?.personUsd),
    agent: Number(split?.agentUsd),
  });

  test("the installation summary splits every session, and the two add up to its cost", async () => {
    const summary = await reader().usageSummary(
      { kind: "installation" },
      period,
    );
    expect(usd(summary.sessionByRequester)).toEqual({
      person: 10.75,
      agent: 1.25,
    });
    expect(Number(summary.costUsd)).toBe(12);
  });

  test("the summary with groups, by agent and by user, carries the same split", async () => {
    for (const by of ["agent", "user"] as const) {
      const grouped = await reader().usageSummaryGroups(
        { kind: "installation" },
        period,
        by,
      );
      expect(usd(grouped.sessionByRequester)).toEqual({
        person: 10.75,
        agent: 1.25,
      });
      expect(Number(grouped.costUsd)).toBe(12);
    }
  });

  test("the breakdown totals, by agent and by model, carry the same split", async () => {
    for (const by of ["agent", "model"] as const) {
      const record = await reader().usageBreakdown(
        { kind: "installation" },
        period,
        by,
      );
      expect(usd(record.totals.sessionByRequester)).toEqual({
        person: 10.75,
        agent: 1.25,
      });
      expect(Number(record.totals.costUsd)).toBe(12);
    }
  });

  test("a session a key opened is a person's, never the agent's own", async () => {
    const filter: UsageTotalsFilter = {
      kind: "api_key",
      ownerId: ownerA,
      apiKeyId: key,
    };
    const summary = await reader().usageSummary(filter, period);
    expect(usd(summary.sessionByRequester)).toEqual({ person: 2.5, agent: 0 });
    const record = await reader().usageBreakdown(filter, period, "agent");
    expect(usd(record.totals.sessionByRequester)).toEqual({
      person: 2.5,
      agent: 0,
    });
  });

  test("a person's read sees their sessions in their own owner only", async () => {
    const filter: UsageTotalsFilter = {
      kind: "user",
      ownerId: ownerA,
      userId: person,
    };
    const summary = await reader().usageSummary(filter, period);
    expect(usd(summary.sessionByRequester)).toEqual({ person: 1.25, agent: 0 });
    expect(Number(summary.costUsd)).toBe(1.25);
  });

  test("an agent's read splits that agent's sessions of its owner alone", async () => {
    const filter: UsageTotalsFilter = {
      kind: "agent",
      ownerId: ownerA,
      agentId: agentA,
    };
    const summary = await reader().usageSummary(filter, period);
    expect(usd(summary.sessionByRequester)).toEqual({
      person: 3.75,
      agent: 1.25,
    });
    const elsewhere = await reader().usageSummary(
      { kind: "agent", ownerId: ownerA, agentId: agentB },
      period,
    );
    expect(usd(elsewhere.sessionByRequester)).toEqual({ person: 0, agent: 0 });
  });

  test("a period with no session splits nothing", async () => {
    const empty = {
      since: new Date("2026-11-01T00:00:00.000Z"),
      until: new Date("2026-11-02T00:00:00.000Z"),
    };
    const summary = await reader().usageSummary(
      { kind: "installation" },
      empty,
    );
    expect(summary.sessionByRequester).toEqual({
      personUsd: "0",
      agentUsd: "0",
    });
    const grouped = await reader().usageSummaryGroups(
      { kind: "installation" },
      empty,
      "agent",
    );
    expect(grouped.sessionByRequester).toEqual({
      personUsd: "0",
      agentUsd: "0",
    });
  });
});
