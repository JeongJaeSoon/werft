import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import * as schema from "@werft-ai/db";
import { createPostgresInstallationConfigStore } from "@werft-ai/db";
import { createLogger } from "@werft-ai/observability";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { queueDatabaseUrl as reconcilerDatabaseUrl } from "../database-url.ts";
import { passDryRun, sessionCleanupStep } from "./main.ts";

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
  beforeAll(async () => {
    client = await migratedPGlite();
  });
  afterAll(async () => {
    await client.close();
  });
  beforeEach(async () => {
    await client.exec(
      "DELETE FROM receipts; DELETE FROM slack_outbox; DELETE FROM session_cleanups; DELETE FROM session_cleanup_sweep; DELETE FROM sessions; DELETE FROM installation_config",
    );
  });

  const db = () => drizzle(client, { schema }) as unknown as schema.Database;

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

  const saved = (value: unknown) =>
    createPostgresInstallationConfigStore(db()).importValue(
      "session_cleanup_after_days",
      value,
    );

  /** A closed session no one used for 40 days, with no thread. */
  async function longUnused(): Promise<string> {
    const id = crypto.randomUUID();
    await client.query(
      `INSERT INTO sessions (id, owner_id, repo_url, branch, status,
         admission_state, created_at)
       VALUES ($1, 'owner-cleanup', 'https://example.invalid/r.git', 'main',
         'stopped', 'closed', now() - interval '40 days')`,
      [id],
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
    const applied = await sessionCleanupStep(db(), log)();
    expect(applied).toMatchObject({ periodDays: 30, notified: 1, failed: 0 });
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
        state: "notified",
        period_days: 30,
        slack_notice: "no_thread",
      },
    ]);
    expect(log.lines).toEqual([]);
  });

  test("with nothing saved the cleanup is off and the pass writes nothing", async () => {
    await longUnused();
    const log = logger();
    expect(await sessionCleanupStep(db(), log)()).toBeNull();
    expect(Number(await written())).toBe(0);
    expect(log.lines).toEqual([]);
  });

  /**
   * A run takes the hour; a later pass that wrongly applied 0 would be turned
   * away by it instead of letting the told session go, so the test frees it.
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
    const log = logger();
    expect(await sessionCleanupStep(db(), log)()).toBeNull();
    expect(Number(await written())).toBe(0);
    expect(log.lines).toEqual([
      {
        message: "Inactive session cleanup skipped: its setting cannot be read",
        fields: {
          error:
            "session_cleanup_after_days has no value this release accepts; save it in Settings > Workspace > Execution settings",
          setting: "session_cleanup_after_days",
        },
      },
    ]);
    expect(JSON.stringify(log.lines)).not.toContain(sessionId);
  });

  test("a period that becomes unreadable after a session was told leaves that session as it was, not let go as if the cleanup were off", async () => {
    const sessionId = await longUnused();
    await saved(30);
    expect(await sessionCleanupStep(db(), logger())()).toMatchObject({
      periodDays: 30,
      notified: 1,
    });
    const told = await cleanupState();
    expect(told.rows).toEqual([
      {
        session_id: sessionId,
        state: "notified",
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
    expect(await sessionCleanupStep(db(), log)()).toBeNull();
    expect(await cleanupState()).toEqual(told);
    expect(log.lines.map((line) => line.message)).toEqual([
      "Inactive session cleanup skipped: its setting cannot be read",
    ]);
  });

  test("settings that cannot be read at all skip the step with one warning without a key and write nothing", async () => {
    const sessionId = await longUnused();
    await saved(30);
    await sessionCleanupStep(db(), logger())();
    const told = await cleanupState();
    expect(told.rows).toHaveLength(1);

    await freeTheHour();
    await client.exec(
      "ALTER TABLE installation_config RENAME TO installation_config_away",
    );
    const log = logger();
    try {
      expect(await sessionCleanupStep(db(), log)()).toBeNull();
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

  test("a blocked dry run is no answer, so the pass writes nothing; --dry-run still runs", async () => {
    await savedDryRun({ refused_env: "RECONCILER_DRY_RUN" });
    expect(await passDryRun(db(), logger(), false)).toBeNull();
    expect(await passDryRun(db(), logger(), true)).toBe(true);
  });
});
