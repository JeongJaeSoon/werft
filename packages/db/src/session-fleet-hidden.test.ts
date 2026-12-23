import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionViewer } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionFleet,
  createPostgresSessionReader,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agentReleases,
  attempts,
  executions,
  memberships,
  pendingRequests,
  sessions,
  turns,
  users,
  workspaces,
} from "./schema.ts";
import { joinFixtureTeam } from "./testing/fixture-team.ts";
import { seedSessionCleanup } from "./testing/session-cleanups.ts";
import { makeFixtureRelease, sessionPinColumns } from "./testing/spec-pins.ts";

// The cleanup of unused sessions hides a session and does not unspend its
// cost: the fleet leaves it out of the list, the counts, the open requests
// (the awaiting-me figures read them) and the agent's current task, but its
// cost stays in the period sums.
describe("the fleet reads a session the cleanup hid", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  const requester = randomUUID();
  // The session that stays shown costs 1; the hidden one costs 64, runs, has
  // the latest start and an open request of its own.
  const shown = randomUUID();
  const hidden = randomUUID();
  let agentId = "";
  const viewer: SessionViewer = {
    userId: requester,
    apiKeyId: null,
    agentIds: [],
    privateChannels: [],
  };

  async function openRequest(sessionId: string) {
    const [turn] = await db
      .insert(turns)
      .values({ message: "go", sequence: 1, sessionId, status: "queued" })
      .returning({ id: turns.id });
    if (!turn) throw new Error("turn missing");
    await db.insert(executions).values({
      id: `exec-${sessionId}`,
      sessionId,
      backend: "local_docker",
      generation: 0,
      desiredState: "stopped",
      observedState: "stopped",
    });
    await db.insert(attempts).values({
      id: `att-${sessionId}`,
      sessionId,
      executionId: `exec-${sessionId}`,
      leaseEpoch: 0,
      executionGeneration: 0,
      authRevision: 0,
      state: "exited",
      leaseExpiresAt: new Date(0),
    });
    await db.insert(pendingRequests).values({
      requestId: `req-${sessionId}`,
      sessionId,
      turnId: turn.id,
      attemptId: `att-${sessionId}`,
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
    await db
      .insert(workspaces)
      .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
    await db.insert(users).values({
      id: requester,
      email: `${requester}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "person",
    });
    await db
      .insert(memberships)
      .values({ workspaceId: ws, userId: requester, role: "member" });
    const release = await makeFixtureRelease(db, { workspaceId: ws });
    await joinFixtureTeam(db, ws, requester);
    const [row] = await db
      .select({ agentId: agentReleases.agentId })
      .from(agentReleases)
      .where(eq(agentReleases.id, release));
    if (!row) throw new Error("release missing");
    agentId = row.agentId;
    for (const [id, cost, createdAt] of [
      [shown, 1, sql`now() - interval '1 hour'`],
      [hidden, 64, sql`now() - interval '1 minute'`],
    ] as const) {
      await db.insert(sessions).values({
        id,
        ownerId: ws,
        workspaceId: ws,
        repoUrl: "https://example.invalid/repo.git",
        branch: "main",
        createdByUserId: requester,
        agentReleaseId: release,
        ...sessionPinColumns(),
        status: "running",
        title: `task ${id.slice(0, 4)}`,
        costUsd: cost,
        createdAt,
      });
      await openRequest(id);
    }
  }, 60_000);

  afterAll(() => client.close());

  async function reads() {
    const reader = createPostgresSessionReader(db);
    const fleet = createPostgresSessionFleet(db);
    const byAgent = (await fleet.agentFleet(ws, [agentId], viewer)).get(
      agentId,
    );
    const requestIds = async (agentIds?: string[]) =>
      (await fleet.openRequests(ws, {}, viewer, 100, agentIds))
        .map((ref) => ref.sessionId)
        .sort();
    return {
      listed: (await reader.listSessions(ws, { limit: 10 }, viewer)).items
        .map((item) => item.id)
        .sort(),
      counted: Object.values(
        (await reader.countSessions(ws, {}, viewer)).counts,
      ).reduce((sum, n) => sum + n, 0),
      cost: await fleet.costOf(ws, {}, viewer),
      agentCost: byAgent?.costUsd,
      agentSessions: byAgent?.sessionCount,
      currentTask: byAgent?.currentTask?.session_id ?? null,
      requested: await requestIds(),
      requestedOfAgent: await requestIds([agentId]),
    };
  }

  test("a session the cleanup of unused sessions hid is left out of every fleet read but its cost, and back once restored", async () => {
    const before = await reads();
    expect(before.currentTask).toBe(hidden);
    expect(before.cost).toBe("65.000000");
    expect(before.agentCost).toBe("65.000000");
    expect(before.requested).toEqual([shown, hidden].sort());
    expect(before.agentSessions).toBe(2);

    for (const state of ["deleted", "purging", "purged"] as const) {
      await seedSessionCleanup(db, {
        sessionId: hidden,
        workspaceId: ws,
        state,
      });
      const now = await reads();
      expect(now.listed, state).toEqual([shown]);
      expect(now.counted, state).toBe(1);
      expect(now.currentTask, state).toBe(shown);
      expect(now.requested, state).toEqual([shown]);
      expect(now.requestedOfAgent, state).toEqual([shown]);
      expect(now.cost, state).toBe(before.cost);
      expect(now.agentCost, state).toBe(before.agentCost);
      expect(now.agentSessions, state).toBe(1);
    }

    await seedSessionCleanup(db, {
      sessionId: hidden,
      workspaceId: ws,
      state: "restored",
    });
    expect(await reads()).toEqual(before);
  });
});
