import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import * as schema from "@werft-ai/db";
import { createPostgresInstallationConfigStore } from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { hidingWorld } from "@werft-ai/db/testing/hiding";
import {
  createLogger,
  MemoryLogSink,
  StructuredLogger,
} from "@werft-ai/observability";
import { InstallationConfigUnavailableError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import { queueDatabaseUrl as reconcilerDatabaseUrl } from "../database-url.ts";
import { DeletionsNotReplayedError } from "../job-database.ts";
import { readStatus } from "../pass-loop/health.ts";
import { PASS_LOOP_ROLES, runPassLoop } from "../pass-loop/loop.ts";
import {
  main,
  passDryRun,
  reconcilerPass,
  sessionCleanupStep,
} from "./main.ts";

describe("reconcilerDatabaseUrl", () => {
  test("a blank DATABASE_URL does not hide QUEUE_DATABASE_URL", () => {
    expect(
      reconcilerDatabaseUrl({
        DATABASE_URL: "",
        QUEUE_DATABASE_URL: "postgresql://q",
      }),
    ).toBe("postgresql://q");
    expect(() => reconcilerDatabaseUrl({ DATABASE_URL: "" })).toThrow(
      "DATABASE_URL or QUEUE_DATABASE_URL is required",
    );
  });
});

describe("sessionCleanupStep", () => {
  let client: PGlite;
  /** Its owners hear of every session. */
  let workspaceId: string;
  beforeAll(async () => {
    client = await migratedPGlite();
    ({ workspaceId } = await hidingWorld(db()));
  });
  afterAll(async () => {
    await client.close();
  });
  beforeEach(async () => {
    await client.exec(
      "DELETE FROM receipts; DELETE FROM slack_outbox; DELETE FROM session_cleanups; DELETE FROM session_cleanup_sweep; DELETE FROM sessions; DELETE FROM installation_config",
    );
  });

  const db = () =>
    drizzle(client, { schema: tables }) as unknown as schema.Database;

  function logger() {
    const lines: Array<{ fields?: unknown; message: string }> = [];
    return Object.assign(
      createLogger({
        sinks: [
          {
            write({ fields, message }) {
              lines.push({ fields, message });
            },
          },
        ],
      }),
      { lines },
    );
  }

  const ignore = () => undefined;

  const saved = (value: unknown) =>
    createPostgresInstallationConfigStore(db()).importValue(
      "session_cleanup_after_days",
      value,
    );

  /** A closed session no one used for 40 days, with no thread. */
  async function longUnused(): Promise<string> {
    const id = crypto.randomUUID();
    await client.query(
      `INSERT INTO sessions (id, workspace_id, owner_id, repo_url, branch,
         status, admission_state, created_at)
       VALUES ($1, $2, 'owner-cleanup', 'https://example.invalid/r.git', 'main',
         'stopped', 'closed', now() - interval '40 days')`,
      [id, workspaceId],
    );
    return id;
  }

  const written = async () =>
    (
      await client.query<{ n: number }>(
        `SELECT (SELECT count(*) FROM session_cleanups)
           + (SELECT count(*) FROM receipts)
           + (SELECT count(*) FROM slack_outbox)
           + (SELECT count(*) FROM session_cleanup_sweep) AS n`,
      )
    ).rows[0]?.n;

  test("the pass reads the installation's period once and applies it", async () => {
    const sessionId = await longUnused();
    await saved(30);
    const log = logger();
    const applied = await sessionCleanupStep(db(), log, ignore)();
    expect(applied).toMatchObject({ periodDays: 30, booked: 1, failed: 0 });
    const { rows } = await client.query<{
      period_days: number;
      session_id: string;
      slack_notice: string;
      state: string;
    }>(
      "SELECT session_id, state, period_days, slack_notice FROM session_cleanups",
    );
    expect(rows).toEqual([
      {
        session_id: sessionId,
        state: "deleted",
        period_days: 30,
        slack_notice: "no_thread",
      },
    ]);
    expect(log.lines).toEqual([]);
  });

  test("with nothing saved the cleanup is off and the pass writes nothing", async () => {
    await longUnused();
    const log = logger();
    expect(await sessionCleanupStep(db(), log, ignore)()).toBeNull();
    expect(Number(await written())).toBe(0);
    expect(log.lines).toEqual([]);
  });

  /**
   * A run takes the hour; a later pass that wrongly applied 0 would be turned
   * away by it, so the test frees it.
   */
  const freeTheHour = () => client.exec("DELETE FROM session_cleanup_sweep");

  /** Everything a pass can change for a session that was already told. */
  async function cleanupState() {
    const { rows } = await client.query(
      `SELECT session_id, state, period_days, slack_notice
         FROM session_cleanups ORDER BY session_id`,
    );
    return {
      rows,
      receipts: (await client.query("SELECT 1 FROM receipts")).rows.length,
      outbox: (await client.query("SELECT 1 FROM slack_outbox")).rows.length,
    };
  }

  test("a pass that cannot read the period skips the step: nothing told, no line but one warning naming only the key", async () => {
    const sessionId = await longUnused();
    await saved({ refused_env: "X" });
    // The save keeps a receipt of its own.
    const before = await written();
    const log = logger();
    expect(await sessionCleanupStep(db(), log, ignore)()).toBeNull();
    expect(await written()).toBe(before);
    expect(log.lines).toEqual([
      {
        message: "Inactive session cleanup skipped: its setting cannot be read",
        fields: {
          error:
            "session_cleanup_after_days has no value this release accepts; save it in Workspace settings > Runtime > Session rules",
          setting: "session_cleanup_after_days",
        },
      },
    ]);
    expect(JSON.stringify(log.lines)).not.toContain(sessionId);
  });

  test("a period that becomes unreadable after a session's deletion was booked leaves that session as it was, not let go as if the cleanup were off", async () => {
    const sessionId = await longUnused();
    await saved(30);
    expect(await sessionCleanupStep(db(), logger(), ignore)()).toMatchObject({
      periodDays: 30,
      booked: 1,
    });
    const told = await cleanupState();
    expect(told.rows).toEqual([
      {
        session_id: sessionId,
        state: "deleted",
        period_days: 30,
        slack_notice: "no_thread",
      },
    ]);

    await freeTheHour();
    await client.query(
      "UPDATE installation_config SET value = $1::jsonb WHERE key = 'session_cleanup_after_days'",
      [JSON.stringify({ refused_env: "X" })],
    );
    const log = logger();
    expect(await sessionCleanupStep(db(), log, ignore)()).toBeNull();
    expect(await cleanupState()).toEqual(told);
    expect(log.lines.map((line) => line.message)).toEqual([
      "Inactive session cleanup skipped: its setting cannot be read",
    ]);
  });

  test("settings that cannot be read at all skip the step with one warning without a key and write nothing", async () => {
    const sessionId = await longUnused();
    await saved(30);
    await sessionCleanupStep(db(), logger(), ignore)();
    const told = await cleanupState();
    expect(told.rows).toHaveLength(1);

    await freeTheHour();
    await client.exec(
      "ALTER TABLE installation_config RENAME TO installation_config_away",
    );
    const log = logger();
    try {
      expect(await sessionCleanupStep(db(), log, ignore)()).toBeNull();
    } finally {
      await client.exec(
        "ALTER TABLE installation_config_away RENAME TO installation_config",
      );
    }
    expect(await cleanupState()).toEqual(told);
    expect(log.lines.at(-1)).toEqual({
      message: "Inactive session cleanup skipped: its setting cannot be read",
      fields: {
        error: "the installation settings could not be read",
        setting: null,
      },
    });
    expect(JSON.stringify(log.lines)).not.toContain(sessionId);
  });

  const savedDryRun = (value: unknown) =>
    createPostgresInstallationConfigStore(db()).importValue(
      "reconciler_dry_run",
      value,
    );

  test("a pass writes unless the console's dry run is saved on", async () => {
    expect(await passDryRun(db(), logger(), false)).toBe(false);
    await savedDryRun(true);
    expect(await passDryRun(db(), logger(), false)).toBe(true);
  });

  test("--dry-run beats a console that says write", async () => {
    await savedDryRun(false);
    expect(await passDryRun(db(), logger(), true)).toBe(true);
  });

  test("a blocked session_cleanup_after_days runs every other step, cleans no session, and fails the pass", async () => {
    const sessionId = await longUnused();
    await saved({ refused_env: "X" });
    // The save keeps a receipt of its own.
    const before = await written();
    const log = logger();

    const outcome = await reconcilerPass(
      db() as unknown as NodePgDatabase<typeof tables>,
      {},
      log,
      false,
    ).then(
      () => "ended" as const,
      (error: unknown) => error,
    );

    expect(outcome).toBeInstanceOf(InstallationConfigUnavailableError);
    expect((outcome as InstallationConfigUnavailableError).key).toBe(
      "session_cleanup_after_days",
    );
    // The cleanup it needs the setting for was not done.
    expect(await written()).toBe(before);
    const kept = await client.query("SELECT 1 FROM sessions WHERE id = $1", [
      sessionId,
    ]);
    expect(kept.rows).toHaveLength(1);
    // The steps after it, in the run and in the pass, still ran.
    const messages = log.lines.map((line) => line.message);
    expect(messages).toContain("Tool calls projected");
    expect(messages).toContain("Provider exchange ledger reconciled");
    expect(messages).toContain("Task proposal expiry completed");
  });
  test("the pass closes a routine draft's proposal past its time with the task ones", async () => {
    const workspaceId = crypto.randomUUID();
    await db()
      .insert(schema.workspaces)
      .values({ id: workspaceId, slug: "routine-expiry", name: "routines" });
    const agentId = await fixtureAgent(db(), {
      id: crypto.randomUUID(),
      workspaceId,
      managingTeamId: await fixtureTeam(db(), workspaceId),
      slug: "routine-proposer",
      name: "routine proposer",
    });
    const conversations = schema.createPostgresConversationStore(db());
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
    const turnId = crypto.randomUUID();
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind, requester_id)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'agent', $6)`,
      [turnId, workspaceId, agentId, conversation.id, topic.id, agentId],
    );
    const installationId = crypto.randomUUID();
    await client.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0EXPIRE', 'T0EXPIRE')",
      [installationId, workspaceId],
    );
    const proposalId = crypto.randomUUID();
    await client.query(
      `INSERT INTO routine_proposals (id, workspace_id, agent_id,
         conversation_id, topic_id, turn_id, installation_id, channel_id,
         thread_ts, draft, state, opened_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'C0EXPIRE', NULL, '{}'::jsonb,
         'open', now() - interval '2 days', now() - interval '1 day')`,
      [
        proposalId,
        workspaceId,
        agentId,
        conversation.id,
        topic.id,
        turnId,
        installationId,
      ],
    );
    await saved(30);
    const log = logger();

    await reconcilerPass(
      db() as unknown as NodePgDatabase<typeof tables>,
      {},
      log,
      false,
    );

    const state = await client.query<{ state: string }>(
      "SELECT state FROM routine_proposals WHERE id = $1",
      [proposalId],
    );
    expect(state.rows).toEqual([{ state: "expired" }]);
    expect(
      log.lines.find(
        (line) => line.message === "Task proposal expiry completed",
      )?.fields,
    ).toMatchObject({ expired_count: 1, unclosed_count: 1 });
  });
  test("a pass deletes no authorization decision, tool call audit or egress refusal, however far past the workspace's audit retention", async () => {
    const workspaceId = crypto.randomUUID();
    await client.query(
      `INSERT INTO workspaces (id, slug, name, settings)
       VALUES ($1::uuid, 'ws-' || $1::text, 'Acme', '{"audit_retention_days": 30}')`,
      [workspaceId],
    );
    const ids: string[] = [];
    for (const [table, insert] of [
      [
        "authz_decisions",
        `INSERT INTO authz_decisions (id, at, owner_id, workspace_id, surface,
           action, resource_kind, outcome, reason_code, policy_version,
           request_id)
         VALUES (gen_random_uuid(), now() - interval '400 days', 'owner', $1,
           '{"kind":"api"}', 'session.read', 'session', 'deny', 'role', 'v1',
           'req') RETURNING id`,
      ],
      [
        "tool_call_audits",
        `INSERT INTO tool_call_audits (at, workspace_id, owner_id, session_id,
           turn_id, attempt_id, call_key, phase, tool_name, decision, basis,
           source, record_version)
         VALUES (now() - interval '400 days', $1, 'owner', gen_random_uuid(),
           1, 'att_1', gen_random_uuid()::text, 'decided', 'Bash', 'allow',
           'trusted_tool', 'worker_report', 1) RETURNING id`,
      ],
    ] as const) {
      const made = await client.query<{ id: string }>(insert, [workspaceId]);
      ids.push(`${table}:${made.rows[0]?.id}`);
    }
    const sessionId = await longUnused();
    await client.query("UPDATE sessions SET workspace_id = $1 WHERE id = $2", [
      workspaceId,
      sessionId,
    ]);
    // The refusal's attempt is not under test.
    await client.query("SET session_replication_role = replica");
    const refusal = await client.query<{ id: string }>(
      `INSERT INTO egress_denials (id, session_id, attempt_id, host, port,
         created_at)
       VALUES (gen_random_uuid(), $1, 'att_1', 'refused.invalid', 443,
         now() - interval '400 days') RETURNING id`,
      [sessionId],
    );
    await client.query("RESET session_replication_role");
    ids.push(`egress_denials:${refusal.rows[0]?.id}`);

    await reconcilerPass(
      db() as unknown as NodePgDatabase<typeof tables>,
      {},
      logger(),
      false,
    );

    const left = await client.query<{ id: string }>(
      `SELECT * FROM (
         SELECT 'authz_decisions:' || id AS id FROM authz_decisions
         UNION ALL SELECT 'tool_call_audits:' || id FROM tool_call_audits
         UNION ALL SELECT 'egress_denials:' || id FROM egress_denials
       ) a WHERE id = ANY($1::text[])`,
      [ids],
    );
    expect(left.rows.map(({ id }) => id).sort()).toEqual(ids.sort());
    // So the next test's start may delete the session.
    await client.query("DELETE FROM egress_denials WHERE session_id = $1", [
      sessionId,
    ]);
  });

  test("a pass clears the payload a processed Slack event still holds, a dry run does not, and a clearing that fails leaves the pass", async () => {
    await client.exec(`
      SET session_replication_role = replica;
      INSERT INTO slack_inbound_events (id, workspace_id, agent_id, slack_app_id, team_id, app_id, event_id, event_type, status, payload)
      SELECT gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'T0', 'A0', 'Ev1', 'app_mention', 'processed', '{"event":{"text":"hi"}}';
      RESET session_replication_role`);
    const held = async () =>
      (
        await client.query(
          "SELECT 1 FROM slack_inbound_events WHERE payload IS NOT NULL",
        )
      ).rows.length;
    const log = logger();
    const purge = schema.processedSlackInboundPayloadPurge({
      pageSize: 10,
      budgetMs: 1_000,
      restMs: 60_000,
    });
    const pass = (dryRun: boolean, purgeProcessed: typeof purge) =>
      reconcilerPass(
        db() as unknown as NodePgDatabase<typeof tables>,
        {},
        log,
        dryRun,
        purgeProcessed,
      );
    await pass(true, purge);
    await pass(false, () => Promise.reject(new Error("lost")));
    expect(await held()).toBe(1);
    expect(log.lines).toContainEqual({
      message: "Payloads of processed Slack events were not cleared",
      fields: { error: "Error: lost" },
    });
    await pass(false, purge);
    expect(await held()).toBe(0);
  });

  test("a readable session_cleanup_after_days ends the pass without failing it", async () => {
    await saved(30);
    await expect(
      reconcilerPass(
        db() as unknown as NodePgDatabase<typeof tables>,
        {},
        logger(),
        false,
      ),
    ).resolves.toBeUndefined();
  });

  test("a pass that cannot stop revoked turns runs the steps after it, and fails with that error", async () => {
    // Of the pass's statements, only that step's reads who asked for a turn.
    const lost = new Error("lost");
    const failing = new Proxy(client, {
      get(target, name) {
        const value = Reflect.get(target, name);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) =>
          name === "query" && String(args[0]).includes('"requester_kind" in')
            ? Promise.reject(lost)
            : value.apply(target, args);
      },
    });
    const sessionId = await longUnused();
    const workspaceId = crypto.randomUUID();
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1::uuid, 'ws-' || $1::text, 'Acme')",
      [workspaceId],
    );
    await client.query(
      `UPDATE sessions SET takeover_required_at = now(), workspace_id = $2
       WHERE id = $1`,
      [sessionId, workspaceId],
    );
    const log = logger();
    await expect(
      reconcilerPass(
        drizzle(failing, { schema: tables }) as unknown as NodePgDatabase<
          typeof tables
        >,
        {},
        log,
        false,
      ),
    ).rejects.toMatchObject({ cause: lost });
    const messages = log.lines.map((line) => line.message);
    expect(messages).toContain(
      "Turns whose requester lost their right were not stopped",
    );
    expect(messages).toContain("Shared sessions released from takeover");
  });

  test("a blocked dry run fails the pass before any step, so it writes nothing; --dry-run still runs", async () => {
    await savedDryRun({ refused_env: "RECONCILER_DRY_RUN" });
    await expect(passDryRun(db(), logger(), false)).rejects.toThrow(
      new InstallationConfigUnavailableError("reconciler_dry_run").message,
    );
    expect(await passDryRun(db(), logger(), true)).toBe(true);
  });
});

describe("a reconciler pass without its database", () => {
  // No server listens on port 1, so every connection is refused at once.
  const refused = { DATABASE_URL: "postgres://nobody@127.0.0.1:1/none" };
  const passTimeoutMs = PASS_LOOP_ROLES.reconciler.passTimeoutSec * 1_000;

  test("one that refuses the connection fails the pass", async () => {
    const failed = await main(refused).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(Error);
    // It is not known whether there is anything to wait for.
    expect(failed).not.toBeInstanceOf(DeletionsNotReplayedError);
  });

  test("one that never answers fails the pass within the pass's time", async () => {
    // Takes the connection and says nothing, as a frozen server does.
    const silent = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { data() {} },
    });
    try {
      const started = performance.now();
      await expect(
        main({
          DATABASE_URL: `postgres://nobody@127.0.0.1:${silent.port}/none`,
        }),
      ).rejects.toThrow();
      expect(performance.now() - started).toBeLessThan(passTimeoutMs);
    } finally {
      silent.stop(true);
    }
  }, 30_000);

  test("the loop counts each such pass failed, and gives up once failures run out", async () => {
    const dir = await mkdtemp(join(tmpdir(), "reconciler-loop-"));
    const sink = new MemoryLogSink();
    try {
      const statusFile = join(dir, "status.json");
      const code = await runPassLoop({
        name: "Reconciler",
        command: [
          process.execPath,
          join(import.meta.dir, "..", "main.ts"),
          "reconciler",
          "--serve",
        ],
        env: refused,
        config: {
          intervalMs: 10,
          passTimeoutMs,
          killGraceMs: 300,
          maxConsecutiveFailures: 2,
          statusFile,
        },
        logger: new StructuredLogger({ sinks: [sink] }),
      });

      expect(code).toBe(1);
      expect(await readStatus(statusFile)).toMatchObject({
        passes: 2,
        consecutiveFailures: 2,
        lastSuccessAt: null,
        lastFailureReason: "pass exited with code 1",
      });
      expect(sink.records.map((record) => record.message)).toEqual([
        "Reconciler pass failed",
        "Reconciler pass failed",
        "Reconciler giving up after consecutive failed passes",
      ]);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  }, 60_000);
});
