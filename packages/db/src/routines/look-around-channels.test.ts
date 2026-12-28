import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationDecision,
  type ConversationTurnId,
  conversationCallKeySchema,
  conversationIdSchema,
  conversationRuntimeIdSchema,
  conversationTurnLeaseIdSchema,
  type RoutineTimeZone,
  type SessionId,
} from "@werft-ai/contracts";
import {
  type AgentChannel,
  createChannelReads,
  hashConversationCallToken,
  LOOK_AROUND_CHANNEL_DAY_MS,
  type LookAroundChannel,
  lookAroundRunInput,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationReadToolStore } from "../conversations/conversation-read-tools.ts";
import { createPostgresChannelReadStore } from "../conversations/turn-channel-reads.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  channelContexts,
  conversations,
  conversationTurns,
  deletedSources,
  hiddenConversations,
  lookAroundChannels,
  users,
} from "../schema.ts";
import { clockOfConversationTurn } from "../surface/turn-clock.ts";
import {
  type RoutineWorld,
  RUN_READER,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { tablesHolding } from "../testing/tables-holding.ts";
import { createPostgresLookAroundChannels } from "./look-around-channels.ts";
import { createPostgresRoutineStore } from "./routine-store.ts";

const TEAM = "T0LOOK";
const FINDING = { text: "The login page fails.", posts: ["100.000001"] };
const OTHER = {
  text: "Exports time out.",
  posts: ["100.000002", "100.000003"],
};

describe("the channels of a look-around run on PostgreSQL", () => {
  let client: PGlite;
  let db: Database;
  let world: RoutineWorld;
  const home = conversationIdSchema.parse(randomUUID());

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    world = await routineWorld(db);
    await db.insert(channelContexts).values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      teamId: TEAM,
      channelId: "C1",
    });
    await db.insert(conversations).values({
      id: home,
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      kind: "channel",
      teamId: TEAM,
      channelId: "C1",
    });
  }, 60_000);
  afterAll(() => client.close());

  const store = () => createPostgresLookAroundChannels(db);

  /** An open run of a routine that watches `C0SUPPORT`. */
  async function opened(input: Parameters<typeof routineInput>[1] = {}) {
    const source = {
      id: randomUUID(),
      kind: "channel" as const,
      channelId: "C0SUPPORT",
    };
    const routines = createPostgresRoutineStore(db);
    const routine = await routines.create(
      routineInput(world, {
        kind: "look_around",
        sources: [source],
        ...input,
      }),
    );
    const claimed = await routines.claim(
      () => ({ start: Date.now(), skipped: null, nextRunAt: null }),
      { routineId: routine.id },
    );
    const run = claimed?.run;
    if (run == null) throw new Error("no run");
    const read = async (): Promise<LookAroundChannel> => {
      const [channel] = await store().channels(
        { id: run.id, workspaceId: world.workspaceId, teamId: TEAM },
        [source],
      );
      if (channel === undefined) throw new Error("no channel");
      return channel;
    };
    return { routines, routine, run, read };
  }

  function wake(channel: LookAroundChannel) {
    const turnId = randomUUID() as ConversationTurnId;
    return store().wakeAtomic({
      channel,
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      installationId: world.installationId,
      conversationId: home,
      turn: {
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
      },
    });
  }

  /** Its turn leased to a runtime, as the tools admit it. */
  async function leased(channel: LookAroundChannel) {
    const { turnId } = channel;
    if (turnId === null) throw new Error("no turn");
    const lease = {
      turnId,
      leaseId: conversationTurnLeaseIdSchema.parse(randomUUID()),
      runtimeId: conversationRuntimeIdSchema.parse(randomUUID()),
    };
    await db.execute(sql`
      INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
        state, take_by, take_ms, lease_id, runtime_id, lease_expires_at)
      SELECT id, ${randomUUID()}::uuid, 1, topic_id, 'leased', now(), 0,
        ${lease.leaseId}::uuid, ${lease.runtimeId}::uuid,
        now() + interval '150 seconds'
      FROM conversation_turns WHERE id = ${turnId}::uuid`);
    return lease;
  }

  /** A run whose channel's turn ended with `decision`. */
  async function decided(decision: ConversationDecision) {
    const o = await opened();
    expect((await wake(await o.read())).outcome).toBe("issued");
    const channel = await o.read();
    const lease = await leased(channel);
    expect(
      await createPostgresConversationReadToolStore(db).recordDecision({
        ...lease,
        decision,
      }),
    ).toEqual({ outcome: "recorded", state: "decided" });
    return { ...o, turnId: lease.turnId };
  }
  const report = (
    findings = [FINDING, OTHER],
  ): Extract<ConversationDecision, { tool: "report_channel" }> => ({
    tool: "report_channel",
    findings,
    reason: "channel_report",
  });

  test("a turn is written once for each try, the agent's own, and its tools know the one channel it may read", async () => {
    const { read } = await opened();
    const queued = await read();
    expect(queued).toMatchObject({ state: "queued", attempt: 0, turnId: null });
    const woke = await wake(queued);
    expect(woke.outcome).toBe("issued");
    expect(await wake(queued)).toEqual({ outcome: "moved" });
    const channel = await read();
    expect(channel).toMatchObject({ state: "turn_queued", attempt: 1 });
    const admitted = await createPostgresConversationReadToolStore(db).admit({
      ...(await leased(channel)),
      tool: "read_channel",
      now: new Date(),
    });
    expect(admitted).toMatchObject({
      outcome: "admitted",
      turn: {
        requester: { kind: "agent", id: world.agentId },
        thread: null,
        channelReport: { channelId: "C0SUPPORT" },
      },
    });
    if (admitted.outcome !== "admitted") throw new Error("not admitted");
    expect(admitted.turn.channelReport?.since.getTime()).toBe(
      channel.createdAt - LOOK_AROUND_CHANNEL_DAY_MS,
    );
  });

  test("a stopped agent's turn is not written", async () => {
    const { read } = await opened();
    const stopper = randomUUID();
    await db
      .insert(users)
      .values({ id: stopper, email: `${stopper}@x`, displayName: "A person" });
    const set = (values: Partial<typeof agents.$inferInsert>) =>
      db.update(agents).set(values).where(eq(agents.id, world.agentId));
    await set({
      status: "paused",
      emergencyStoppedAt: new Date(),
      emergencyStoppedBy: stopper,
      emergencyStopReason: "stop",
    });
    expect(await wake(await read())).toEqual({ outcome: "moved" });
    await set({
      status: "active",
      emergencyStoppedAt: null,
      emergencyStoppedBy: null,
      emergencyStopReason: null,
    });
  });

  test("[보안] what the turn found is kept for its run alone, and no longer than until the run's session has it or the run is over", async () => {
    for (const end of ["session", "ended", "skipped"] as const) {
      const { routines, run, turnId, read } = await decided(report());
      expect((await read()).findings).toEqual([FINDING, OTHER]);
      const [turn] = await db
        .select()
        .from(conversationTurns)
        .where(eq(conversationTurns.id, turnId));
      expect(JSON.stringify(turn)).not.toContain(FINDING.text);
      if (end === "session") {
        await routines.attachRunSession(run.id, {
          sessionId: world.sessionId,
          turnSequence: 1,
          sessionTokensAtStart: 0,
          noticeTs: null,
        });
      } else if (end === "ended") {
        await routines.finishRun(run.id, "ended");
      } else {
        await routines.skipRun(run.id, "server_down");
      }
      expect((await read()).findings).toEqual([]);
    }
  });

  test("[보안] a post its turn read is in no table, before it reported and after, and the run's session is told what was found alone", async () => {
    const marker = `marker-${randomUUID()}`;
    const ts = `${Math.floor(Date.now() / 1000) - 60}.000100`;
    const { routine, read } = await opened();
    await wake(await read());
    const lease = await leased(await read());
    const turns = createPostgresConversationReadToolStore(db);
    const admitted = await turns.admit({
      ...lease,
      tool: "read_channel",
      now: new Date(),
    });
    if (admitted.outcome !== "admitted") throw new Error("not admitted");
    const reads = createChannelReads({
      timeZoneOf: async () => null,
      gate: {
        judge: async (_turn, channelId) => ({
          outcome: "open",
          channel: { teamId: TEAM, channelId } as AgentChannel,
        }),
        searchRefusal: async () => "search_off",
        foundRefusal: async () => null,
      },
      store: createPostgresChannelReadStore(db),
      openPass: async () => null,
      turns,
      posts: {
        channelIdOf: async () => "C0SUPPORT",
        posts: async () => ({
          outcome: "read",
          name: "support",
          posts: [
            {
              ts,
              author: { kind: "person", slackUserId: "U0PERSON" },
              text: marker,
            },
          ],
          withheld: 0,
          earlierBefore: null,
        }),
        search: async () => {
          throw new Error("a report does not search");
        },
      },
    });
    expect(
      await reads.call(admitted.turn, {
        tool: "read_channel",
        args: { channel: "support" },
      }),
    ).toMatchObject({
      outcome: "read",
      text: expect.stringContaining(marker),
    });
    // The search of the tables does find what is kept: where the post is.
    expect(await tablesHolding(client, ts)).not.toEqual([]);
    expect(await tablesHolding(client, marker)).toEqual([]);
    const found = { text: "The login page fails.", posts: [ts] };
    await turns.recordDecision({ ...lease, decision: report([found]) });
    const told = await store().turnOf(lease.turnId);
    if (!told?.read) throw new Error("its turn told nothing");
    await store().finish(await read(), { state: "read", ...told.read });
    expect(await tablesHolding(client, marker)).toEqual([]);
    const input = lookAroundRunInput(routine, [], [await read()]);
    expect(input).toContain(found.text);
    expect(input).not.toContain(marker);
  });

  test("[보안] a report that comes after its run ended, was skipped or has its session keeps nothing", async () => {
    for (const end of ["failed", "skipped", "session"] as const) {
      const o = await opened();
      await wake(await o.read());
      const lease = await leased(await o.read());
      if (end === "failed") {
        await o.routines.finishRun(o.run.id, "failed", "failed");
      } else if (end === "skipped") {
        await o.routines.skipRun(o.run.id, "server_down");
      } else {
        await o.routines.attachRunSession(o.run.id, {
          sessionId: world.sessionId,
          turnSequence: 1,
          sessionTokensAtStart: 0,
          noticeTs: null,
        });
      }
      await createPostgresConversationReadToolStore(db).recordDecision({
        ...lease,
        decision: report(),
      });
      const [row] = await db
        .select()
        .from(lookAroundChannels)
        .where(eq(lookAroundChannels.runId, o.run.id));
      expect([end, row?.findings]).toEqual([end, []]);
    }
  });

  test("[보안] a line that rests on a post deleted since is not handed on", async () => {
    const { read } = await decided(report());
    await db.insert(deletedSources).values({
      workspaceId: world.workspaceId,
      teamId: TEAM,
      channelId: "C0SUPPORT",
      ts: "100.000003",
      deletedAt: new Date(),
    });
    expect((await read()).findings).toEqual([FINDING]);
    await db.delete(deletedSources);
  });

  test("[보안] a line that rests on a post of a hidden thread is not handed on", async () => {
    const { read } = await decided(report());
    const hide = (
      slackChannelId: string,
      slackThreadTs: string,
      workspaceId = world.workspaceId,
    ) =>
      db.insert(hiddenConversations).values({
        id: randomUUID(),
        workspaceId,
        sessionId: randomUUID() as SessionId,
        slackTeamId: TEAM,
        slackChannelId,
        slackThreadTs,
        state: "hidden",
        reason: "sensitive",
        hiderSaw: true,
        hiddenAt: new Date(),
      });
    await hide("C0OTHER", "100.000001");
    await hide("C0SUPPORT", "100.000001", randomUUID());
    expect((await read()).findings).toEqual([FINDING, OTHER]);
    await hide("C0SUPPORT", "100.000003");
    expect((await read()).findings).toEqual([FINDING]);

    // A reply, by the thread it is in.
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      const topicId = randomUUID();
      const own = sql`${world.workspaceId}::uuid, ${world.agentId}::uuid`;
      await tx.execute(sql`
        INSERT INTO conversation_topics (id, workspace_id, agent_id,
          conversation_id, conversation_kind, slack_team_id, slack_channel_id,
          slack_thread_ts)
        VALUES (${topicId}::uuid, ${own}, ${home}::uuid, 'channel', ${TEAM},
          'C0SUPPORT', '100.000000')`);
      await tx.execute(sql`
        INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
          seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
          requester_id, turn_id)
        VALUES (gen_random_uuid(), ${own}, ${topicId}::uuid, 1, ${TEAM},
          'C0SUPPORT', '100.000001', 'slack_user', 'U1', 1)`);
    });
    expect((await read()).findings).toEqual([FINDING]);
    await hide("C0SUPPORT", "100.000000");
    expect((await read()).findings).toEqual([]);
    await db.delete(hiddenConversations);
  });

  test("[보안] a channel skipped after it was read keeps none of what was found", async () => {
    const { read } = await decided(report());
    await store().finish(await read(), {
      state: "skipped",
      reason: "outsiders_here",
    });
    const [row] = await db
      .select()
      .from(lookAroundChannels)
      .where(eq(lookAroundChannels.runId, (await read()).runId));
    expect(row).toMatchObject({
      state: "skipped",
      reason: "outsiders_here",
      findings: [],
    });
  });

  test("what its turn read is told apart from a read refused, and from none", async () => {
    const reads = createPostgresChannelReadStore(db);
    const now = new Date();
    for (const refused of [null, "channel_off", undefined] as const) {
      const { read } = await opened();
      await wake(await read());
      const { turnId } = await read();
      if (turnId === null) throw new Error("no turn");
      if (refused !== undefined) {
        await reads.record(turnId, {
          channel: { teamId: TEAM, id: "C0SUPPORT", name: "support" },
          method: "history",
          since: now,
          until: now,
          posts: refused === null ? 12 : 0,
          refused,
        });
      }
      expect((await store().turnOf(turnId))?.read ?? null).toEqual(
        refused === null ? { name: "support", posts: 12 } : null,
      );
    }
    expect(await store().turnOf(randomUUID() as ConversationTurnId)).toBeNull();
  });

  test("the run's record says how each channel went, and never what was found", async () => {
    const { routines, routine, read } = await decided(report());
    await store().finish(await read(), {
      state: "read",
      name: "support",
      posts: 12,
    });
    const page = await routines.runPage(routine.id, {
      viewer: RUN_READER,
      size: 10,
    });
    expect(page.runs.map(({ channels }) => channels)).toEqual([
      [
        {
          channelId: "C0SUPPORT",
          name: "support",
          state: "read",
          reason: null,
          posts: 12,
        },
      ],
    ]);
    expect(JSON.stringify(page)).not.toContain(FINDING.text);
  });

  test("the turn that reads a channel is on the clock of the run's routine, asked again as well", async () => {
    const { read } = await opened({
      timeZone: "Asia/Tokyo" as RoutineTimeZone,
    });
    const clockNow = async () => {
      const { turnId, attempt } = await read();
      if (turnId === null) throw new Error("no turn");
      return {
        turnId,
        attempt,
        clock: await clockOfConversationTurn(db, turnId),
      };
    };
    const clock = { timeZone: "Asia/Tokyo" };
    await wake(await read());
    const first = await clockNow();
    expect(first).toMatchObject({ attempt: 1, clock });
    await store().requeue(await read());
    await wake(await read());
    const second = await clockNow();
    expect(second).toMatchObject({ attempt: 2, clock });
    expect(second.turnId).not.toBe(first.turnId);
  });

  test("a try that read nothing goes back to be asked again, and a row moved since is left as it is", async () => {
    const { read } = await opened();
    const queued = await read();
    await wake(queued);
    const asked = await read();
    await store().requeue(asked);
    expect(await read()).toMatchObject({ state: "queued", attempt: 1 });
    await store().finish(asked, { state: "skipped", reason: "unavailable" });
    expect(await read()).toMatchObject({ state: "queued", reason: null });
  });
});
