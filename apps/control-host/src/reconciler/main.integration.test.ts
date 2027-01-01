import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  CONVERSATION_TOPIC_SESSION_IDLE_MS,
  type ConversationTurnId,
  conversationRuntimeIdSchema,
  conversationTurnIdSchema,
  TASK_PROPOSAL_OPEN_FOR_MS,
  type TaskProposalId,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  AUTH_ATTEMPT_RETENTION_MS,
  createPostgresConversationStore,
  createPostgresInstallationConfigStore,
  createPostgresTaskProposalStore,
  createPostgresTopicSessionLedger,
  sessions,
  workspaces,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { turnReported, turnTaken } from "@werft-ai/db/testing/topic-turn-rows";
import {
  hashJudgmentToken,
  InstallationConfigUnavailableError,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { PASS_WAITING_EXIT } from "../pass-loop/loop.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

// A pass over so few rows takes as long as loading its modules: under 2 s on a
// CI runner, and past 5 s while the files beside this one start processes too.
const CHILD_EXIT_MS = 30_000;
/** Long enough that a pass which hangs is named, not cut off by its test. */
const forChildren = (count: number) => count * CHILD_EXIT_MS + 10_000;

// The child reconciler sweeps every row in the database it is pointed at and
// the test asserts on the whole sweep (`deleted_count`). Pointed at the shared
// QUEUE_DATABASE_URL, that sweep also picks up rows left by an interrupted run
// or seeded by another checkout running this suite at the same time. A
// database of its own is the only state these assertions can speak for.
integration("reconciler process on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof tables>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "reconciler_it" });
    pool = new Pool({ connectionString: database.url });
    db = drizzle(pool, { schema: tables });
    // Ended long ago: what a pass that writes deletes and a dry run leaves.
    await db.insert(schema.authAttemptWindows).values({
      kind: "ip_failure",
      key: "ended",
      windowStartedAt: new Date(Date.now() - 2 * AUTH_ATTEMPT_RETENTION_MS),
      count: 1,
    });
    // A topic's session long idle, which goes and stays as those windows do.
    const workspaceId = crypto.randomUUID();
    const agentId = crypto.randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "idle-topic", name: "idle topic" });
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: "idle-topic",
      name: "idle topic",
      status: "active",
    });
    const place = { teamId: "T1", channelId: "C1" };
    const conversations = createPostgresConversationStore(db);
    const conversation = await conversations.findOrCreateConversation({
      kind: "channel",
      workspaceId,
      agentId,
      ...place,
    });
    const topic = await conversations.findOrCreateThreadTopic(conversation.id, {
      ...place,
      threadTs: "1700000000.000001",
    });
    const handedOutAt = new Date(
      Date.now() - 2 * CONVERSATION_TOPIC_SESSION_IDLE_MS,
    );
    const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
    const runtimeId = conversationRuntimeIdSchema.parse(crypto.randomUUID());
    await turnTaken(
      db,
      {
        turn_id: turnId,
        scope: {
          workspace_id: workspaceId,
          agent_id: agentId,
          conversation_id: conversation.id,
          topic_id: topic.id,
        },
      },
      runtimeId,
      handedOutAt,
    );
    await turnReported(db, turnId, true, handedOutAt);
    await createPostgresTopicSessionLedger(db).write({
      topicId: topic.id,
      turnId,
      runtimeId,
      handedOutAt,
      keys: [],
      basis: "0".repeat(64),
      instructions: { digest: "", sure: true },
      internal: false,
      toldWork: false,
      unposted: false,
      unseen: [],
      since: handedOutAt,
    });
  }, 60_000);

  afterAll(async () => {
    try {
      await pool.end();
    } finally {
      await database.drop();
    }
  }, 60_000);

  async function runChild(
    extra: Record<string, string>,
    args: readonly string[] = [],
  ) {
    const child = Bun.spawn(
      [
        process.execPath,
        "run",
        `${import.meta.dir}/../main.ts`,
        "reconciler",
        "--once",
        ...args,
      ],
      {
        env: {
          ...process.env,
          DATABASE_URL: database.url,
          ...extra,
        },
        stderr: "pipe",
        stdout: "pipe",
      },
    );
    let late = false;
    const limit = setTimeout(() => {
      late = true;
      child.kill("SIGKILL");
    }, CHILD_EXIT_MS);
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]).finally(() => clearTimeout(limit));
    if (late) {
      throw new Error(
        `Reconciler process did not exit within ${CHILD_EXIT_MS / 1_000}s; it had written:\n${stdout}${stderr}`,
      );
    }
    return { exitCode, stdout, stderr };
  }

  const endedWindows = () => db.$count(schema.authAttemptWindows);
  const idleTopics = () => db.$count(schema.conversationTopicSessions);

  test(
    "before the API has carried out the recorded deletions a pass writes nothing and says what it waits for",
    async () => {
      const waited = await runChild({});
      expect(waited.exitCode, waited.stderr).toBe(PASS_WAITING_EXIT);
      expect(waited.stderr).toContain(
        "nothing was done: waiting for the api to carry out the recorded deletions",
      );
      expect(waited.stdout).not.toContain("Expired lease reconciliation");
      expect(await endedWindows()).toBe(1);
    },
    forChildren(1),
  );

  test(
    "once they are carried out a pass runs; --dry-run purges nothing though the console says write, and the old variable no longer decides",
    async () => {
      await schema.markDeletionsReplayed(db, await schema.servedBy(db));
      const { exitCode, stdout, stderr } = await runChild(
        { RECONCILER_DRY_RUN: "false" },
        ["--dry-run"],
      );
      expect(exitCode, stderr).toBe(0);
      expect(stdout).toContain('"dry_run":true');
      expect(await endedWindows()).toBe(1);
      expect(await idleTopics()).toBe(1);
    },
    forChildren(1),
  );

  test(
    "the console's dry run, saved, purges nothing without --dry-run; a blocked one fails the pass and writes nothing",
    async () => {
      const config = createPostgresInstallationConfigStore(db);
      await config.importValue("reconciler_dry_run", true);
      try {
        const dry = await runChild({ RECONCILER_DRY_RUN: "false" });
        expect(dry.exitCode, dry.stderr).toBe(0);
        expect(dry.stdout).toContain('"dry_run":true');
        expect(await endedWindows()).toBe(1);

        await pool.query(
          "UPDATE installation_config SET value = $1::jsonb WHERE key = 'reconciler_dry_run'",
          [JSON.stringify({ refused_env: "RECONCILER_DRY_RUN" })],
        );
        const blocked = await runChild({});
        expect(blocked.exitCode, blocked.stdout).toBe(1);
        expect(blocked.stderr).toContain(
          new InstallationConfigUnavailableError("reconciler_dry_run").message,
        );
        expect(blocked.stdout).not.toContain("Expired lease reconciliation");
        expect(await endedWindows()).toBe(1);
      } finally {
        await pool.query(
          "DELETE FROM installation_config WHERE key = 'reconciler_dry_run'",
        );
      }
    },
    forChildren(2),
  );

  // One process for all it writes: each more costs the loading of its modules.
  describe("one pass that writes", () => {
    let proposalId: TaskProposalId;
    let judgment: { id: string; exchangeId: string };
    let pass: Awaited<ReturnType<typeof runChild>>;

    beforeAll(async () => {
      proposalId = await overdueProposal();
      judgment = await unreportedJudgment();
      // The lease length is a code value: one left set no longer stops a pass.
      pass = await runChild({ HEARTBEAT_TTL_SEC: "1" });
    }, forChildren(1));

    /** The pass's one line that says `message`. */
    const line = (message: string) => {
      const said = pass.stdout.split("\n").filter((l) => l.includes(message));
      expect(said, `${pass.stdout}${pass.stderr}`).toHaveLength(1);
      return said[0];
    };

    test("runs the lease pass and the purges once, and exits zero", async () => {
      expect(pass.exitCode, pass.stderr).toBe(0);
      line("Expired lease reconciliation completed");
      line("Failed Slack inbound payloads purged");
      expect(line("Ended sign-in attempt windows deleted")).toContain(
        '"deleted_count":1',
      );
      expect(await endedWindows()).toBe(0);
      expect(await idleTopics()).toBe(0);
    });

    test("expires a proposal past its time and asks for its post to close", async () => {
      expect(line("Task proposal expiry completed")).toContain(
        '"expired_count":1',
      );
      // It never reached Slack, so there is no post to close.
      expect(`${pass.stdout}${pass.stderr}`).toContain(
        "Expired task proposal's post not closed",
      );
      const state = await pool.query<{ state: string }>(
        "SELECT state FROM task_proposals WHERE id = $1",
        [proposalId],
      );
      expect(state.rows).toEqual([{ state: "expired" }]);
    });

    test("settles a judgment call whose lease ran out with no report at the estimate", async () => {
      expect(line("Judgment exchange settled as estimated")).toContain(
        judgment.exchangeId,
      );
      const [settled] = await db
        .select({
          calls: schema.achievementJudgments.calls,
          inputTokens: schema.achievementJudgments.inputTokens,
          estimatedCalls: schema.achievementJudgments.estimatedCalls,
        })
        .from(schema.achievementJudgments)
        .where(eq(schema.achievementJudgments.id, judgment.id));
      expect(settled).toEqual({
        calls: 1,
        inputTokens: 10_000,
        estimatedCalls: 1,
      });
      expect(
        await db
          .select()
          .from(schema.achievementJudgmentExchanges)
          .where(
            eq(
              schema.achievementJudgmentExchanges.exchangeId,
              judgment.exchangeId,
            ),
          ),
      ).toEqual([]);
    });
  });

  /** An open proposal whose time ran out a day ago. */
  async function overdueProposal(): Promise<TaskProposalId> {
    const workspaceId = crypto.randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "proposals", name: "proposals" });
    const agentId = await fixtureAgent(db, {
      id: crypto.randomUUID(),
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: "proposer",
      name: "proposer",
    });
    const conversations = createPostgresConversationStore(db);
    const conversation = await conversations.findOrCreateConversation({
      kind: "channel",
      workspaceId,
      agentId,
      teamId: "T0EXPIRE",
      channelId: "C0EXPIRE",
    });
    const topic = await conversations.findOrCreateThreadTopic(conversation.id, {
      teamId: "T0EXPIRE",
      channelId: "C0EXPIRE",
      threadTs: "1700000000.000100",
    });
    const turnId = crypto.randomUUID() as ConversationTurnId;
    await pool.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind, requester_id)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'agent', $6)`,
      [turnId, workspaceId, agentId, conversation.id, topic.id, agentId],
    );
    const proposalId = crypto.randomUUID() as TaskProposalId;
    const opened = await createPostgresTaskProposalStore(db).openAtomic({
      proposalId,
      workspaceId,
      agentId,
      conversationId: conversation.id,
      topicId: topic.id,
      turnId,
      sourceTs: "1700000000.000200",
      draft: {
        goal: "fix the flaky test",
        doneWhen: "CI green",
        repository: null,
      },
      openForMs: TASK_PROPOSAL_OPEN_FOR_MS,
      skip: () => null,
    });
    expect(opened.outcome).toBe("opened");
    await pool.query(
      "UPDATE task_proposals SET opened_at = now() - interval '2 days', expires_at = now() - interval '1 day' WHERE id = $1",
      [proposalId],
    );
    return proposalId;
  }

  /** A judgment whose one call's lease ran out with no report. */
  async function unreportedJudgment() {
    const workspaceId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const judgmentId = crypto.randomUUID();
    const exchangeId = crypto.randomUUID();
    await db.insert(schema.workspaces).values({
      id: workspaceId,
      slug: `judge-${workspaceId.slice(0, 8)}`,
      name: "judge",
    });
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: "reconciler-owner",
      workspaceId,
      repoUrl: "https://example.invalid/repo.git",
      branch: `session/${sessionId}`,
    });
    await db.insert(schema.achievementJudgments).values({
      id: judgmentId,
      workspaceId,
      ownerId: "reconciler-owner",
      sessionId,
      trigger: "evidence",
      status: "running",
      nextAttemptAt: new Date(),
      leaseToken: crypto.randomUUID(),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      tokenHash: hashJudgmentToken(crypto.randomUUID()),
    });
    // A request of 40,000 bytes: the estimate is a quarter of it.
    await db.insert(schema.achievementJudgmentExchanges).values({
      exchangeId,
      judgmentId,
      reserve: {
        model: "gpt-6-luna",
        inputTokens: 40_000,
        outputTokens: 1_000,
        cacheCreationInputTokens: 0,
        cacheCreation1hInputTokens: 0,
        cacheReadInputTokens: 0,
        speed: "standard",
        inferenceGeo: "unknown",
        webSearchRequests: 0,
        webFetchRequests: 0,
        codeExecutionRequests: 0,
        estimated: true,
      },
      leaseExpiresAt: new Date(Date.now() - 1_000),
    });
    return { id: judgmentId, exchangeId };
  }
});
