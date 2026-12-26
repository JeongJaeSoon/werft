import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ConversationTopicId,
  EGRESS_EXCHANGES_AT_ONCE,
} from "@werft-ai/contracts";
import {
  createM1JudgmentRunner,
  type M1Judge,
  type M1Subject,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { createPostgresJudgmentBatchStore } from "../conversations/judgment-batches.ts";
import { holdBufferedInput } from "../conversations/judgment-buffer.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { fixtureTeamSql } from "../testing/fixture-team.ts";
import {
  RELEASE_SPEC_SQL_COLUMNS,
  releaseSpecSqlValues,
} from "../testing/spec-pins.ts";
import { createPostgresM1JudgmentStore } from "./m1-judgments.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

integration("the M1 judgment runner on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const releaseId = `rel-${randomUUID()}`;
  const TEAM = "T0M1RUN";
  let installationId = "";
  let channelSeq = 0;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "m1_runner" });
    pool = new Pool({ connectionString: database.url, max: 10 });
    db = drizzle(pool, { schema }) as unknown as Database;
    await pool.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
      [workspaceId, `ws-${workspaceId.slice(0, 8)}`],
    );
    const team = await fixtureTeamSql(pool, workspaceId);
    await pool.query(
      withAdminTeam(
        "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status, conversation_rollout) VALUES ($1, $2, $3, 'judged', 'judged', 'active', 'shadow')",
      ),
      [agentId, workspaceId, team],
    );
    const versionId = randomUUID();
    await pool.query(
      `INSERT INTO agent_versions (id, agent_id, version_no, card, content_sha256)
       VALUES ($1, $2, 1, '{}', $3)`,
      [versionId, agentId, "a".repeat(64)],
    );
    await pool.query(
      `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
         repository_id, runtime_config_snapshot, effective_tools, policy_pins,
         ${RELEASE_SPEC_SQL_COLUMNS})
       VALUES ($1, $2, $3, $4, 'sample-app', '{}', '{}', '{}', ${releaseSpecSqlValues()})`,
      [releaseId, agentId, versionId, "a".repeat(64)],
    );
    await pool.query(
      "UPDATE agents SET active_release_id = $2, activation_revision = 0 WHERE id = $1",
      [agentId, releaseId],
    );
    installationId = randomUUID();
    await pool.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0M1RUN', $3)",
      [installationId, workspaceId, TEAM],
    );
    await pool.query(
      `INSERT INTO agent_identities
         (id, workspace_id, agent_id, provider, installation_id, external_principal_id, credential_ref)
       VALUES ($1, $2, $3, 'slack_bot', $4, 'U0BOTRUN', 'slack/bot-run')`,
      [randomUUID(), workspaceId, agentId, installationId],
    );
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  }, 60_000);

  /** A channel heard free, with one thread's topic. */
  async function channel() {
    const channelId = `C${String(++channelSeq).padStart(6, "0")}`;
    await pool.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
        installation_id, external_surface_id, surface_kind, mode, listen,
        ceiling_actions, ceiling_disclosure, status, external_shared)
       VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free',
        '{}', 'full', 'ready', false)`,
      [randomUUID(), workspaceId, agentId, installationId, channelId],
    );
    const store = createPostgresConversationStore(db);
    const conversation = await store.findOrCreateConversation({
      kind: "channel",
      workspaceId,
      agentId,
      teamId: TEAM,
      channelId,
    });
    const topic = await store.findOrCreateThreadTopic(conversation.id, {
      teamId: TEAM,
      channelId,
      threadTs: "100.000100",
    });
    return { channelId, topicId: topic.id as ConversationTopicId };
  }

  type Place = Awaited<ReturnType<typeof channel>>;

  async function hold(place: Place, ts: string, judgment?: "m1_engaged") {
    await db.transaction((tx) =>
      holdBufferedInput(
        tx,
        { workspaceId, agentId, teamId: TEAM },
        {
          topicId: place.topicId,
          channelId: place.channelId,
          ts,
          buffered: { body: `said at ${ts}`, slackUserId: "U0PERSON" },
          ...(judgment === undefined ? {} : { judgment }),
        },
      ),
    );
  }

  /** A reply in a thread of a channel of its own. */
  let replySeq = 0;
  const reply = async () =>
    hold(await channel(), `${2000 + ++replySeq}.000001`, "m1_engaged");

  /**
   * A judge taking `hold` a call (milliseconds, or until a promise settles),
   * counting the calls running by grade.
   */
  function slowJudge(hold: number | Promise<void>) {
    const started = Date.now();
    const running = { batch: 0, reply: 0 };
    const most = { all: 0, reply: 0 };
    const calls: { grade: string; channelId: string; atMs: number }[] = [];
    const judge = {
      namingBots: async () => null,
      judge: async (subject: M1Subject) => {
        const kind = subject.grade === "buffer_m1" ? "batch" : "reply";
        running[kind] += 1;
        most.all = Math.max(most.all, running.batch + running.reply);
        most.reply = Math.max(most.reply, running.reply);
        calls.push({
          grade: subject.grade,
          channelId: subject.channelId,
          atMs: Date.now() - started,
        });
        try {
          await (typeof hold === "number" ? sleep(hold) : hold);
          return {
            record: {
              verdict: {
                outcome: "judged",
                decision: "quiet",
                reason: "human_conversation",
              },
              refs: subject.posts.map((post) => post.ts),
              sources: { keys: [], overflow: false },
              releaseId,
              callKey: `${subject.key}:m1`,
              attempts: 1,
              summary: null,
              target: null,
            },
            left: [],
            modelCalled: true,
          };
        } finally {
          running[kind] -= 1;
        }
      },
    } as unknown as M1Judge;
    return { judge, most, running, calls };
  }

  const runnerOf = (judge: M1Judge) =>
    createM1JudgmentRunner({
      batches: createPostgresJudgmentBatchStore(db),
      store: createPostgresM1JudgmentStore(db),
      judge,
      logger: { info: () => {}, warn: () => {} },
    });

  test("with no batch waiting, replies are judged as many at once as the egress proxy runs exchanges for one client", async () => {
    for (let n = 0; n < EGRESS_EXCHANGES_AT_ONCE + 2; n += 1) await reply();
    // Every judgment waits open on the gate, so no time decides how many run at once.
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { judge, most, running, calls } = slowJudge(gate);
    const pass = runnerOf(judge).runOnce();
    try {
      const until = Date.now() + 20_000;
      while (running.reply < EGRESS_EXCHANGES_AT_ONCE && Date.now() < until) {
        await sleep(10);
      }
      // The runner has no place left: give it time to start more than it may.
      await sleep(200);
      expect(running.reply).toBe(EGRESS_EXCHANGES_AT_ONCE);
    } finally {
      open();
    }
    const { replies } = await pass;
    expect(replies.judged).toBe(EGRESS_EXCHANGES_AT_ONCE + 2);
    expect(calls.every((call) => call.grade === "m1_engaged")).toBe(true);
    expect(most.reply).toBe(EGRESS_EXCHANGES_AT_ONCE);
  }, 60_000);

  test("replies coming past the buffer's time faster than they are judged: a due batch is judged within that time", async () => {
    const batchPlace = await channel();
    await hold(batchPlace, "1000.000001");
    await hold(batchPlace, "1000.000002");
    await pool.query(
      "UPDATE conversation_inputs SET received_at = now() - interval '20 seconds' WHERE slack_channel_id = $1",
      [batchPlace.channelId],
    );
    // A backlog, and more coming.
    for (let n = 0; n < 60; n += 1) await reply();
    const expiresInMs = 6_000;
    await pool.query(
      "UPDATE conversation_inputs SET buffer_expires_at = now() + make_interval(secs => $2) WHERE slack_channel_id = $1",
      [batchPlace.channelId, expiresInMs / 1000],
    );
    const { judge, most, calls } = slowJudge(500);
    const started = Date.now();
    let feeding = true;
    let fed = 0;
    const feeder = (async () => {
      while (feeding) {
        await reply();
        fed += 1;
        await sleep(20);
      }
    })();
    const runner = runnerOf(judge);
    try {
      while (
        Date.now() - started < expiresInMs + 2_000 &&
        !calls.some((call) => call.grade === "buffer_m1")
      ) {
        await runner.runOnce(() => Date.now() - started > expiresInMs + 2_000);
        await sleep(50);
      }
    } finally {
      feeding = false;
      await feeder;
    }
    const batchCall = calls.find((call) => call.grade === "buffer_m1");
    const repliesBefore = calls.filter(
      (call) =>
        call.grade !== "buffer_m1" && call.atMs <= (batchCall?.atMs ?? 0),
    ).length;
    console.info(
      `batch judged at ${batchCall?.atMs ?? "never"} ms of ${expiresInMs}; replies judged before it: ${repliesBefore}; replies fed while judging: ${fed}; most at once: ${most.all}, replies ${most.reply}`,
    );
    expect(batchCall?.channelId).toBe(batchPlace.channelId);
    expect(batchCall?.atMs ?? Number.POSITIVE_INFINITY).toBeLessThan(
      expiresInMs,
    );
    expect(most.all).toBeLessThanOrEqual(EGRESS_EXCHANGES_AT_ONCE);
    const { rows } = await pool.query<{ outcome: string }>(
      "SELECT outcome FROM conversation_judgments WHERE slack_channel_id = $1 AND grade = 'buffer_m1'",
      [batchPlace.channelId],
    );
    expect(rows.map((row) => row.outcome)).toEqual(["judged"]);
  }, 120_000);
});
