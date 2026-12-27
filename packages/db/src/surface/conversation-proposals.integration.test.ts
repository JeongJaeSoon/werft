import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ConversationTopicId,
  type ConversationTurnId,
  conversationCallKeySchema,
  conversationIdSchema,
  TASK_PROPOSAL_OPEN_FOR_MS,
  type TaskProposalId,
} from "@werft-ai/contracts";
import { hashConversationCallToken } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresAgentEmergencyStopStore } from "../agents/agent-emergency-stop.ts";
import { createPostgresWorkspaceEmergencyStopStore } from "../agents/workspace-emergency-stop.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { fixtureTeamSql } from "../testing/fixture-team.ts";
import { backendPid, waitsOn } from "../testing/lock-wait.ts";
import { idOf, person } from "../testing/people.ts";
import { routineInput } from "../testing/routines.ts";
import { issueTurnPermit } from "../testing/turn-permit.ts";
import { createPostgresConversationProposals } from "./conversation-proposals.ts";
import { createPostgresConversationReplies } from "./conversation-replies.ts";
import {
  createPostgresLookAroundPosts,
  lookAroundProposalKey,
} from "./look-around-posts.ts";
import { linkTaskEnded } from "./session-link-openers.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { createPostgresSurfaceBindingStore } from "./surface-bindings.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

