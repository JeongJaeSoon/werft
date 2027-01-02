import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  CONVERSATION_TURN_LEASE_MS,
  type ConversationTopicId,
  type ConversationTurnId,
  conversationCallKeySchema,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
} from "@werft-ai/contracts";
import {
  FOLLOW_UP_THREAD_QUIET_MS,
  type FollowUpRecord,
  type FollowUpTurnWrite,
  hashConversationCallToken,
  type QueuedConversationTurn,
  SecretKey,
} from "@werft-ai/platform";
import { createTempDatabase, type TempDatabase } from "@werft-ai/testkit";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { lockStopScope, stopChannelWork } from "../surface/channel-stop.ts";
import { closeSlackApp } from "../surface/slack-app-close.ts";
import { createPostgresSlackSourceMarkStore } from "../surface/slack-source-marks.ts";
import { endedConversationTurn } from "../testing/conversation-turn-ends.ts";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
  type FollowUpWorld,
  followUpArm,
  followUpArmInput,
  followUpDueSince,
  followUpHeld,
  followUpPlace,
  followUpPost,
  followUpThread,
  followUpTurn,
  followUpWorld,
} from "../testing/follow-ups.ts";
import { waitsOn } from "../testing/lock-wait.ts";
import { createPostgresConversationTurnQueue } from "./conversation-turn-queue.ts";
import { createPostgresFollowUpStore } from "./follow-ups.ts";

/**
 * Real PostgreSQL only: PGlite has a single connection, so it cannot show a
 * wake beside another wake, a set, a cancel, a stop or a runtime's take.
 * Opt in with QUEUE_DATABASE_URL.
 */
const databaseUrl = process.env.QUEUE_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const PASSES = 6;
const ROUNDS = 6;
const MINUTE = 60_000;
const NOTE = "check whether the pull request merged";
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

