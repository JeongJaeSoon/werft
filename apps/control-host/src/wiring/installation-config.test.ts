import { describe, expect, jest, spyOn, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import {
  INSTALLATION_CONFIG,
  INSTALLATION_CONFIG_KEYS,
  type InstallationConfigValues,
  installationConfigRemovedEnvOf,
} from "@werft-ai/contracts";
import type { Database, InstallationConfigStore } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import { createPostgresInstallationConfigStore } from "@werft-ai/db";
import { createEnforcedPool } from "@werft-ai/db/pool";
import * as tables from "@werft-ai/db/schema";
import { createLogger } from "@werft-ai/observability";
import { InstallationConfigUnavailableError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle as drizzlePool } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import {
  createInstallationConfigSource,
  INSTALLATION_CONFIG_TIMING,
  installationConfigOf,
  removedSettingsIn,
} from "./installation-config.ts";
import {
  migrateStep,
  requireSnapshotCarry,
} from "./installation-config-carry.ts";
import { FIXED_SETTINGS } from "./retired-settings.ts";

function memoryStore(initial: Record<string, unknown> = {}) {
  const saved: Record<string, unknown> = { ...initial };
  const calls = { readAll: 0 };
  let failing = false;
  const store: InstallationConfigStore = {
    async readAll() {
      calls.readAll++;
      if (failing) throw new Error("database is down");
      return { ...saved };
    },
    async setValues({ values }) {
      Object.assign(saved, values);
      return { changed: true };
    },
    allowedAddresses: async () => [],
    budgetTimeZoneChange: async () => null,
    async importValue(key, value) {
      if (failing) throw new Error("database is down");
      if (key in saved) return false;
      saved[key] = value;
      return true;
    },
  };
  return {
    store,
    saved,
    calls,
    fail: (on: boolean) => {
      failing = on;
    },
  };
}

describe("removedSettingsIn", () => {
  const REMOVED = INSTALLATION_CONFIG_KEYS.flatMap(
    installationConfigRemovedEnvOf,
  );

  test("every old variable set is named as ignored in one line, whatever it holds, and its value is not", () => {
    for (const raw of ["0", "metadata", "-1", "objects.example.com:443"]) {
      const env = Object.fromEntries(REMOVED.map((name) => [name, raw]));
      expect(removedSettingsIn({ ...env, QUEUED_INPUT_LIMIT: "5" })).toEqual([
        `Ignored removed settings: ${REMOVED.join(", ")}`,
      ]);
    }
  });

  test("one unset or blank, as Compose hands an unset one on, is not named", () => {
    expect(removedSettingsIn({})).toEqual([]);
    for (const raw of ["", " ", "\t"]) {
      expect(
        removedSettingsIn(
          Object.fromEntries(REMOVED.map((name) => [name, raw])),
        ),
      ).toEqual([]);
    }
  });
});

function sourceOver(
  memory: ReturnType<typeof memoryStore>,
  defaults: Partial<InstallationConfigValues> = {},
) {
  let clock = 0;
  const warnings: string[] = [];
  const source = createInstallationConfigSource({
    store: memory.store,
    warn: (message: string) => warnings.push(message),
    refreshMs: 10_000,
    retryMs: 60_000,
    maxStaleMs: 60_000,
    defaults,
    now: () => clock,
  });
  return {
    source,
    warnings,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("createInstallationConfigSource", () => {
  // What a rollback leaves: a row of a key the older release does not have.
  test("a saved key this build does not know is passed over", async () => {
    const { source, warnings } = sourceOver(
      memoryStore({ a_later_switch_enabled: true }),
    );
    expect(await source.get("pending_request_ttl_sec")).toBe(1800);
    expect(await source.view()).not.toHaveProperty("a_later_switch_enabled");
    expect(warnings).toEqual([]);
  });

  test("nothing saved is the default", async () => {
    const { source } = sourceOver(memoryStore());
    expect(await source.get("pending_request_ttl_sec")).toBe(1800);
    expect((await source.view()).pending_request_ttl_sec).toEqual({
      value: 1800,
      default: 1800,
      saved: false,
      blocked: false,
    });
    expect(await source.sessionLimits()).toEqual({
      storageLimitBytes: 1_073_741_824,
      sessionCostLimitUsd: 25,
      sessionTokenLimit: null,
    });
    expect(await source.get("workspace_enforce")).toBe("warn");
    expect(await source.workerLimits()).toEqual({
      maxTurnSeconds: 3600,
      providerMaxRetries: 2,
    });
    expect(source.loaded()).toBe(true);
  });

  test("a process's own default applies and shows until an owner saves the other", async () => {
    const memory = memoryStore();
    const { source, advance } = sourceOver(memory, {
      session_title_by_model: false,
    });
    expect(await source.get("session_title_by_model")).toBe(false);
    expect((await source.view()).session_title_by_model).toEqual({
      value: false,
      default: false,
      saved: false,
      blocked: false,
    });
    expect(await source.get("turn_yield_enabled")).toBe(true);
    memory.saved.session_title_by_model = true;
    advance(10_000);
    expect(await source.get("session_title_by_model")).toBe(true);
  });

  test("with nothing saved an idle worker waits 120 s", async () => {
    const { source } = sourceOver(memoryStore());
    expect(await source.get("worker_idle_sec")).toBe(120);
    expect((await source.view()).worker_idle_sec).toEqual({
      value: 120,
      default: 120,
      saved: false,
      blocked: false,
    });
  });

  test("a saved 1800 stays 1800 under the lower default", async () => {
    const { source } = sourceOver(memoryStore({ worker_idle_sec: 1800 }));
    expect(await source.get("worker_idle_sec")).toBe(1800);
    expect((await source.view()).worker_idle_sec).toEqual({
      value: 1800,
      default: INSTALLATION_CONFIG.worker_idle_sec.default,
      saved: true,
      blocked: false,
    });
  });

  test("a request that can park is always given its park terms: nothing saved, a false left by the removed switch, or the waits saved", async () => {
    const terms = (saved: Record<string, unknown>) =>
      sourceOver(memoryStore(saved)).source.timedPark();
    const defaults = { parkAfterMs: 300_000, parkedTtlMs: 604_800_000 };
    expect(await terms({})).toEqual(defaults);
    expect(await terms({ timed_park_enabled: false })).toEqual(defaults);
    expect(
      await terms({
        timed_park_enabled: false,
        pending_request_park_after_sec: 60,
        parked_request_ttl_sec: 86_400,
      }),
    ).toEqual({ parkAfterMs: 60_000, parkedTtlMs: 86_400_000 });
  });

  // Rows are never deleted, so an installation that saved either key keeps
  // its row, a valid value or one migrate could not carry in.
  for (const left of [
    { queue_long_share_percent: 60, timed_park_enabled: true },
    { queue_long_share_percent: 60, timed_park_enabled: false },
    {
      queue_long_share_percent: { refused_env: "QUEUE_LONG_SHARE" },
      timed_park_enabled: "yes",
    },
  ]) {
    test(`rows the long-share and timed-park keys left (${JSON.stringify(left)}) are read past: not shown, blocking nothing, parks still on`, async () => {
      const { source } = sourceOver(memoryStore(left));
      const view = await source.view();
      expect(Object.keys(view)).not.toContain("queue_long_share_percent");
      expect(Object.keys(view)).not.toContain("timed_park_enabled");
      expect(
        Object.entries(view)
          .filter(([, entry]) => entry.blocked)
          .map(([key]) => key),
      ).toEqual([]);
      expect(await source.timedPark()).toEqual({
        parkAfterMs: 300_000,
        parkedTtlMs: 604_800_000,
      });
      expect(await source.sessionLimits()).toEqual({
        storageLimitBytes: 1_073_741_824,
        sessionCostLimitUsd: 25,
        sessionTokenLimit: null,
      });
    });
  }

  test("rows removed keys left behind are read past: not shown, blocking nothing", async () => {
    const left = {
      unknown_price_session_token_limit: 0,
      queue_long_session_sec: 1200,
      turn_yield_after_sec: 900,
      conversation_slots: 1,
      conversation_cells: 12,
      trace_content_mode: "metadata",
      trace_content_bytes: { refused_env: "TRACE_CONTENT_MAX_BYTES" },
      trace_bytes_per_trace: 1024,
    };
    const { source, warnings } = sourceOver(memoryStore(left));
    const view = await source.view();
    for (const key of Object.keys(left)) expect(view).not.toHaveProperty(key);
    expect(Object.values(view).filter((entry) => entry.blocked)).toEqual([]);
    expect(await source.sessionBudget()).toEqual({
      costUsd: 25,
      tokens: null,
    });
    expect(warnings).toEqual([]);
  });

  test("a saved token limit of 0 sets none; any other is the limit", async () => {
    const memory = memoryStore({ session_token_limit: 0 });
    const { source, advance } = sourceOver(memory);
    expect((await source.sessionBudget()).tokens).toBeNull();
    memory.saved.session_token_limit = 500_000;
    advance(10_000);
    expect(await source.sessionBudget()).toEqual({
      costUsd: 25,
      tokens: 500_000,
    });
  });

  test("a refused carry blocks its key until a value is saved, instead of running on the default", async () => {
    const memory = memoryStore({
      pending_request_ttl_sec: { refused_env: "PENDING_REQUEST_TTL_SEC" },
    });
    const { source } = sourceOver(memory);
    await source.started;
    await expect(source.get("pending_request_ttl_sec")).rejects.toBeInstanceOf(
      InstallationConfigUnavailableError,
    );
    expect((await source.view()).pending_request_ttl_sec).toEqual({
      value: 1800,
      default: 1800,
      saved: false,
      blocked: true,
    });
    // Saving the default itself unblocks it.
    await memory.store.setValues({
      values: { pending_request_ttl_sec: 1800 },
      audit: { userId: "u", workspaceId: "w", receiptId: "r", requestId: "q" },
    });
    expect((await source.view()).pending_request_ttl_sec).toEqual({
      value: 1800,
      default: 1800,
      saved: true,
      blocked: false,
    });
    expect(await source.get("pending_request_ttl_sec")).toBe(1800);
  });

  test("a blocked key refuses only what reads it", async () => {
    const memory = memoryStore({
      storage_limit_bytes: { refused_env: "STORAGE_LIMIT_BYTES" },
    });
    const { source } = sourceOver(memory);
    await expect(source.sessionLimits()).rejects.toBeInstanceOf(
      InstallationConfigUnavailableError,
    );
    expect(await source.sessionBudget()).toEqual({ costUsd: 25, tokens: null });
    expect(await source.get("workspace_enforce")).toBe("warn");
    expect(await source.workerLimits()).toEqual({
      maxTurnSeconds: 3600,
      providerMaxRetries: 2,
    });
  });

  test.each([1200, { refused_env: "MAX_TURN_SECONDS" }])(
    "a turn runs 3600 seconds whatever is saved for it (%p), and blocked retries refuse the worker limits",
    async (stored) => {
      const memory = memoryStore({ max_turn_seconds: stored });
      const { source, advance } = sourceOver(memory);
      expect(await source.workerLimits()).toEqual({
        maxTurnSeconds: 3600,
        providerMaxRetries: 2,
      });
      expect(memory.saved.max_turn_seconds).toEqual(stored);
      memory.saved.provider_max_retries = {
        refused_env: "PROVIDER_MAX_RETRIES",
      };
      advance(10_000);
      const refused = await source.workerLimits().catch((error) => error);
      expect(refused).toBeInstanceOf(InstallationConfigUnavailableError);
      expect((refused as InstallationConfigUnavailableError).key).toBe(
        "provider_max_retries",
      );
      // The session limits read nothing of it.
      expect((await source.sessionLimits()).storageLimitBytes).toBe(
        1_073_741_824,
      );
    },
  );

  // Rows are never deleted, so an installation that saved either key keeps
  // its row, a valid value or one migrate could not carry in.
  for (const left of [
    { queued_input_limit_per_session: 5, judgment_buffer_limit_per_channel: 2 },
    {
      queued_input_limit_per_session: { refused_env: "QUEUED_INPUT_LIMIT" },
      judgment_buffer_limit_per_channel: 0,
    },
  ]) {
    test(`rows the queued-input and buffer keys left (${JSON.stringify(left)}) are read past: not shown, blocking nothing`, async () => {
      const { source } = sourceOver(memoryStore(left));
      expect(await source.sessionLimits()).toEqual({
        storageLimitBytes: 1_073_741_824,
        sessionCostLimitUsd: 25,
        sessionTokenLimit: null,
      });
      const view = await source.view();
      expect(Object.keys(view)).not.toContain("queued_input_limit_per_session");
      expect(Object.keys(view)).not.toContain(
        "judgment_buffer_limit_per_channel",
      );
      expect(
        Object.entries(view)
          .filter(([, entry]) => entry.blocked)
          .map(([key]) => key),
      ).toEqual([]);
    });
  }

  test("the workspace TTLs come from one read in milliseconds, and any blocked refuses all", async () => {
    const memory = memoryStore({
      workspace_stopped_ttl_sec: 0,
      workspace_detached_ttl_sec: 3_600,
    });
    const { source, advance } = sourceOver(memory);
    expect(await source.workspaceTtls()).toEqual({
      stoppedTtlMs: 0,
      pausedTtlMs: 86_400_000,
      detachedTtlMs: 3_600_000,
    });
    memory.saved.workspace_detached_ttl_sec = {
      refused_env: "EXECUTION_WORKSPACE_DETACHED_TTL_SEC",
    };
    advance(10_000);
    const refused = await source.workspaceTtls().catch((error) => error);
    expect(refused).toBeInstanceOf(InstallationConfigUnavailableError);
    expect((refused as InstallationConfigUnavailableError).key).toBe(
      "workspace_detached_ttl_sec",
    );
    expect(await source.workerLimits()).toEqual({
      maxTurnSeconds: 3600,
      providerMaxRetries: 2,
    });
  });

  test("the age older workspaces are kept for is the one saved while it was a setting, and none where that is no number", async () => {
    const memory = memoryStore();
    const { source, advance } = sourceOver(memory);
    for (const [saved, age] of [
      [undefined, null],
      [86_400, 86_400],
      [{ refused_env: "AGE" }, null],
    ] as const) {
      if (saved !== undefined) memory.saved.workspace_gc_min_age_sec = saved;
      advance(10_000);
      expect(await source.workspaceGcSetAgeSec()).toBe(age);
    }
  });

  test("a saved value that breaks the key's rule blocks the key instead of running on the default", async () => {
    const memory = memoryStore({ pending_request_ttl_sec: 0 });
    const { source } = sourceOver(memory);
    await source.started;
    await expect(source.get("pending_request_ttl_sec")).rejects.toBeInstanceOf(
      InstallationConfigUnavailableError,
    );
    expect((await source.view()).pending_request_ttl_sec.blocked).toBe(true);
  });

  test("a view that cannot read keeps what the process applies", async () => {
    const memory = memoryStore({ pending_request_ttl_sec: 60 });
    const { source } = sourceOver(memory);
    await source.started;
    expect(await source.get("pending_request_ttl_sec")).toBe(60);
    memory.fail(true);
    await expect(source.view()).rejects.toThrow("database is down");
    expect(await source.get("pending_request_ttl_sec")).toBe(60);
    expect(source.loaded()).toBe(true);
  });

  test("values are read again only once older than the refresh interval", async () => {
    const memory = memoryStore({ pending_request_ttl_sec: 60 });
    const { source, advance } = sourceOver(memory);
    await source.started;
    const reads = memory.calls.readAll;
    memory.saved.pending_request_ttl_sec = 75;
    expect(await source.get("pending_request_ttl_sec")).toBe(60);
    expect(memory.calls.readAll).toBe(reads);
    advance(10_000);
    expect(await source.get("pending_request_ttl_sec")).toBe(75);
  });

  test("a failed reload keeps the last values only until they are too old, then refuses", async () => {
    const memory = memoryStore({ session_cost_limit_usd: 5 });
    const { source, advance, warnings } = sourceOver(memory);
    await source.started;
    memory.fail(true);
    advance(10_000);
    expect(await source.get("session_cost_limit_usd")).toBe(5);
    expect(warnings).toEqual([
      "Installation config could not be read; keeping the last",
    ]);
    advance(50_000);
    const refused = await source.get("session_cost_limit_usd").catch((e) => e);
    expect(refused).toBeInstanceOf(InstallationConfigUnavailableError);
    expect((refused as InstallationConfigUnavailableError).key).toBeNull();
    expect(warnings.at(-1)).toBe(
      "Installation config could not be read; refusing what it sets",
    );
    memory.fail(false);
    expect(await source.get("session_cost_limit_usd")).toBe(5);
  });

  test("a database that is down at start does not block the start; nothing is applied until a read succeeds", async () => {
    const memory = memoryStore({ pending_request_ttl_sec: 90 });
    memory.fail(true);
    const { source, warnings } = sourceOver(memory);
    await source.started;
    expect(warnings).toEqual([
      "Installation config could not be read; retrying",
    ]);
    expect(source.loaded()).toBe(false);
    await expect(source.get("pending_request_ttl_sec")).rejects.toBeInstanceOf(
      InstallationConfigUnavailableError,
    );
    memory.fail(false);
    expect(await source.get("pending_request_ttl_sec")).toBe(90);
  });

  test("a save shows at once in the view of the process that made it", async () => {
    const memory = memoryStore({ pending_request_ttl_sec: 60 });
    const { source } = sourceOver(memory);
    await source.started;
    expect(await source.get("pending_request_ttl_sec")).toBe(60);
    await memory.store.setValues({
      values: { pending_request_ttl_sec: 300 },
      audit: { userId: "u", workspaceId: "w", receiptId: "r", requestId: "q" },
    });
    expect((await source.view()).pending_request_ttl_sec.value).toBe(300);
    expect(await source.get("pending_request_ttl_sec")).toBe(300);
  });
});

describe("installationConfigOf, a pass's own source", () => {
  test("a read its pool closed on is not tried again, and one nobody asked for never starts", async () => {
    // Takes connections and answers none, so the first one never opens and
    // the reads wait in line for it until the pool closes.
    const silent = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { data() {} },
    });
    const pool = createEnforcedPool(
      `postgres://127.0.0.1:${silent.port}/none`,
      createLogger({ sinks: [] }),
      "slack",
      { connectMs: 50, statementMs: 50, queryMs: 50 },
      { max: 1 },
    );
    const connects = spyOn(pool, "connect");
    const db = drizzlePool(pool, { schema: tables }) as unknown as Database;
    const warnings: string[] = [];
    const warn = (message: string) => void warnings.push(message);
    const turns = async () => {
      for (let n = 0; n < 50; n += 1) await Promise.resolve();
    };
    jest.useFakeTimers();
    try {
      const opening = pool.connect().catch(() => {});
      const asked = installationConfigOf(db, { warn })
        .sessionLimits()
        .catch((error: unknown) => error);
      // Handed on to a step that did not come to read it.
      installationConfigOf(db, { warn });
      await turns();
      const ended = pool.end();
      expect(await asked).toBeInstanceOf(InstallationConfigUnavailableError);
      jest.advanceTimersByTime(50);
      await opening;
      await ended;
      await turns();
      const told = () => ({
        reads: connects.mock.calls.length,
        warnings: warnings.length,
      });
      const atClose = told();
      for (let n = 0; n < 3; n += 1) {
        jest.advanceTimersByTime(INSTALLATION_CONFIG_TIMING.retryMs);
        await turns();
      }
      expect(told()).toEqual(atClose);
      expect(warnings).toEqual([
        "Installation config could not be read; refusing what it sets",
      ]);
    } finally {
      jest.useRealTimers();
      silent.stop(true);
    }
  });

  test("the pass after one that could not read goes by what was saved in between", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema: tables }) as unknown as Database;
      const save = (seconds: number) =>
        createPostgresInstallationConfigStore(db).importValue(
          "pending_request_ttl_sec",
          seconds,
        );
      const down = new Proxy(db, {
        get: (target, name) =>
          name === "select"
            ? () => {
                throw new Error("database is down");
              }
            : Reflect.get(target, name),
      });
      const warn = () => {};
      await expect(
        installationConfigOf(down, { warn }).get("pending_request_ttl_sec"),
      ).rejects.toBeInstanceOf(InstallationConfigUnavailableError);
      await save(45);
      expect(
        await installationConfigOf(db, { warn }).get("pending_request_ttl_sec"),
      ).toBe(45);
    } finally {
      await client.close();
    }
  }, 60_000);

  test("saved values of removed settings are in no list, and every setting still reads", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema: tables }) as unknown as Database;
      const store = createPostgresInstallationConfigStore(db);
      await store.importValue("workspace_reuse", false);
      for (const key of Object.keys(FIXED_SETTINGS)) {
        await store.importValue(key, 1);
      }
      await store.importValue("worker_idle_sec", 300);
      const source = installationConfigOf(db, { warn: () => {} });
      await source.started;
      const view = await source.view();
      expect(Object.keys(view).sort()).toEqual(
        [...INSTALLATION_CONFIG_KEYS].sort(),
      );
      expect(view.worker_idle_sec).toMatchObject({ value: 300, saved: true });
      expect(Object.values(view).some(({ blocked }) => blocked)).toBe(false);
    } finally {
      await client.close();
    }
  }, 60_000);
});

