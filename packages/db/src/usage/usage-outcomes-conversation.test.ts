import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationCallState } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  conversationTurnSessions,
  sessionOutcomes,
  sessions,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

// The outcome read ties a session to the conversation turn that opened it
// (conversation_turn_sessions): the turn's calls are the conversation's share
// of the session's outcome, apart from the sessions' own cost.
describe("the conversation cost of the turns that opened an outcome's sessions", () => {
  let client: PGlite;
  let db: Database;
  const owner = randomUUID();
  const agentA = randomUUID();
  const agentB = randomUUID();
  const period = {
    since: new Date("2026-10-20T00:00:00.000Z"),
    until: new Date("2026-10-22T00:00:00.000Z"),
  };
  const day = "2026-10-20T09:00:00Z";
  const before = "2026-10-19T09:00:00Z";
  // Sessions the session usage read is asked about.
  const opened: Record<"merged" | "web" | "twin" | "open", string> = {
    merged: "",
    web: "",
    twin: "",
    open: "",
  };

  async function session(agentId: string, createdAt: string, costUsd: number) {
    const releaseId = `rel-${randomUUID()}`;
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
    const id = randomUUID();
    await db.insert(sessions).values({
      id,
      ownerId: owner,
      repoUrl: "https://github.com/acme/app.git",
      branch: "main",
      repositoryId: "app",
      checkpointRevision: 1,
      agentReleaseId: releaseId,
      costUsd,
      createdAt: new Date(createdAt),
    });
    return id;
  }

  // A mention turn that decided spawn_task and opened `opened`.
  async function turn(agentId: string, opened: string[]) {
    const id = randomUUID();
    await db.execute(sql`
      INSERT INTO conversation_turns (id, workspace_id, agent_id,
        conversation_id, origin, state, requester_kind, requester_id,
        decision, task_effect, ended_at)
      VALUES (${id}, ${owner}, ${agentId}, ${randomUUID()}, 'm2', 'decided',
        'user', ${randomUUID()}, 'spawn_task',
        ${opened.length > 0 ? "opened" : "failed"}, now())`);
    for (const sessionId of opened) {
      await db
        .insert(conversationTurnSessions)
        .values({ turnId: id as never, sessionId: sessionId as never });
    }
    return id;
  }

  async function call(
    turnId: string,
    agentId: string,
    state: ConversationCallState,
    cost = 0,
    pricedBy: "table" | "unknown" = "table",
  ) {
    const bound = ["in_flight", "settled", "resolved"].includes(state);
    const ended = ["settled", "resolved", "released"].includes(state);
    const settled = state === "settled";
    await db.execute(sql`
      INSERT INTO conversation_calls (id, workspace_id, agent_id, token_hash,
        root_kind, requester_user_id, connection_id, path, model, max_tokens,
        max_request_bytes, state, exchange_id, expires_at, usage, cost_usd,
        tokens, created_at, started_at, ended_at, conversation_id,
        call_class, call_key, attempt, conversation_turn_id,
        reserve_priced_by, priced_by)
      VALUES (${randomUUID()}, ${owner}, ${agentId},
        convert_to(${randomUUID()}, 'UTF8'), 'none', NULL, 'conn',
        '/v1/messages', 'model', 100, 1000, ${state},
        ${bound ? randomUUID() : null}, now() + interval '1 minute',
        ${settled ? sql`'{}'::jsonb` : null}, ${settled ? cost : null},
        ${settled ? 10 : null}, ${day}::timestamptz,
        ${bound ? day : null}::timestamptz, ${ended ? day : null}::timestamptz,
        ${randomUUID()}, 'm2', ${`${randomUUID()}:m2`}, 1, ${turnId},
        ${pricedBy}, ${settled ? pricedBy : null})`);
  }

  beforeAll(async () => {
    client = await migratedPGlite();
    // Sessions, releases, turns and calls stand alone here: no foreign keys
    // or triggers.
    await client.exec("SET session_replication_role = replica");
    db = drizzle(client, { schema }) as unknown as Database;
    for (const [id, name] of [
      [agentA, "Agent A"],
      [agentB, "Agent B"],
    ] as const) {
      await fixtureAgent(db, {
        id,
        workspaceId: owner,
        managingTeamId: randomUUID(),
        slug: `a-${id.slice(0, 8)}`,
        name,
      });
    }
    // A turn's task with a merged pull request.
    const merged = await session(agentA, day, 1);
    opened.merged = merged;
    const one = await turn(agentA, [merged]);
    await call(one, agentA, "settled", 0.05);
    await call(one, agentA, "settled", 0.02);
    await call(one, agentA, "settled", 0, "unknown");
    // It never ran: read nowhere.
    await call(one, agentA, "released", 0, "unknown");
    await db.insert(sessionOutcomes).values({
      id: randomUUID(),
      ownerId: owner,
      sessionId: merged,
      type: "github_pull_request",
      url: "https://github.com/acme/app/pull/1",
      repositoryId: "app",
      externalId: "1",
      state: "merged",
      stateChangedAt: new Date(day),
    });
    // Started from the web: no turn opened it.
    opened.web = await session(agentA, day, 2);
    // One turn, two sessions: its calls count once.
    opened.twin = await session(agentA, day, 0.5);
    const both = await turn(agentA, [
      opened.twin,
      await session(agentA, day, 0.5),
    ]);
    await call(both, agentA, "settled", 0.1);
    // Agent B's turn still has a call in flight.
    opened.open = await session(agentB, day, 0.25);
    const open = await turn(agentB, [opened.open]);
    await call(open, agentB, "reserved");
    // A turn whose session was created before the period.
    const early = await turn(agentA, [await session(agentA, before, 3)]);
    await call(early, agentA, "settled", 9.99);
    // A turn that opened nothing.
    const none = await turn(agentA, []);
    await call(none, agentA, "settled", 7);
  });

  afterAll(async () => {
    await client.close();
  });

  const read = () =>
    createPostgresUsageReader(db).usageOutcomes(
      { kind: "installation" },
      period,
    );

  test("each opening turn's settled calls count once, apart from the sessions' cost, and in the cost per merged pull request", async () => {
    const record = await read();
    expect(record).toMatchObject({
      sessionCount: 5,
      costUsd: "4.250000",
      mergedPrCount: 1,
      conversationCostUsd: "0.170000",
      conversationIncompleteCallCount: 1,
      conversationUnknownPriceCallCount: 1,
      // (4.25 + 0.17) / 1
      costPerMergedPrUsd: "4.420000",
    });
  });

  test("each agent's group holds its own turns' calls, and the groups add up to the total", async () => {
    const record = await read();
    const byId = new Map(record.groups.map((group) => [group.id, group]));
    expect(byId.get(agentA)).toMatchObject({
      costUsd: "4.000000",
      conversationCostUsd: "0.170000",
      conversationIncompleteCallCount: 0,
      conversationUnknownPriceCallCount: 1,
      costPerMergedPrUsd: "4.170000",
    });
    expect(byId.get(agentB)).toMatchObject({
      costUsd: "0.250000",
      conversationCostUsd: "0",
      conversationIncompleteCallCount: 1,
      conversationUnknownPriceCallCount: 0,
      costPerMergedPrUsd: null,
    });
    expect(record.groups).toHaveLength(2);
  });

  test("an outcome with no session a turn opened has no conversation cost", async () => {
    const record = await createPostgresUsageReader(db).usageOutcomes(
      { kind: "installation" },
      {
        since: new Date("2026-10-23T00:00:00.000Z"),
        until: new Date("2026-10-24T00:00:00.000Z"),
      },
    );
    expect(record).toMatchObject({
      sessionCount: 0,
      conversationCostUsd: "0",
      conversationIncompleteCallCount: 0,
      costPerMergedPrUsd: null,
    });
  });

  test("whether any session ever opened a pull request is told whatever the period", async () => {
    const elsewhen = {
      since: new Date("2026-10-23T00:00:00.000Z"),
      until: new Date("2026-10-24T00:00:00.000Z"),
    };
    const ever = async (of: Database) =>
      (
        await createPostgresUsageReader(of).usageOutcomes(
          { kind: "installation" },
          elsewhen,
        )
      ).pullRequestsEver;
    expect(await ever(db)).toBe(true);
    const undo = new Error("undo");
    await db
      .transaction(async (tx) => {
        await tx.delete(schema.sessionOutcomes);
        expect(await ever(tx as unknown as Database)).toBe(false);
        throw undo;
      })
      .catch((error) => {
        if (error !== undo) throw error;
      });
  });

  const opening = async (sessionId: string) =>
    (await createPostgresUsageReader(db).sessionUsage(owner, sessionId))
      ?.openingTurn;

  test("a session's usage reads the settled calls of the turn that opened it", async () => {
    expect(await opening(opened.merged)).toEqual({
      costUsd: "0.070000",
      incompleteCallCount: 0,
    });
  });

  test("each session of a turn that opened two reads the whole turn", async () => {
    expect(await opening(opened.twin)).toEqual({
      costUsd: "0.100000",
      incompleteCallCount: 0,
    });
  });

  test("an opening turn with a call in flight reads as not final", async () => {
    expect(await opening(opened.open)).toEqual({
      costUsd: "0",
      incompleteCallCount: 1,
    });
  });

  test("a session no turn opened has no opening turn", async () => {
    expect(await opening(opened.web)).toBeNull();
  });
});
