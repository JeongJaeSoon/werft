import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "@werft-ai/db/testing/spec-pins";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  slackWelcomeSweep,
  slackWelcomeSweepStep,
  type WelcomeSweepTurn,
} from "./welcome-sweep.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

/** An agent with a live release and a joined home channel on its own install. */
async function homeAgent() {
  const { agents, agentReleases, agentVersions } = schema;
  const workspaceId = randomUUID();
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  const teamId = randomUUID();
  await db
    .insert(schema.memberTeams)
    .values({ id: teamId, workspaceId, name: `team-${teamId.slice(0, 8)}` });
  const agentId = randomUUID();
  await fixtureAgent(
    db,
    {
      id: agentId,
      workspaceId,
      managingTeamId: teamId,
      slug: `a-${agentId.slice(0, 8)}`,
      name: "bot",
      status: "active",
    },
    { teamId },
  );
  const versionId = randomUUID();
  await db.insert(agentVersions).values({
    id: versionId,
    agentId,
    versionNo: 1,
    card: {
      role: "test agent",
      instructions: "Do what the test asks.",
      language: "follow-user",
      model: "claude-sonnet-5",
      capabilities: { mcp: null },
      rules: [],
    },
    contentSha256: "a".repeat(64),
  });
  const releaseId = `rel-${randomUUID()}`;
  await db.insert(agentReleases).values({
    id: releaseId,
    agentId,
    versionId,
    cardSha256: "a".repeat(64),
    connectionId: TEST_CONNECTION_ID,
    ...releaseSpecColumns(),
    runtimeConfigSnapshot: {},
    effectiveTools: [],
  });
  await db
    .update(agents)
    .set({ activeReleaseId: releaseId, activationRevision: 0 })
    .where(eq(agents.id, agentId));
  const appId = `A${agentId.slice(0, 8).toUpperCase()}`;
  await db.insert(schema.slackApps).values({
    id: randomUUID(),
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId,
    clientId: `1.${agentId.slice(0, 8)}`,
    redirectUrl: "https://example.invalid/slack/callback",
    botTokenRef: `slack_app:${agentId}/slack_bot_token`,
    eventsState: "verified",
    eventsUrl: "https://example.invalid/slack/events",
  });
  const installation = async (team: string) => {
    const id = randomUUID();
    await db.insert(schema.slackInstallations).values({
      id,
      workspaceId,
      appId,
      teamId: team,
      status: "pending",
    });
    return id;
  };
  const installationId = await installation("T1");
  const bindingId = randomUUID();
  await db.insert(schema.surfaceBindings).values({
    id: bindingId,
    workspaceId,
    agentId,
    surface: "slack",
    installationId,
    externalSurfaceId: "C0HOME000",
    surfaceKind: "public_channel",
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
    home: true,
    membership: "joined",
  });
  return { agentId, bindingId, installation };
}

/**
 * The step as the pass wires it, with no member list cached: no channel can be
 * told guest-free, so every welcome waits and Slack is never reached; a row
 * that does get enqueued is kept in `enqueued`.
 */
function sweepOver(
  turn: WelcomeSweepTurn,
  database: Database = db,
  enqueued: unknown[] = [],
) {
  return slackWelcomeSweep({
    db: database,
    secretKey: SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    outbox: {
      enqueue: async (row) => {
        enqueued.push(row);
        return "enqueued";
      },
    },
    members: { fill: async () => {}, idle: async () => {} },
    apiUrl: "http://slack.invalid",
    logger: loggerOf().logger,
    turn,
  });
}

test("passes walk the agents page by page, and one that waits is not asked again before its time", async () => {
  const ids = (await Promise.all([homeAgent(), homeAgent(), homeAgent()]))
    .map((agent) => agent.agentId)
    .sort();
  const turn: WelcomeSweepTurn = { retryAt: new Map(), after: null };
  const sweep = sweepOver(turn);

  // The first page is all waiting; the cursor still moves past it.
  expect(await sweep({ limit: 2 })).toEqual({
    sent: 0,
    waiting: 2,
    next: ids[1] ?? null,
  });
  expect(turn.after).toBe(ids[1] ?? null);
  expect(await sweep({ limit: 2 })).toEqual({
    sent: 0,
    waiting: 1,
    next: null,
  });
  expect(turn.after).toBeNull();
  // Back at the start, all three were told to wait: nobody is asked again.
  expect(await sweep({ limit: 2 })).toMatchObject({ sent: 0, waiting: 0 });
  expect([...turn.retryAt.keys()].sort()).toEqual(ids);
});

test("an install the due list did not name is asked as unknown, not as free of guests", async () => {
  const world = await homeAgent();
  const other = await world.installation("T2");
  const turn: WelcomeSweepTurn = { retryAt: new Map(), after: null };
  let moved = false;
  // The home moves to another install between the due list and the welcome.
  const racing = new Proxy(db, {
    get(target, property, receiver) {
      if (property !== "execute")
        return Reflect.get(target, property, receiver);
      return async (...args: Parameters<Database["execute"]>) => {
        const result = await target.execute(...args);
        if (!moved) {
          moved = true;
          await target
            .update(schema.surfaceBindings)
            .set({ installationId: other })
            .where(eq(schema.surfaceBindings.id, world.bindingId));
        }
        return result;
      };
    },
  });

  const enqueued: unknown[] = [];
  expect(await sweepOver(turn, racing, enqueued)({ limit: 5 })).toMatchObject({
    sent: 0,
    waiting: 1,
  });
  expect(moved).toBe(true);
  expect(enqueued).toEqual([]);
});

function loggerOf() {
  const lines: [string, string, unknown][] = [];
  return {
    lines,
    logger: {
      info: (message: string, fields?: unknown) =>
        void lines.push(["info", message, fields]),
      warn: (message: string, fields?: unknown) =>
        void lines.push(["warn", message, fields]),
    },
  };
}

test("a pass that welcomed says how many, and one that welcomed none says nothing", async () => {
  const sent = loggerOf();
  await slackWelcomeSweepStep(
    async () => ({ sent: 2, waiting: 1 }),
    sent.logger,
  );
  expect(sent.lines).toEqual([
    ["info", "Slack welcome sweep pass", { sent: 2, waiting: 1 }],
  ]);
  const none = loggerOf();
  await slackWelcomeSweepStep(
    async () => ({ sent: 0, waiting: 3 }),
    none.logger,
  );
  expect(none.lines).toEqual([]);
});

test("a pass that fails is logged and does not stop the pass it is a step of", async () => {
  const failed = loggerOf();
  await slackWelcomeSweepStep(async () => {
    throw new Error("db down");
  }, failed.logger);
  expect(failed.lines).toEqual([
    [
      "warn",
      "Slack welcome sweep pass failed",
      { error: new Error("db down") },
    ],
  ]);
});