integration("waking follow-ups beside other writes on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;
  let world: FollowUpWorld;
  let place: { installationId: string; bindingId: string };
  let threads = 0;
  const store = () => createPostgresFollowUpStore(db);
  const queue = () => createPostgresConversationTurnQueue(db, key);

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "follow_up_wake" });
    pool = new Pool({ connectionString: database.url, max: PASSES + 2 });
    db = drizzle(pool, { schema }) as unknown as Database;
    world = await followUpWorld(db);
    place = await followUpPlace(db, world);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  /** A follow-up its decided arming turn set in a thread of its own, due a minute ago. */
  async function due(): Promise<{
    followUp: FollowUpRecord;
    topicId: ConversationTopicId;
  }> {
    threads += 1;
    const topicId = await followUpThread(
      db,
      world,
      `1700000000.${String(1_000 + threads).padStart(6, "0")}`,
    );
    const turnId = await followUpTurn(db, world, topicId);
    const armed = await followUpArm(db, followUpArmInput(world, turnId));
    if (armed.outcome !== "armed") throw new Error(armed.outcome);
    await endedConversationTurn(db, {
      turnId,
      end: {
        state: "decided",
        decision: "no_reply",
        reason: null,
        answer: null,
      },
    });
    await followUpDueSince(db, armed.followUp.id, MINUTE);
    return { followUp: armed.followUp, topicId };
  }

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

  const wake = (followUp: Pick<FollowUpRecord, "id">, turn = turnWrite()) =>
    store().wakeAtomic({
      id: followUp.id,
      workspaceId: world.workspaceId,
      attempt: 1,
      block: null,
      asker: null,
      sharing: "internal",
      late: false,
      dryRun: false,
      turn,
      claimMs: MINUTE,
    });

  /** The follow-up with the turn it woke waiting in its thread's line. */
  async function wokenInLine() {
    // The queue is one for the installation: no turn of a round before waits.
    await pool.query("DELETE FROM conversation_turn_queue");
    const { followUp, topicId } = await due();
    const turn = turnWrite();
    const woke = await wake(followUp, turn);
    if (woke.outcome !== "issued") throw new Error(woke.outcome);
    const at = new Date();
    const payload: QueuedConversationTurn = {
      turn_id: turn.turnId,
      scope: {
        workspace_id: world.workspaceId,
        agent_id: world.agentId,
        conversation_id: world.conversationId,
        topic_id: topicId,
      },
      model: turn.model,
      provider: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.invalid",
        auth: {
          kind: "egress_token",
          token: randomUUID(),
        },
      },
      call: { max_tokens: turn.maxTokens },
      input: { id: followUp.id, text: "the follow-up's input" },
      fresh_input: { id: randomUUID(), text: "the follow-up's input" },
    };
    const queued = await queue().enqueue(payload, {
      inputId: conversationInputIdSchema.parse(followUp.id),
      attempt: 1,
      priorityClass: "scheduled",
      requester: { kind: "agent", id: world.agentId },
      takeBy: new Date(at.getTime() + 30_000),
      now: at,
      leaseBy: new Date(at.getTime() + 10 * MINUTE),
    });
    if (queued !== "queued") throw new Error(queued);
    return { followUp, topicId, turnId: turn.turnId };
  }

  const take = () =>
    queue().lease({
      runtimeId: conversationRuntimeIdSchema.parse(randomUUID()),
      now: new Date(),
      leaseMs: CONVERSATION_TURN_LEASE_MS,
    });

  const tryOf = async (turnId: string) =>
    rowsOf<{
      state: string;
      end_reason: string | null;
      queue_state: string | null;
      queue_reason: string | null;
    }>(
      await db.execute(sql`
        SELECT t.state, t.end_reason, q.state AS queue_state,
          q.outcome->>'reason' AS queue_reason
        FROM conversation_turns t
        LEFT JOIN conversation_turn_queue q ON q.turn_id = t.id
        WHERE t.id = ${turnId}::uuid`),
    );

  /** The agent's own turns in the thread, by state. */
  const ownTurns = async (topicId: string) =>
    rowsOf<{ id: string; state: string; end_reason: string | null }>(
      await db.execute(sql`
        SELECT id::text AS id, state, end_reason FROM conversation_turns
        WHERE topic_id = ${topicId}::uuid AND requester_kind = 'agent'
        ORDER BY id`),
    );

  const followUps = async (topicId: string) =>
    rowsOf<{
      state: string;
      end_reason: string | null;
      note: string | null;
      woken_turn_id: string | null;
    }>(
      await db.execute(sql`
        SELECT state, end_reason, note, woken_turn_id::text AS woken_turn_id
        FROM conversation_follow_ups WHERE topic_id = ${topicId}::uuid
        ORDER BY state`),
    );

  const STOPPED_TRY = {
    state: "no_decision",
    end_reason: "interrupted",
    queue_state: "ended",
    queue_reason: "interrupted",
  };
  const TAKEN_TRY = {
    state: "running",
    end_reason: null,
    queue_state: "leased",
    queue_reason: null,
  };

  /** Rows whose foreign keys are not under test. */
  async function asReplica(text: string, values: unknown[]) {
    const client = await pool.connect();
    try {
      await client.query("SET session_replication_role = replica");
      await client.query(text, values);
    } finally {
      await client.query("SET session_replication_role = DEFAULT");
      client.release();
    }
  }

  /** A buffered post of the agent's, held for judgment in `channelId`. */
  async function buffered(channelId: string, ts: string): Promise<string> {
    const id = randomUUID();
    await asReplica(
      `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
         seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
         requester_id, body, buffer_expires_at)
       VALUES ($1, $2, $3, $4, 1, $5, $6, $7, 'slack_user', 'U0HELD', 'held',
         now() + interval '10 minutes')`,
      [
        id,
        world.workspaceId,
        world.agentId,
        randomUUID(),
        FOLLOW_UP_TEAM,
        channelId,
        ts,
      ],
    );
    return id;
  }

  /**
   * `run` beside what a channel's emergency stop and an agent's rollout
   * lowering do: the queue's lock first, then the buffer and outbox rows.
   * Another connection holds the queue until `run` waits on it, then takes
   * `rows` and commits. A `run` that took those rows before the queue waits
   * on that connection while it waits on `run`: a deadlock, or a lock_timeout.
   */
  async function besideQueueHolder<T>(
    run: () => Promise<T>,
    rows: (holder: PoolClient) => Promise<void>,
  ): Promise<T> {
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SET LOCAL lock_timeout = '5s'");
      await holder.query(
        "SELECT pg_advisory_xact_lock(hashtext('conversation_turn_queue'))",
      );
      const pid = (
        await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
      ).rows[0]?.pid;
      if (pid === undefined) throw new Error("no backend pid");
      let settled = false;
      const ran = run().finally(() => {
        settled = true;
      });
      ran.catch(() => {});
      expect(await waitsOn(db, pid, () => settled)).toBe(true);
      await rows(holder);
      await holder.query("COMMIT");
      return await ran;
    } finally {
      await holder.query("ROLLBACK").catch(() => {});
      holder.release();
    }
  }

  test("passes that wake one due follow-up at once write one turn of it: the others wait for its writer", async () => {
    const { followUp, topicId } = await due();
    const wakes = await Promise.all(
      Array.from({ length: PASSES }, () => wake(followUp)),
    );
    const issued = wakes.flatMap((woke) =>
      woke.outcome === "issued" ? [woke.turnId] : [],
    );
    expect(issued).toHaveLength(1);
    expect(wakes.filter((woke) => woke.outcome !== "issued")).toEqual(
      Array(PASSES - 1).fill({ outcome: "wait", on: "writer" }),
    );
    expect(await ownTurns(topicId)).toEqual([
      { id: issued[0] as string, state: "running", end_reason: null },
    ]);
    expect(await followUps(topicId)).toEqual([
      {
        state: "pending",
        end_reason: null,
        note: NOTE,
        woken_turn_id: issued[0] as string,
      },
    ]);
    const permits = rowsOf<{ count: string }>(
      await db.execute(sql`
        SELECT count(*)::text AS count FROM conversation_turn_permits p
        JOIN conversation_turns t ON t.id = p.turn_id
        WHERE t.topic_id = ${topicId}::uuid AND t.requester_kind = 'agent'`),
    );
    expect(permits).toEqual([{ count: "1" }]);
  });

  test.each([
    ["a moment short of a week", FOLLOW_UP_THREAD_QUIET_MS - 5_000, "pending"],
    ["a week", FOLLOW_UP_THREAD_QUIET_MS, "held"],
  ] as const)(
    "a woken turn's follow-up due %s after the last person's post is left %s",
    async (_when, agoMs, state) => {
      const { followUp, topicId } = await due();
      const turn = turnWrite();
      expect((await wake(followUp, turn)).outcome).toBe("issued");
      const next = await followUpArm(db, followUpArmInput(world, turn.turnId));
      if (next.outcome !== "armed") throw new Error(next.outcome);
      await endedConversationTurn(db, {
        turnId: turn.turnId,
        end: {
          state: "decided",
          decision: "reply",
          reason: null,
          answer: "still waiting for a review",
        },
      });
      await followUpDueSince(db, next.followUp.id, MINUTE);
      await followUpPost(db, world, {
        threadTs: `1700000000.${String(1_000 + threads).padStart(6, "0")}`,
        agoMs,
      });
      expect((await wake(next.followUp)).outcome).toBe(
        state === "held" ? "held" : "issued",
      );
      expect(
        (await followUps(topicId)).filter((row) => row.state !== "replaced"),
      ).toMatchObject([
        { state, end_reason: state === "held" ? "thread_quiet" : null },
      ]);
    },
  );

  test("a wake and a set again at once: no turn is left running for the one replaced, and the new one alone is pending", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const { followUp, topicId } = await due();
      const setter = await followUpTurn(db, world, topicId);
      const { holder } = await followUpHeld(db, setter);
      const [woke, set] = await Promise.all([
        wake(followUp),
        store().armAtomic({
          ...followUpArmInput(world, setter, { note: "the next note" }),
          holder,
        }),
      ]);
      expect(set).toMatchObject({ outcome: "armed", replacedNote: NOTE });
      // Written first, its turn was ended by the set; judged after, it is gone.
      expect(["issued", "gone"]).toContain(woke.outcome);
      expect(await ownTurns(topicId)).toEqual(
        woke.outcome === "issued"
          ? [
              {
                id: woke.turnId,
                state: "no_decision",
                end_reason: "interrupted",
              },
            ]
          : [],
      );
      expect(await followUps(topicId)).toEqual([
        {
          state: "pending",
          end_reason: null,
          note: "the next note",
          woken_turn_id: null,
        },
        {
          state: "replaced",
          end_reason: null,
          note: null,
          woken_turn_id: woke.outcome === "issued" ? woke.turnId : null,
        },
      ]);
    }
  });

  test("a wake and a person's cancel at once: the follow-up is cancelled and no turn of it is left running", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const { followUp, topicId } = await due();
      const [woke, cancelled] = await Promise.all([
        wake(followUp),
        store().cancelAtomic({
          workspaceId: world.workspaceId,
          target: { id: followUp.id },
          by: { kind: "person", userId: null },
        }),
      ]);
      expect(["issued", "gone"]).toContain(woke.outcome);
      // Written first, its turn was ended by the cancel; judged after, none was written.
      expect(cancelled?.turn).toBe(
        woke.outcome === "issued" ? "stopped" : "none",
      );
      expect(await ownTurns(topicId)).toEqual(
        woke.outcome === "issued"
          ? [
              {
                id: woke.turnId,
                state: "no_decision",
                end_reason: "interrupted",
              },
            ]
          : [],
      );
      expect(await followUps(topicId)).toEqual([
        {
          state: "cancelled",
          end_reason: "cancelled_by_person",
          note: null,
          woken_turn_id: woke.outcome === "issued" ? woke.turnId : null,
        },
      ]);
    }
  });

  test("a wake and an emergency stop of its channel at once: the follow-up is dropped, or the turn it wrote is ended by the stop", async () => {
    const stopPlace = {
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      installationId: place.installationId,
      channelId: FOLLOW_UP_CHANNEL,
    };
    for (let round = 0; round < ROUNDS; round++) {
      const { followUp, topicId } = await due();
      try {
        const [woke] = await Promise.all([
          wake(followUp),
          db.transaction(async (tx) => {
            const scope = await lockStopScope(tx, stopPlace, { kinds: false });
            await tx.execute(sql`
              UPDATE surface_bindings SET mode = 'off',
                emergency_stopped_at = now(), emergency_stop_reason = 'stop'
              WHERE id = ${place.bindingId}::uuid`);
            await stopChannelWork(
              tx,
              { ...stopPlace, installationIds: scope.installationIds },
              {
                now: new Date(),
                attempt: 1,
                principal: { ownerId: world.workspaceId },
              },
            );
          }),
        ]);
        expect(["issued", "dropped"]).toContain(woke.outcome);
        if (woke.outcome === "issued") {
          // The stop waited for the wake's write, then ended the turn.
          expect(await ownTurns(topicId)).toEqual([
            {
              id: woke.turnId,
              state: "no_decision",
              end_reason: "emergency_stopped",
            },
          ]);
          // The next pass judges it again, under the stop.
          expect(await wake(followUp)).toEqual({
            outcome: "dropped",
            reason: "agent_stopped",
            line: null,
          });
        } else {
          expect(woke).toEqual({
            outcome: "dropped",
            reason: "agent_stopped",
            line: null,
          });
          expect(await ownTurns(topicId)).toEqual([]);
        }
        expect(await followUps(topicId)).toMatchObject([
          { state: "dropped", end_reason: "agent_stopped", note: null },
        ]);
      } finally {
        await pool.query(
          `UPDATE surface_bindings SET mode = 'on',
             emergency_stopped_at = NULL, emergency_stop_reason = NULL
           WHERE id = $1`,
          [place.bindingId],
        );
      }
    }
  });

  test("a cancel and a runtime's take at once: the turn is ended unrun or handed out, never both, and the follow-up is cancelled either way", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const { followUp, topicId, turnId } = await wokenInLine();
      const [cancelled, taken] = await Promise.all([
        store().cancelAtomic({
          workspaceId: world.workspaceId,
          target: { id: followUp.id },
          by: { kind: "person", userId: null },
        }),
        take(),
      ]);
      if (taken === null) {
        expect(cancelled?.turn).toBe("stopped");
        expect(await tryOf(turnId)).toEqual([STOPPED_TRY]);
      } else {
        expect(taken.turn_id).toBe(turnId);
        expect(cancelled?.turn).toBe("already_started");
        expect(await tryOf(turnId)).toEqual([TAKEN_TRY]);
      }
      expect(await followUps(topicId)).toEqual([
        {
          state: "cancelled",
          end_reason: "cancelled_by_person",
          note: null,
          woken_turn_id: turnId,
        },
      ]);
      // Whichever came first, nothing is left to hand out.
      expect(await take()).toBeNull();
    }
  });

  test("people cancelling at once from the console a follow-up whose turn waits in the line: the try is ended once and never handed out, with one receipt", async () => {
    const { followUp, topicId, turnId } = await wokenInLine();
    const cancels = await Promise.all(
      Array.from({ length: PASSES }, () =>
        store().cancelAudited(
          { workspaceId: world.workspaceId, id: followUp.id, userId: null },
          {
            principal: { ownerId: world.workspaceId },
            receiptId: randomUUID(),
          },
        ),
      ),
    );
    expect(cancels.filter((cancel) => cancel?.receiptId != null)).toHaveLength(
      1,
    );
    expect(cancels.map((cancel) => cancel?.followUp.state)).toEqual(
      Array(PASSES).fill("cancelled"),
    );
    expect(await tryOf(turnId)).toEqual([STOPPED_TRY]);
    expect(await take()).toBeNull();
    const receipts = rowsOf<{ count: string }>(
      await db.execute(sql`
        SELECT count(*)::text AS count FROM receipts
        WHERE operation = 'cancel_follow_up'
          AND result->>'follow_up_id' = ${followUp.id}`),
    );
    expect(receipts).toEqual([{ count: "1" }]);
    expect(await followUps(topicId)).toEqual([
      {
        state: "cancelled",
        end_reason: "cancelled_by_person",
        note: null,
        woken_turn_id: turnId,
      },
    ]);
  });

  test("a set by another turn replaces a follow-up whose woken turn waits in the line: that try is ended once and never handed out, its old note not run on, and the new one alone is pending", async () => {
    const { followUp, topicId, turnId } = await wokenInLine();
    const setter = await followUpTurn(db, world, topicId);
    const set = await followUpArm(
      db,
      followUpArmInput(world, setter, { note: "the next note" }),
    );
    expect(set).toMatchObject({ outcome: "armed", replacedNote: NOTE });
    expect(await tryOf(turnId)).toEqual([STOPPED_TRY]);
    expect(await take()).toBeNull();
    // One try of the follow-up was ever in the line, and it ended there.
    const tries = rowsOf<{ state: string; count: string }>(
      await db.execute(sql`
        SELECT state, count(*)::text AS count FROM conversation_turn_queue
        WHERE input_id = ${followUp.id}::uuid GROUP BY state`),
    );
    expect(tries).toEqual([{ state: "ended", count: "1" }]);
    expect(await followUps(topicId)).toEqual([
      {
        state: "pending",
        end_reason: null,
        note: "the next note",
        woken_turn_id: null,
      },
      {
        state: "replaced",
        end_reason: null,
        note: null,
        woken_turn_id: turnId,
      },
    ]);
  });

  test("the woken turn a runtime took sets the next follow-up itself: it replaces the one that woke it and runs on untouched", async () => {
    const { topicId, turnId } = await wokenInLine();
    const taken = await take();
    expect(taken?.turn_id).toBe(turnId);
    const set = await followUpArm(
      db,
      followUpArmInput(world, turnId, { note: "the next note" }),
    );
    expect(set).toMatchObject({
      outcome: "armed",
      replacedNote: NOTE,
      followUp: { armedTurnId: turnId },
    });
    expect(await tryOf(turnId)).toEqual([TAKEN_TRY]);
    expect(await followUps(topicId)).toEqual([
      {
        state: "pending",
        end_reason: null,
        note: "the next note",
        woken_turn_id: null,
      },
      {
        state: "replaced",
        end_reason: null,
        note: null,
        woken_turn_id: turnId,
      },
    ]);
  });

  test("a set by another turn and a runtime's take at once: the waiting turn is ended unrun or handed out, never both", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const { topicId, turnId } = await wokenInLine();
      const setter = await followUpTurn(db, world, topicId);
      const { holder } = await followUpHeld(db, setter);
      const [set, taken] = await Promise.all([
        store().armAtomic({
          ...followUpArmInput(world, setter, { note: "the next note" }),
          holder,
        }),
        take(),
      ]);
      expect(set.outcome).toBe("armed");
      if (taken === null) {
        expect(await tryOf(turnId)).toEqual([STOPPED_TRY]);
      } else {
        expect(taken.turn_id).toBe(turnId);
        expect(await tryOf(turnId)).toEqual([TAKEN_TRY]);
      }
      expect(await take()).toBeNull();
    }
  });

  test("a deleted post and an emergency stop of its channel at once: the delete takes the queue before the post's buffered row, as the stop does, so neither waits on the other and its follow-up's waiting try ends", async () => {
    const { followUp, topicId, turnId } = await wokenInLine();
    // A post no other follow-up here rests on, so its mark stays its own.
    const ts = "1700000000.009001";
    await pool.query(
      "UPDATE conversation_follow_ups SET source_ts = $2 WHERE id = $1",
      [followUp.id, ts],
    );
    const held = await buffered(FOLLOW_UP_CHANNEL, ts);
    const recorded = await besideQueueHolder(
      () =>
        createPostgresSlackSourceMarkStore(db).markDeleted({
          workspaceId: world.workspaceId,
          teamId: FOLLOW_UP_TEAM,
          channelId: FOLLOW_UP_CHANNEL,
          ts,
          at: new Date(),
        }),
      async (stop) => {
        // As the stop, its channel turned off, drops the channel's buffer.
        const dropped = await stop.query(
          "DELETE FROM conversation_inputs WHERE id = $1",
          [held],
        );
        expect(dropped.rowCount).toBe(1);
      },
    );
    expect(recorded).toBe("recorded");
    expect(await tryOf(turnId)).toEqual([STOPPED_TRY]);
    expect(await followUps(topicId)).toEqual([
      {
        state: "dropped",
        end_reason: "source_deleted",
        note: null,
        woken_turn_id: turnId,
      },
    ]);
  }, 30_000);

  test("an app's close and its agent's rollout lowering at once: the close takes the queue before its outbox and buffer rows, as the lowering does, so neither waits on the other and its follow-up's waiting try ends", async () => {
    const { topicId, turnId } = await wokenInLine();
    const slackAppId = randomUUID();
    const post = randomUUID();
    await asReplica(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
         installation_id, kind, channel_id, thread_ts, body, dedupe_key)
       VALUES ($1, $2, $3, $4, $5, 'reply', $6, '', '{"text":"hi"}', $7)`,
      [
        post,
        world.workspaceId,
        world.agentId,
        slackAppId,
        place.installationId,
        FOLLOW_UP_CHANNEL,
        `close-${post}`,
      ],
    );
    // In a channel the agent is not bound in: the close drops it too.
    const held = await buffered("C0UNBOUND", "1700000000.009002");
    const closed = await besideQueueHolder(
      () =>
        db.transaction((tx) =>
          // Slack's id unknown: the world's install and binding stay.
          closeSlackApp(tx, {
            workspaceId: world.workspaceId,
            slackAppId,
            appId: null,
            agentId: world.agentId,
            closedBy: null,
          }),
        ),
      async (lowering) => {
        // As the lowering drops the agent's buffer, and a stop its posts.
        const dropped = await lowering.query(
          "DELETE FROM conversation_inputs WHERE id = $1",
          [held],
        );
        expect(dropped.rowCount).toBe(1);
        const cancelled = await lowering.query(
          `UPDATE slack_outbox SET status = 'failed',
             error_code = 'emergency_stopped'
           WHERE id = $1 AND status = 'pending'`,
          [post],
        );
        expect(cancelled.rowCount).toBe(1);
      },
    );
    expect(closed).toMatchObject({ outbox: 0, buffered: 0 });
    expect(await tryOf(turnId)).toEqual([STOPPED_TRY]);
    expect(await followUps(topicId)).toEqual([
      {
        state: "dropped",
        end_reason: "channel_unreachable",
        note: null,
        woken_turn_id: turnId,
      },
    ]);
  }, 30_000);
});