describe("requireSnapshotCarry", () => {
  test("an installation that skipped v0.6.15 stops migrate, naming v0.6.15", async () => {
    await expect(requireSnapshotCarry(async () => "skipped")).rejects.toThrow(
      /^Upgrade to v0\.6\.15 first: .*Apply v0\.6\.15, then this release$/,
    );
  });

  test("a carried one or one with nothing to carry goes on", async () => {
    for (const state of ["carried", "nothing_to_carry"] as const) {
      expect(await requireSnapshotCarry(async () => state)).toBeUndefined();
    }
  });
});

describe("migrateStep", () => {
  const litellm: typeof schema.providerConnections.$inferInsert = {
    id: "lite",
    definition: {
      kind: "litellm",
      endpoint: "https://models.example.invalid",
      auth: { kind: "api_key", stored: "connection:lite" },
    },
    credentialSource: "stored",
    origin: "import",
    models: ["acme/flat-1"],
  };

  test("before the migration it only checks: a database without the tables goes on, which the carries after it cannot", async () => {
    const client = new PGlite();
    try {
      const db = drizzle(client, {
        schema: tables,
      }) as unknown as schema.Database;
      expect(await migrateStep(db, {}, true)).toEqual([]);
      await expect(migrateStep(db, {}, false)).rejects.toThrow();
    } finally {
      await client.close();
    }
  });

  test("after the migration it marks an installation with nothing to carry, so a connection added later passes the next check", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, {
        schema: tables,
      }) as unknown as schema.Database;
      // An old variable still set gets its key no row.
      expect(
        await migrateStep(db, { WORKSPACE_ENFORCE: "fail" }, false),
      ).toEqual(["Ignored removed settings: WORKSPACE_ENFORCE"]);
      const rows = await db.select().from(schema.installationConfig);
      expect(rows.map(({ key }) => key)).toEqual(["model_rates_carried"]);
      await db.insert(schema.providerConnections).values(litellm);
      expect(await migrateStep(db, {}, true)).toEqual([]);
    } finally {
      await client.close();
    }
  });

  test("before the migration it names the saved settings that change, and after it the archive settings are one and a longer workspace age is kept", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, {
        schema: tables,
      }) as unknown as schema.Database;
      const store = createPostgresInstallationConfigStore(db);
      for (const [key, value] of [
        ["workspace_gc_min_age_sec", 86_400],
        ["slack_task_reply_wait_sec", 30],
        ["trace_ingest_request_bytes", { refused_env: "TRACE_INGEST" }],
        ["session_archive_after_days", 90],
      ] as const) {
        await store.importValue(key, value);
      }
      const kept = await client.query("SELECT * FROM installation_config");
      expect(await migrateStep(db, {}, true)).toEqual([
        "trace_ingest_request_bytes is no longer a setting: an unreadable value becomes 4194304",
        "workspace_gc_min_age_sec is no longer a setting: 86400 becomes 3600",
        'session_archive_after_days is no longer a setting: 90 becomes {"session_archiving":{"mode":"count","after_days":90}}',
      ]);
      const unchanged = await client.query("SELECT * FROM installation_config");
      expect(unchanged.rows).toEqual(kept.rows);

      expect(await migrateStep(db, {}, false)).toEqual([]);
      const source = installationConfigOf(db, { warn: () => {} });
      expect(await source.get("session_archiving")).toEqual({
        mode: "count",
        after_days: 90,
      });
      expect(await source.workspaceGcSetAgeSec()).toBe(86_400);
    } finally {
      await client.close();
    }
  });

  test("an installation with a priced connection that v0.6.15 never carried stops both before and after the migration", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, {
        schema: tables,
      }) as unknown as schema.Database;
      await db.insert(schema.providerConnections).values(litellm);
      for (const beforeMigrate of [true, false]) {
        await expect(migrateStep(db, {}, beforeMigrate)).rejects.toThrow(
          /^Upgrade to v0\.6\.15 first: /,
        );
      }
    } finally {
      await client.close();
    }
  });
});