// Two turns of one thread may end on a proposal at the same moment: each
// would read the thread with no open proposal and open its own. The thread's
// lock makes them judge it in turn. It takes a second connection to show.
integration("task proposals of one thread at once on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;
  let workspaceId: string;
  let agentId: string;
  let installationId: string;
  let conversationId: string;
  const bindingId = randomUUID();
  const TEAM = "T0PROPOSE";
  const CHANNEL = "C0PROPOSE";
  let count = 0;
  // Posted now, each its own message.
  const nextTs = () => {
    count += 1;
    return `${Math.floor(Date.now() / 1000)}.${String(count).padStart(6, "0")}`;
  };

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "task_proposals_it" });
    // A deadlock or a wait it should not have fails here, not past the test.
    pool = new Pool({
      connectionString: database.url,
      max: 6,
      options: "-c lock_timeout=5000",
    });
    db = drizzle(pool, { schema }) as unknown as Database;
    workspaceId = randomUUID();
    await pool.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
      [workspaceId, `ws-${workspaceId.slice(0, 8)}`],
    );
    agentId = randomUUID();
    await pool.query(
      withAdminTeam(
        "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status, conversation_rollout) VALUES ($1, $2, $3, 'proposer', 'proposer', 'active', 'on')",
      ),
      [agentId, workspaceId, await fixtureTeamSql(pool, workspaceId)],
    );
    installationId = randomUUID();
    conversationId = randomUUID();
    // An app and team are installed once across workspaces.
    const appId = `A0${installationId.slice(0, 8)}`;
    await unchecked(async (query) => {
      await query(
        "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, $3, $4)",
        [installationId, workspaceId, appId, TEAM],
      );
      await query(
        "INSERT INTO slack_apps (id, workspace_id, kind, state, redirect_url, app_id, client_id, agent_id) VALUES ($1, $2, 'agent', 'created', 'https://console.example/slack', $3, 'client', $4)",
        [randomUUID(), workspaceId, appId, agentId],
      );
      await query(
        "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES ($1, $2, $3, 'channel', $4, $5)",
        [conversationId, workspaceId, agentId, TEAM, CHANNEL],
      );
      // The channel hears every message: a proposal is posted there.
      await query(
        `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
           installation_id, external_surface_id, surface_kind, mode, listen,
           ceiling_actions, ceiling_disclosure, status)
         VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free',
           '{}', 'full', 'ready')`,
        [bindingId, workspaceId, agentId, installationId, CHANNEL],
      );
    });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  /** Rows whose other references are not under test, on one connection. */
  async function unchecked(
    work: (
      query: (text: string, values: unknown[]) => Promise<unknown>,
    ) => Promise<void>,
  ) {
    const client = await pool.connect();
    try {
      await client.query("SET session_replication_role = replica");
      await work((text, values) => client.query(text, values));
    } finally {
      await client.query("SET session_replication_role = DEFAULT");
      client.release();
    }
  }

  /** A thread with two of the agent's own turns, each ended on a proposal. */
  async function threadOfTwo() {
    const topicId = randomUUID();
    const turns = [
      randomUUID() as ConversationTurnId,
      randomUUID() as ConversationTurnId,
    ];
    await unchecked(async (query) => {
      await query(
        "INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts) VALUES ($1, $2, $3, $4, 'channel', $5, $6, $7)",
        [
          topicId,
          workspaceId,
          agentId,
          conversationId,
          TEAM,
          CHANNEL,
          nextTs(),
        ],
      );
      for (const turnId of turns) {
        const sourceTs = nextTs();
        await query(
          `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, decision, decision_reason, answer_text, task_draft, sources, slack_installation_id, ended_at)
           VALUES ($1, $2, $3, $4, $5, 'm2', 'decided', 'agent', $6, 'propose_task', 'reports of a failure', 'I can look into it.', $7::jsonb, $8::jsonb, $9, now())`,
          [
            turnId,
            workspaceId,
            agentId,
            conversationId,
            topicId,
            agentId,
            JSON.stringify({
              goal: "fix it",
              doneWhen: "green",
              repository: null,
            }),
            JSON.stringify({
              direct: [{ team_id: TEAM, channel_id: CHANNEL, ts: sourceTs }],
              inherited: [],
            }),
            installationId,
          ],
        );
        await query(
          `INSERT INTO conversation_judgments (id, workspace_id, agent_id, conversation_id, grade, slack_team_id, slack_channel_id, refs, prompt_version, outcome, decision, reason, target_ts, turn_id, judged_at)
           VALUES ($1, $2, $3, $4, 'buffer_m1', $5, $6, ARRAY[$7], 1, 'judged', 'speak', 'needs_agent', $7, $8, now())`,
          [
            randomUUID(),
            workspaceId,
            agentId,
            conversationId,
            TEAM,
            CHANNEL,
            sourceTs,
            turnId,
          ],
        );
      }
    });
    return { topicId, turns };
  }

  const proposals = () =>
    createPostgresConversationProposals(db, {
      openForMs: async () => TASK_PROPOSAL_OPEN_FOR_MS,
    });

  /** What the thread holds once both effects ran. */
  async function threadNow(thread: {
    topicId: string;
    turns: ConversationTurnId[];
  }) {
    const open = rowsOf<{ turn_id: string }>(
      await db.execute(sql`
        SELECT turn_id FROM task_proposals
        WHERE topic_id = ${thread.topicId}::uuid AND state = 'open'`),
    );
    const posts = rowsOf<{ conversation_turn_id: string }>(
      await db.execute(sql`
        SELECT conversation_turn_id FROM slack_outbox
        WHERE kind = 'task_proposal'
          AND conversation_turn_id IN (${thread.turns[0]}::uuid, ${thread.turns[1]}::uuid)`),
    );
    return {
      open: open.map((row) => row.turn_id),
      posts: posts.map((row) => row.conversation_turn_id),
    };
  }

  test("two turns of one thread proposing at once wait on the thread's lock in turn: one proposal opens with its post, the other finds it open", async () => {
    const thread = await threadOfTwo();
    const holder = await pool.connect();
    let settled = 0;
    try {
      await holder.query("BEGIN");
      const pid = (
        await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
      ).rows[0]?.pid;
      if (pid === undefined) throw new Error("no backend pid");
      // The lock the store takes for the thread before it reads it.
      await holder.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [`task_proposals:${thread.topicId}`],
      );
      const both = thread.turns.map((turnId) =>
        proposals()
          .propose(turnId)
          .finally(() => {
            settled += 1;
          }),
      );
      // Both wait on it: neither read the thread ahead of the lock.
      let waiting = 0;
      for (const until = Date.now() + 10_000; Date.now() < until; ) {
        waiting =
          rowsOf<{ waiting: number }>(
            await db.execute(sql`
              SELECT count(*)::int AS waiting FROM pg_stat_activity
              WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`),
          )[0]?.waiting ?? 0;
        if (waiting === 2 || settled > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect({ waiting, settled }).toEqual({ waiting: 2, settled: 0 });
      await holder.query("COMMIT");
      expect((await Promise.all(both)).sort()).toEqual([
        "open_proposal",
        "proposed",
      ]);
    } finally {
      await holder.query("ROLLBACK").catch(() => {});
      holder.release();
    }
    const now = await threadNow(thread);
    expect(now.open).toHaveLength(1);
    // The post is the open proposal's turn's, and the only one.
    expect(now.posts).toEqual(now.open);
  }, 30_000);

  test("a proposal that meets a mute being written waits for it and posts nothing", async () => {
    const thread = await threadOfTwo();
    const turnId = thread.turns[0] as ConversationTurnId;
    const muting = await pool.connect();
    try {
      await muting.query("BEGIN");
      await muting.query(
        "UPDATE conversation_topics SET muted_at = now() WHERE id = $1",
        [thread.topicId],
      );
      const proposing = proposals().propose(turnId);
      // Time to reach the topic row, which the open write holds.
      await new Promise((resolve) => setTimeout(resolve, 500));
      await muting.query("COMMIT");
      expect(await proposing).toBe("muted");
    } finally {
      await muting.query("ROLLBACK").catch(() => {});
      muting.release();
    }
    expect((await threadNow(thread)).posts).toEqual([]);
  }, 30_000);

  type Stop = { stop(on: Database): Promise<unknown>; end(): Promise<unknown> };

  /** Each emergency stop that covers the thread, by an admin. */
  async function stopOf(kind: string): Promise<Stop> {
    const principal = await person(db, workspaceId, "admin");
    const by = { principal, workspaceId, reason: "a leak" };
    if (kind === "agent") {
      const store = createPostgresAgentEmergencyStopStore;
      return {
        stop: (on) => store(on).stop({ ...by, agentId }),
        end: () => store(db).reenable({ ...by, agentId }),
      };
    }
    if (kind === "workspace") {
      const store = createPostgresWorkspaceEmergencyStopStore;
      const input = { ...by, actorUserId: idOf(principal) };
      return {
        stop: (on) => store(on).stop(input),
        end: () => store(db).reenable(input),
      };
    }
    const store = createPostgresSurfaceBindingStore;
    return {
      stop: (on) => store(on).emergencyStop({ ...by, agentId, bindingId }),
      end: () => store(db).endEmergencyStop({ ...by, agentId, bindingId }),
    };
  }

  /** A turn of a new thread ended on `decision`. */
  async function decided(decision: string): Promise<ConversationTurnId> {
    const turnId = (await threadOfTwo()).turns[0] as ConversationTurnId;
    if (decision === "reply") {
      await unchecked(async (query) => {
        await query(
          "UPDATE conversation_turns SET decision = 'reply', task_draft = NULL WHERE id = $1",
          [turnId],
        );
      });
    }
    return turnId;
  }

  /** Says what the turn decided, over `on`. */
  const post = (on: Database, turnId: ConversationTurnId) =>
    createPostgresConversationReplies(
      on,
      createPostgresSlackOutboxStore(on),
      createPostgresConversationProposals(on, {
        openForMs: async () => TASK_PROPOSAL_OPEN_FOR_MS,
      }),
      { propose: () => Promise.reject(new Error("no routine")) },
    ).post(turnId);

  /** The turns with a post a send takes now. */
  async function taken() {
    const claims = await createPostgresSlackOutboxStore(db).claim({
      limit: 100,
      leaseMs: 60_000,
    });
    const ids = claims.map((claim) => claim.id);
    const { rows } = await pool.query<{ turn: string }>(
      "SELECT conversation_turn_id AS turn FROM slack_outbox WHERE id = ANY($1::uuid[]) AND conversation_turn_id IS NOT NULL",
      [ids],
    );
    return rows.map((row) => row.turn);
  }

  /** Runs `work` in a transaction left open until `release` is called. */
  async function heldOpen<T>(work: (tx: Database) => Promise<T>) {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached = (_pid: number) => {};
    const written = new Promise<number>((resolve) => {
      reached = resolve;
    });
    const done = db.transaction(async (tx) => {
      const pid = await backendPid(tx);
      const result = await work(tx);
      reached(pid);
      await held;
      return result;
    });
    // A failure before the write is thrown here, not waited for.
    const pid = await Promise.race([
      written,
      done.then(() => Promise.reject(new Error("ended before it was held"))),
    ]);
    return { pid, done, release };
  }

  describe.each(["agent", "workspace", "channel"])(
    "a stop of the %s",
    (kind) => {
      test.each(["reply", "propose_task"])(
        "that meets a %s being written keeps it from going out",
        async (decision) => {
          const { stop, end } = await stopOf(kind);
          const turnId = await decided(decision);
          const writing = await heldOpen((tx) => post(tx, turnId));
          try {
            let settled = false;
            const stopping = stop(db).finally(() => {
              settled = true;
            });
            // A card's writer holds its turn; an answer's holds nothing.
            await waitsOn(db, writing.pid, () => settled);
            writing.release();
            expect(await writing.done).toBe("enqueued");
            expect(await stopping).toMatchObject({ outcome: "stopped" });
          } finally {
            writing.release();
            await writing.done.catch(() => {});
          }
          expect(await taken()).not.toContain(turnId);
          await end();
          expect(await taken()).not.toContain(turnId);
          // What it decides on from then on goes out.
          const later = await decided(decision);
          expect(await post(db, later)).toBe("enqueued");
          expect(await taken()).toEqual([later]);
        },
        60_000,
      );

      test("being written keeps a card that meets it from being made", async () => {
        const { stop, end } = await stopOf(kind);
        const turnId = await decided("propose_task");
        const stopping = await heldOpen((tx) => stop(tx));
        try {
          let settled = false;
          const posting = post(db, turnId).finally(() => {
            settled = true;
          });
          expect(await waitsOn(db, stopping.pid, () => settled)).toBe(true);
          stopping.release();
          expect(await stopping.done).toMatchObject({ outcome: "stopped" });
          expect(await posting).toBe("none");
        } finally {
          stopping.release();
          await stopping.done.catch(() => {});
        }
        await end();
        expect(await post(db, turnId)).toBe("none");
        expect(await taken()).toEqual([]);
      }, 60_000);
    },
  );

  /** `db`, counting its transactions: a stop that began again shows two. */
  function counted() {
    const seen = { attempts: 0 };
    const on = new Proxy(db, {
      get(target, name) {
        const value = Reflect.get(target, name, target);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (name === "transaction") seen.attempts += 1;
          return Reflect.apply(value, target, args);
        };
      },
    });
    return { on, seen };
  }

  /** Until `count` backends of this database wait on a lock at once. */
  async function lockWaits(count: number) {
    let waiting = 0;
    for (const until = Date.now() + 4_000; Date.now() < until; ) {
      waiting =
        rowsOf<{ waiting: number }>(
          await db.execute(sql`
            SELECT count(*)::int AS waiting FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`),
        )[0]?.waiting ?? 0;
      if (waiting >= count) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(waiting).toBe(count);
  }

  test("a workspace's stop under way as a turn is written ends on its first try, and the turn is refused", async () => {
    const { stop, end } = await stopOf("workspace");
    const { topicId } = await threadOfTwo();
    const turnId = randomUUID() as ConversationTurnId;
    // Whoever holds the agent keeps the stop between its two rows.
    const holding = await heldOpen((tx) =>
      tx.execute(sql`
        SELECT 1 FROM agents WHERE id = ${agentId}::uuid FOR SHARE`),
    );
    const { on, seen } = counted();
    try {
      const stopping = stop(on);
      await lockWaits(1);
      const writing = issueTurnPermit(db, {
        turnId,
        tokenHash: hashConversationCallToken(randomUUID()),
        workspaceId,
        agentId,
        conversationId: conversationIdSchema.parse(conversationId),
        topicId: topicId as ConversationTopicId,
        releaseId: null,
        connectionId: "conn-messages",
        path: "/v1/messages",
        model: "claude-haiku-4-5",
        maxTokens: 256,
        maxRequestBytes: 4_096,
        callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
        ttlMs: 180_000,
      });
      await lockWaits(2);
      holding.release();
      const [stopped, written] = await Promise.all([stopping, writing]);
      expect(stopped).toMatchObject({ outcome: "stopped" });
      expect(written).toEqual({ outcome: "channel_stopped" });
      expect(seen.attempts).toBe(1);
    } finally {
      holding.release();
      await holding.done.catch(() => {});
    }
    await end();
  }, 30_000);

  test("a channel's stop that meets a card being written ends on its first try", async () => {
    const { stop, end } = await stopOf("channel");
    const { topicId, turns } = await threadOfTwo();
    // Whoever holds the topic keeps the card's writer at its turn.
    const holding = await heldOpen((tx) =>
      tx.execute(sql`
        SELECT 1 FROM conversation_topics
        WHERE id = ${topicId}::uuid FOR UPDATE`),
    );
    const { on, seen } = counted();
    try {
      const posting = post(db, turns[0] as ConversationTurnId);
      await lockWaits(1);
      const stopping = stop(on);
      await lockWaits(2);
      holding.release();
      const [posted, stopped] = await Promise.all([posting, stopping]);
      expect(posted).toBe("enqueued");
      expect(stopped).toMatchObject({ outcome: "stopped" });
      expect(seen.attempts).toBe(1);
    } finally {
      holding.release();
      await holding.done.catch(() => {});
    }
    expect(await taken()).toEqual([]);
    await end();
    expect(await taken()).toEqual([]);
  }, 30_000);

  /** What a look-around run that is over proposed, in the channel. */
  async function lookedAround(): Promise<TaskProposalId> {
    const runId = randomUUID();
    const proposalId = randomUUID() as TaskProposalId;
    const routine = await createPostgresRoutineStore(db).create(
      routineInput(
        { workspaceId, agentId, installationId, sessionId: "" },
        {
          kind: "look_around",
          sources: [{ id: "s", kind: "issues", repositoryId: randomUUID() }],
          channelId: CHANNEL,
        },
      ),
    );
    await unchecked(async (query) => {
      await query(
        `INSERT INTO routine_runs (id, routine_id, scheduled_at, state, ended_at,
           place_reads)
         VALUES ($1, $2, now(), 'ended', now(), '[]')`,
        [runId, routine.id],
      );
      await query(
        `INSERT INTO task_proposals (id, workspace_id, agent_id, source_kind,
           routine_run_id, target_key, draft, state, opened_at, expires_at)
         VALUES ($1, $2, $3, 'look_around', $4, $5, $6::jsonb, 'open', now(),
           now() + interval '1 day')`,
        [
          proposalId,
          workspaceId,
          agentId,
          runId,
          `issue:${proposalId}`,
          JSON.stringify({
            goal: "fix it",
            doneWhen: "green",
            repository: null,
            offer: "Fix it",
            changes: true,
          }),
        ],
      );
    });
    return proposalId;
  }
  const cardsOf = async (proposalId: TaskProposalId) =>
    (
      await pool.query<{ status: string }>(
        "SELECT status FROM slack_outbox WHERE dedupe_key = $1",
        [lookAroundProposalKey(proposalId)],
      )
    ).rows.map((row) => row.status);

  /** A mention's task about to start: the link its thread was reserved. */
  async function starting(): Promise<string> {
    const turnId = await decided("propose_task");
    const linkId = randomUUID();
    const ts = nextTs();
    await unchecked(async (query) => {
      await query(
        "UPDATE conversation_turns SET decision = 'spawn_task' WHERE id = $1",
        [turnId],
      );
      await query(
        "INSERT INTO conversation_engagements (workspace_id, agent_id, team_id, channel_id, ts, kind, conversation_turn_id) VALUES ($1, $2, $3, $4, $5, 'mention', $6)",
        [workspaceId, agentId, TEAM, CHANNEL, ts, turnId],
      );
      await query(
        `INSERT INTO session_links (id, workspace_id, owner_id, installation_id,
           surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts,
           agent_id, created_by, release_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $10, 'rel-1')`,
        [
          linkId,
          workspaceId,
          workspaceId,
          installationId,
          bindingId,
          `${CHANNEL}:${ts}`,
          CHANNEL,
          ts,
          agentId,
          randomUUID(),
        ],
      );
    });
    return linkId;
  }

  describe.each(["agent", "workspace", "channel"])(
    "beside a stop of the %s",
    (kind) => {
      test("a look-around's card being written is not sent", async () => {
        const { stop, end } = await stopOf(kind);
        const proposalId = await lookedAround();
        const writing = await heldOpen((tx) =>
          createPostgresLookAroundPosts(tx)(10),
        );
        try {
          let settled = false;
          const stopping = stop(db).finally(() => {
            settled = true;
          });
          expect(await waitsOn(db, writing.pid, () => settled)).toBe(true);
          writing.release();
          await writing.done;
          expect(await stopping).toMatchObject({ outcome: "stopped" });
        } finally {
          writing.release();
          await writing.done.catch(() => {});
        }
        await end();
        expect(await cardsOf(proposalId)).toEqual(["failed"]);
      }, 60_000);

      test("a look-around's card that meets it is not written", async () => {
        const { stop, end } = await stopOf(kind);
        const proposalId = await lookedAround();
        const stopping = await heldOpen((tx) => stop(tx));
        try {
          let settled = false;
          const posting = createPostgresLookAroundPosts(db)(10).finally(() => {
            settled = true;
          });
          expect(await waitsOn(db, stopping.pid, () => settled)).toBe(true);
          stopping.release();
          expect(await stopping.done).toMatchObject({ outcome: "stopped" });
          await posting;
        } finally {
          stopping.release();
          await stopping.done.catch(() => {});
        }
        await end();
        await createPostgresLookAroundPosts(db)(10);
        expect(await cardsOf(proposalId)).toEqual([]);
      }, 60_000);

      test("a task about to start keeps it waiting for nothing, and finds itself stopped", async () => {
        const { stop, end } = await stopOf(kind);
        const linkId = await starting();
        const opening = await heldOpen((tx) => linkTaskEnded(tx, linkId));
        try {
          let settled = false;
          const stopping = stop(db).finally(() => {
            settled = true;
          });
          expect(await waitsOn(db, opening.pid, () => settled)).toBe(false);
          expect(await stopping).toMatchObject({ outcome: "stopped" });
          opening.release();
          expect(await opening.done).toBe(false);
        } finally {
          opening.release();
          await opening.done.catch(() => {});
        }
        await end();
        expect(await linkTaskEnded(db, linkId)).toBe(true);
      }, 60_000);
    },
  );

  test("left to race with nothing held, each of ten threads still ends with one open proposal and one post", async () => {
    for (let round = 0; round < 10; round += 1) {
      const thread = await threadOfTwo();
      const effects = await Promise.all(
        thread.turns.map((turnId) => proposals().propose(turnId)),
      );
      expect(effects.sort()).toEqual(["open_proposal", "proposed"]);
      const now = await threadNow(thread);
      expect(now.open).toHaveLength(1);
      expect(now.posts).toEqual(now.open);
    }
  }, 60_000);
});
