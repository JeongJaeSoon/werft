import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { WorkPlace, WorkQuery } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { makeFixtureRelease, releaseAgent } from "../testing/spec-pins.ts";
import { createPostgresWorkStore } from "./find-work.ts";

const TEAM = "T0COST";
const CHANNEL = "C0COST";
const SESSIONS = 2_000;

const QUERY: WorkQuery = {
  words: [],
  from: null,
  to: null,
  states: null,
  routine: null,
  after: null,
  limit: 20,
};

type Plan = {
  "Relation Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  Plans?: Plan[];
};

/** The rows of `table` a plan read, whether it kept them or not. */
const readOf = (table: string, plan: Plan): number =>
  (plan["Relation Name"] === table
    ? (plan["Actual Rows"] + (plan["Rows Removed by Filter"] ?? 0)) *
      plan["Actual Loops"]
    : 0) +
  (plan.Plans ?? []).reduce((sum, inner) => sum + readOf(table, inner), 0);

describe("work found by an agent of very many sessions", () => {
  let client: PGlite;
  let db: Database;
  let place: WorkPlace;
  const seen: { query: string; params: unknown[] }[] = [];

  beforeAll(async () => {
    client = await migratedPGlite();
    // PGlite starts with it off, which PostgreSQL does not.
    await client.exec("SET enable_seqscan = on");
    db = drizzle(client, {
      schema,
      logger: {
        logQuery: (query, params) => void seen.push({ query, params }),
      },
    }) as unknown as Database;
    const workspaceId = randomUUID();
    const release = await makeFixtureRelease(db, { workspaceId });
    const { agentId } = await releaseAgent(db, release);
    const installationId = randomUUID();
    const conversationId = randomUUID();
    await db.insert(schema.slackInstallations).values({
      id: installationId,
      workspaceId,
      appId: "A0COST",
      teamId: TEAM,
      botUserId: "U0COST",
      status: "verified",
      verifiedAt: new Date(),
    });
    await db.insert(schema.surfaceBindings).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: CHANNEL,
      surfaceKind: "public_channel",
      mode: "on",
      listen: "free",
      status: "ready",
      ceilingActions: [],
      ceilingDisclosure: "summary",
      externalSharedAt: new Date(),
    });
    // Without the triggers' checks and counts, which no statement here reads.
    await client.exec("SET session_replication_role = replica");
    await db.insert(schema.conversations).values({
      id: conversationId,
      workspaceId,
      agentId,
      kind: "channel",
      teamId: TEAM,
      channelId: CHANNEL,
    } as never);
    const at = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 60_000);
    const ids = Array.from({ length: SESSIONS }, () => randomUUID());
    for (let from = 0; from < SESSIONS; from += 500) {
      const page = ids.slice(from, from + 500);
      await db.insert(schema.sessions).values(
        page.map((id, n) => ({
          id,
          ownerId: workspaceId,
          workspaceId,
          repoUrl: "https://example.invalid/repo.git",
          branch: "main",
          agentReleaseId: release,
          parentConversationId: conversationId,
          title: `weekly report ${from + n}`,
          titleSource: "user",
          status: "idle",
          createdAt: at(from + n),
          lastTurnAt: at(from + n),
        })) as never,
      );
      const attemptOf = (sessionId: string) => `att_${sessionId}`;
      const turns = await db
        .insert(schema.turns)
        .values(
          page.map((sessionId, n) => ({
            sessionId,
            sequence: 1,
            message: "do it",
            status: "completed",
            attemptId: attemptOf(sessionId),
            endedAt: at(from + n),
          })) as never,
        )
        .returning({ id: schema.turns.id, sessionId: schema.turns.sessionId });
      await db.insert(schema.events).values(
        turns.map(({ id, sessionId }) => ({
          sessionId,
          turnId: id,
          attemptId: attemptOf(sessionId),
          type: "assistant",
          payload: {},
          neutral: { text: "done" },
        })) as never,
      );
    }
    await client.exec("SET session_replication_role = DEFAULT; ANALYZE");
    place = {
      workspaceId,
      agentId,
      audiences: [{ kind: "workspace", slackTeamId: TEAM, channelId: CHANNEL }],
      viewers: [],
      except: null,
      handsOnFrom: null,
      addressReader: null,
    };
  }, 60_000);

  afterAll(() => client.close());

  /** What the statement of `query` read of the tables that grow. */
  async function readBy(query: Partial<WorkQuery>) {
    seen.length = 0;
    const { works } = await createPostgresWorkStore(db).search(place, {
      ...QUERY,
      ...query,
    });
    expect(works).toHaveLength(20);
    const sent = seen.find(({ query }) => query.includes("agent_releases ar"));
    const { rows } = await client.query<{ "QUERY PLAN": [{ Plan: Plan }] }>(
      `EXPLAIN (ANALYZE, FORMAT JSON) ${sent?.query}`,
      sent?.params,
    );
    const plan = rows[0]?.["QUERY PLAN"][0].Plan as Plan;
    return {
      sessions: readOf("sessions", plan),
      turns: readOf("turns", plan),
      events: readOf("events", plan),
    };
  }

  test("the latest reads little past its page", async () => {
    const read = await readBy({});
    expect(read.sessions).toBeLessThan(200);
    expect(read.turns).toBeLessThan(400);
    expect(read.events).toBeLessThan(200);
  });

  test("words read each session's turns and events, and no other's", async () => {
    const read = await readBy({ words: ["report"] });
    expect(read.sessions).toBeLessThan(SESSIONS * 3);
    expect(read.turns).toBeLessThan(SESSIONS * 4);
    expect(read.events).toBeLessThan(SESSIONS * 2);
  });
});
