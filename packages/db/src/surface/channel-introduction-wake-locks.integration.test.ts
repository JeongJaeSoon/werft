import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ConversationTurnId,
  conversationCallKeySchema,
} from "@werft-ai/contracts";
import {
  type FollowUpTurnWrite,
  hashConversationCallToken,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentIdentities,
  agents,
  conversationRuntimeTokens,
  slackApps,
  slackInstallations,
  surfaceBindings,
  workspaces,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { backendPid } from "../testing/lock-wait.ts";
import { createPostgresChannelIntroductionTurns } from "./channel-introduction-turns.ts";
import { createPostgresChannelIntroductionStore } from "./channel-introductions.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;
const CHANNEL = "C0WAKELOCK";

// Two passes waking the same introduction both share the agent's row before
// either takes the introduction's. Whoever then raises its hold on the agent
// waits for the other's share, which waits for the introduction: a deadlock,
// unless the first takes the stronger lock before any share.
integration("two wakes of one introduction on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;
  let counter = 0;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "wake_locks_it" });
    // A deadlock (40P01) or an unexpected wait fails here, not past the test.
    pool = new Pool({
      connectionString: database.url,
      max: 6,
      options: "-c lock_timeout=10000",
    });
    db = drizzle(pool, { schema }) as unknown as Database;
    // The conversation runtime a first day waits for.
    await db.insert(conversationRuntimeTokens).values({
      id: randomUUID(),
      seat: "seat",
      tokenHash: Buffer.from(randomUUID()),
      origin: "env",
      reportedAt: new Date(),
    });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const turns = () =>
    createPostgresChannelIntroductionTurns(db, {
      noticeText: () => "notice",
      openForMs: async () => 60_000,
      greetingText: () => "greeting",
    });

  const turnWrite = (): FollowUpTurnWrite => {
    const turnId = randomUUID() as ConversationTurnId;
    return {
      turnId,
      tokenHash: hashConversationCallToken(randomUUID()),
      releaseId: null,
      connectionId: "conn-messages",
      path: "/v1/messages",
      model: "claude-haiku-4-5",
      maxTokens: 256,
      maxRequestBytes: 4_096,
      callKey: conversationCallKeySchema.parse(`${turnId}:m2`),
      ttlMs: 180_000,
    };
  };

  /** A new agent with its app installed and a public channel's queued invite. */
  async function world() {
    counter += 1;
    const workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-wake-${counter}`, name: "ws" });
    const agentId = randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `wake-${counter}`,
      name: "agent",
      conversationShadowAwaitsInvite: true,
    });
    const appId = `A0WAKE${counter}`;
    await db.insert(slackApps).values({
      id: randomUUID(),
      workspaceId,
      kind: "agent",
      agentId,
      state: "created",
      appId,
      clientId: `${counter}.5`,
      redirectUrl: "https://console.example/cb",
    });
    const installationId = randomUUID();
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId,
      appId,
      teamId: `T0WAKE${counter}`,
    });
    await db.insert(agentIdentities).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      provider: "slack_bot",
      installationId,
      externalPrincipalId: `U0BOT${counter}`,
      credentialRef: `slack/bot-${counter}`,
    });
    await db.insert(surfaceBindings).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: CHANNEL,
      surfaceKind: "public_channel",
      mode: "on",
      listen: "free",
      membership: "joined",
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
    const claimed = await createPostgresChannelIntroductionStore(db).claim({
      installationId,
      channelId: CHANNEL,
      inviterSlackUserId: "U0PERSON",
    });
    if (claimed !== "queued") throw new Error(claimed);
    const intro = (await turns().due(1_000)).find(
      (found) => found.installationId === installationId,
    );
    if (intro === undefined) throw new Error("not due");
    const placed = await turns().placeAtomic(intro);
    if (placed === null) throw new Error("not placed");
    return { agentId, installationId, wake: { ...intro, ...placed } };
  }

  /**
   * Both wakes are blocked, not merely started. The second one waits on the
   * first (tuple lock, or the agent row), not on the gate, so count every
   * waiting backend of this database but the gate.
   */
  async function bothWaitOn(gatePid: number) {
    const until = Date.now() + 10_000;
    while (Date.now() < until) {
      const waiting = rowsOf<{ n: number }>(
        await db.execute(sql`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> ${gatePid}::int
            AND cardinality(pg_blocking_pids(pid)) > 0`),
      )[0]?.n;
      if (waiting === 2) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("the two wakes never both waited on the introduction");
  }

  /**
   * Both wakes of the introduction started while another connection holds its
   * row, so each has taken what it takes of the agent before either can go on.
   */
  async function wokenTwice(w: Awaited<ReturnType<typeof world>>) {
    const gate = await pool.connect();
    try {
      await gate.query("BEGIN");
      const gatePid = await backendPid(
        drizzle(gate, { schema }) as unknown as Database,
      );
      await gate.query(
        "SELECT 1 FROM channel_introductions WHERE installation_id = $1 AND channel_id = $2 FOR UPDATE",
        [w.installationId, CHANNEL],
      );
      const wakes = [0, 1].map(() =>
        turns().wakeAtomic({
          intro: w.wake,
          sources: [],
          turn: turnWrite(),
        }),
      );
      const settled = Promise.allSettled(wakes);
      await bothWaitOn(gatePid);
      await gate.query("COMMIT");
      return await settled;
    } finally {
      await gate.query("ROLLBACK").catch(() => {});
      gate.release();
    }
  }

  const receipts = async (agentId: string) =>
    rowsOf<{ before: string; after: string }>(
      await db.execute(sql`
        SELECT result->>'before' AS before, result->>'after' AS after
        FROM receipts
        WHERE operation = 'set_conversation_rollout'
          AND target_ref->'resource'->>'id' = ${agentId}`),
    );

  test("an agent still waiting for its first invite: both finish with no deadlock, one issues, and one receipt has it answer when called", async () => {
    const w = await world();
    const settled = await wokenTwice(w);
    expect(settled.map((s) => s.status)).toEqual(["fulfilled", "fulfilled"]);
    const outcomes = settled
      .flatMap((s) => (s.status === "fulfilled" ? [s.value.outcome] : []))
      .sort();
    expect(outcomes).toEqual(["issued", "moved"]);
    expect(await receipts(w.agentId)).toEqual([{ before: "off", after: "on" }]);
    const [agent] = await db
      .select({
        rollout: agents.conversationRollout,
        awaitsInvite: agents.conversationShadowAwaitsInvite,
      })
      .from(agents)
      .where(eq(agents.id, w.agentId));
    expect(agent).toEqual({ rollout: "on", awaitsInvite: false });
  }, 30_000);

  test("an agent already on: both finish with no deadlock, one issues, and no receipt is written", async () => {
    const w = await world();
    await db
      .update(agents)
      .set({
        conversationRollout: "on",
        conversationShadowAwaitsInvite: false,
        conversationShadowSince: null,
      })
      .where(eq(agents.id, w.agentId));
    const settled = await wokenTwice(w);
    expect(settled.map((s) => s.status)).toEqual(["fulfilled", "fulfilled"]);
    const outcomes = settled
      .flatMap((s) => (s.status === "fulfilled" ? [s.value.outcome] : []))
      .sort();
    expect(outcomes).toEqual(["issued", "moved"]);
    expect(await receipts(w.agentId)).toEqual([]);
    const [agent] = await db
      .select({ rollout: agents.conversationRollout })
      .from(agents)
      .where(eq(agents.id, w.agentId));
    expect(agent).toEqual({ rollout: "on" });
  }, 30_000);
});
