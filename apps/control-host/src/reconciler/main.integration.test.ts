import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  type ConversationTurnId,
  TASK_PROPOSAL_OPEN_FOR_MS,
  type TaskProposalId,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresConversationStore,
  createPostgresInstallationConfigStore,
  createPostgresTaskProposalStore,
  sessions,
  workspaces,
} from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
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

const integration = testDatabaseUrl() ? describe : describe.skip;

// The child reconciler sweeps every row in the database it is pointed at and
// the test asserts on the whole sweep (`purged_count`). Pointed at the shared
// QUEUE_DATABASE_URL, that sweep also picks up rows left by an interrupted run
// or seeded by another checkout running this suite at the same time. A
// database of its own is the only state these assertions can speak for.
integration("reconciler process on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  // Open, on no worker, and holding a variable value copied 31 days ago.
  const staleEnvSessionId = crypto.randomUUID();

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "reconciler_it" });
    pool = new Pool({ connectionString: database.url });
    db = drizzle(pool, { schema });
    await db.insert(sessions).values({
      id: staleEnvSessionId,
      ownerId: "reconciler-owner",
      repoUrl: "https://example.invalid/repo.git",
      branch: `session/${staleEnvSessionId}`,
      envStart: {
        entries: [
          {
            name: "STALE_ONE",
            scope: "agent",
            kind: "plain",
            version: 1,
            value: "stale-value",
          },
        ],
        skipped: [],
        captured_at: new Date(
          Date.now() - 31 * 24 * 60 * 60 * 1000,
        ).toISOString(),
      },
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
    // HEARTBEAT_TTL_SEC comes only from `extra`: whatever the shell running
    // the suite holds must not decide which case this is.
    const { HEARTBEAT_TTL_SEC: _inherited, ...inherited } = process.env;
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
          ...inherited,
          DATABASE_URL: database.url,
          ...extra,
        },
        stderr: "pipe",
        stdout: "pipe",
      },
    );
    const exitCode = await Promise.race([
      child.exited,
      Bun.sleep(5_000).then(() => {
        child.kill();
        throw new Error("Reconciler process did not exit");
      }),
    ]);
    return {
      exitCode,
      stdout: await new Response(child.stdout).text(),
      stderr: await new Response(child.stderr).text(),
    };
  }

  async function staleSnapshot() {
    const [stale] = await db
      .select({ snapshot: sessions.envStart })
      .from(sessions)
      .where(eq(sessions.id, staleEnvSessionId));
    return stale?.snapshot;
  }

  test("a HEARTBEAT_TTL_SEC of its own stops the process before it touches a row", async () => {
    const { exitCode, stderr } = await runChild({ HEARTBEAT_TTL_SEC: "1" });
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain("HEARTBEAT_TTL_SEC is read by the API only");
    expect(JSON.stringify(await staleSnapshot())).toContain("stale-value");
  });

  test("--dry-run purges nothing though the console says write, and the old variable no longer decides", async () => {
    const { exitCode, stdout, stderr } = await runChild(
      { RECONCILER_DRY_RUN: "false" },
      ["--dry-run"],
    );
    expect(exitCode, stderr).toBe(0);
    expect(stdout).toContain('"dry_run":true');
    expect(JSON.stringify(await staleSnapshot())).toContain("stale-value");
  });

  test("the console's dry run, saved, purges nothing without --dry-run; a blocked one fails the pass and writes nothing", async () => {
    const config = createPostgresInstallationConfigStore(db);
    await config.importValue("reconciler_dry_run", true);
    try {
      const dry = await runChild({ RECONCILER_DRY_RUN: "false" });
      expect(dry.exitCode, dry.stderr).toBe(0);
      expect(dry.stdout).toContain('"dry_run":true');
      expect(JSON.stringify(await staleSnapshot())).toContain("stale-value");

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
      expect(JSON.stringify(await staleSnapshot())).toContain("stale-value");
    } finally {
      await pool.query(
        "DELETE FROM installation_config WHERE key = 'reconciler_dry_run'",
      );
    }
  });

  test("runs the lease pass and the purges once, and exits zero", async () => {
    const { exitCode, stdout, stderr } = await runChild({});

    expect(exitCode, stderr).toBe(0);
    expect(stdout).toContain("Expired lease reconciliation completed");
    // The same pass drops the value an open session kept past retention and
    // leaves the name.
    expect(stdout).toContain("Expired session variable values purged");
    expect(stdout).toContain("Failed Slack inbound payloads purged");
    expect(stdout).toContain('"purged_count":1');
    const snapshot = await staleSnapshot();
    expect(snapshot).toMatchObject({ entries: [{ name: "STALE_ONE" }] });
    expect(JSON.stringify(snapshot)).not.toContain("stale-value");
  });

  test("expires a proposal past its time and asks for its post to close", async () => {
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

    const { exitCode, stdout, stderr } = await runChild({});

    expect(exitCode, stderr).toBe(0);
    expect(stdout).toContain("Task proposal expiry completed");
    expect(stdout).toContain('"expired_count":1');
    // It never reached Slack, so there is no post to close.
    expect(`${stdout}${stderr}`).toContain(
      "Expired task proposal's post not closed",
    );
    const state = await pool.query<{ state: string }>(
      "SELECT state FROM task_proposals WHERE id = $1",
      [proposalId],
    );
    expect(state.rows).toEqual([{ state: "expired" }]);
  });

  test("settles a judgment call whose lease ran out with no report at the estimate, in one pass", async () => {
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

    const { exitCode, stdout, stderr } = await runChild({});

    expect(exitCode, stderr).toBe(0);
    expect(stdout).toContain("Judgment exchange settled as estimated");
    expect(stdout).toContain(exchangeId);
    const [judgment] = await db
      .select({
        calls: schema.achievementJudgments.calls,
        inputTokens: schema.achievementJudgments.inputTokens,
        estimatedCalls: schema.achievementJudgments.estimatedCalls,
      })
      .from(schema.achievementJudgments)
      .where(eq(schema.achievementJudgments.id, judgmentId));
    expect(judgment).toEqual({
      calls: 1,
      inputTokens: 10_000,
      estimatedCalls: 1,
    });
    expect(
      await db
        .select()
        .from(schema.achievementJudgmentExchanges)
        .where(eq(schema.achievementJudgmentExchanges.exchangeId, exchangeId)),
    ).toEqual([]);
  });
});
