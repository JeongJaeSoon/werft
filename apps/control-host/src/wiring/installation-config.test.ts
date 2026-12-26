import { describe, expect, jest, spyOn, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import {
  INSTALLATION_CONFIG,
  INSTALLATION_CONFIG_KEYS,
  installationConfigRemovedEnvOf,
} from "@werft-ai/contracts";
import type { Database, InstallationConfigStore } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import { createPostgresInstallationConfigStore } from "@werft-ai/db";
import { createEnforcedPool } from "@werft-ai/db/pool";
import {
  createLogger,
  createTelemetryPolicy,
  parseTracingSettings,
} from "@werft-ai/observability";
import { InstallationConfigUnavailableError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle as drizzlePool } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import {
  carryInstallationConfig,
  createInstallationConfigSource,
  INSTALLATION_CONFIG_TIMING,
  installationConfigOf,
} from "./installation-config.ts";
import {
  migrateStep,
  requireSnapshotCarry,
} from "./installation-config-carry.ts";

function memoryStore(initial: Record<string, unknown> = {}) {
  const saved: Record<string, unknown> = { ...initial };
  const calls = { readAll: 0, importValue: 0 };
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
      calls.importValue++;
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

describe("carryInstallationConfig", () => {
  const REMOVED = INSTALLATION_CONFIG_KEYS.flatMap(
    (key) => installationConfigRemovedEnvOf(key) ?? [],
  );
  const CARRIED = ["TRACE_CONTENT_MODE", "PACKAGES_MIN_RELEASE_AGE_DAYS"];

  test("every variable carried no more is named as ignored in one line, whatever it holds, and its value is not", async () => {
    for (const raw of ["0", "metadata", "-1", "objects.example.com:443"]) {
      const memory = memoryStore();
      const env = Object.fromEntries(REMOVED.map((name) => [name, raw]));
      expect(
        await carryInstallationConfig(
          { ...env, QUEUED_INPUT_LIMIT: "5" },
          memory.store,
        ),
      ).toEqual([`Ignored removed settings: ${REMOVED.join(", ")}`]);
      expect(memory.saved).toEqual({});
    }
  });

  test("one unset or blank, as Compose hands an unset one on, is neither named nor carried", async () => {
    const memory = memoryStore();
    expect(await carryInstallationConfig({}, memory.store)).toEqual([]);
    for (const raw of ["", " ", "\t"]) {
      expect(
        await carryInstallationConfig(
          Object.fromEntries(
            [...REMOVED, ...CARRIED].map((name) => [name, raw]),
          ),
          memory.store,
        ),
      ).toEqual([]);
    }
    expect(memory.calls.importValue).toBe(0);
  });

  test("the trace content mode and the package age are carried in once; after that they are only named", async () => {
    const memory = memoryStore();
    const env = {
      TRACE_CONTENT_MODE: " metadata ",
      PACKAGES_MIN_RELEASE_AGE_DAYS: " 0030 ",
    };
    expect(await carryInstallationConfig(env, memory.store)).toEqual(
      CARRIED.map(
        (name) =>
          `${name} was carried into Settings > System > Session rules and is no longer read; remove it`,
      ),
    );
    expect(memory.saved).toEqual({
      trace_content_mode: "metadata",
      packages_min_release_age_days: 30,
    });
    expect(await carryInstallationConfig(env, memory.store)).toEqual([
      `Ignored removed settings: ${CARRIED.join(", ")}`,
    ]);
  });

  test("a saved value wins over its old variable, whatever that holds", async () => {
    const saved = { trace_content_mode: "full" };
    const memory = memoryStore(saved);
    for (const raw of ["metadata", "nonsense"]) {
      expect(
        await carryInstallationConfig(
          { TRACE_CONTENT_MODE: raw },
          memory.store,
        ),
      ).toEqual(["Ignored removed settings: TRACE_CONTENT_MODE"]);
      expect(memory.saved).toEqual(saved);
    }
  });

  test.each([
    ["TRACE_CONTENT_MODE", "trace_content_mode", "FULL"],
    ["TRACE_CONTENT_MODE", "trace_content_mode", "partial"],
    ["PACKAGES_MIN_RELEASE_AGE_DAYS", "packages_min_release_age_days", "-1"],
    ["PACKAGES_MIN_RELEASE_AGE_DAYS", "packages_min_release_age_days", "7d"],
    ["PACKAGES_MIN_RELEASE_AGE_DAYS", "packages_min_release_age_days", "00007"],
    ["PACKAGES_MIN_RELEASE_AGE_DAYS", "packages_min_release_age_days", "3651"],
  ] as const)(
    "%s, as %s, blocks its key on %p until a value is saved, and the warning never carries it",
    async (name, key, raw) => {
      const memory = memoryStore();
      const warnings = await carryInstallationConfig(
        { [name]: raw },
        memory.store,
      );
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toStartWith(`${name} was not carried in`);
      expect(warnings[0]).not.toContain(raw);
      expect(memory.saved).toEqual({ [key]: { refused_env: name } });
      await expect(sourceOver(memory).source.get(key)).rejects.toBeInstanceOf(
        InstallationConfigUnavailableError,
      );
    },
  );
});

function sourceOver(memory: ReturnType<typeof memoryStore>) {
  let clock = 0;
  const warnings: string[] = [];
  const source = createInstallationConfigSource({
    store: memory.store,
    warn: (message: string) => warnings.push(message),
    refreshMs: 10_000,
    retryMs: 60_000,
    maxStaleMs: 60_000,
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

  test("a saved switch for light checkpoints opens nothing", async () => {
    const { source, warnings } = sourceOver(
      memoryStore({ checkpoint_light_write_enabled: true }),
    );
    expect(source.checkpointSettings()).not.toHaveProperty(
      "checkpointLightWrite",
    );
    expect(await source.view()).not.toHaveProperty(
      "checkpoint_light_write_enabled",
    );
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

  describe("conversation_cells, once called conversation_slots", () => {
    const cellsOf = async (saved: Record<string, unknown>) => {
      const { source } = sourceOver(memoryStore(saved));
      return {
        value: await source.get("conversation_cells"),
        entry: (await source.view()).conversation_cells,
      };
    };

    test("nothing saved is the default", async () => {
      expect(await cellsOf({})).toEqual({
        value: 8,
        entry: { value: 8, default: 8, saved: false, blocked: false },
      });
    });

    test("a row saved under the old key applies and shows as saved", async () => {
      expect(await cellsOf({ conversation_slots: 12 })).toEqual({
        value: 12,
        entry: { value: 12, default: 8, saved: true, blocked: false },
      });
    });

    test("a row saved under the new key applies", async () => {
      expect((await cellsOf({ conversation_cells: 5 })).value).toBe(5);
    });

    test("with both saved, the new key wins, even a value the old one would not have blocked", async () => {
      expect(
        await cellsOf({ conversation_slots: 12, conversation_cells: 5 }),
      ).toEqual({
        value: 5,
        entry: { value: 5, default: 8, saved: true, blocked: false },
      });
    });

    test("an old row the rule refuses blocks the key, never runs on the default", async () => {
      const { source } = sourceOver(memoryStore({ conversation_slots: 1 }));
      await expect(source.get("conversation_cells")).rejects.toBeInstanceOf(
        InstallationConfigUnavailableError,
      );
      expect((await source.view()).conversation_cells.blocked).toBe(true);
    });
  });

  test("a row a removed key left behind is read past, never blocking the others", async () => {
    const memory = memoryStore({ unknown_price_session_token_limit: 0 });
    const { source } = sourceOver(memory);
    expect(await source.sessionBudget()).toEqual({
      costUsd: 25,
      tokens: null,
    });
    expect(await source.get("workspace_enforce")).toBe("warn");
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

  test("the trace content and ingest sizes each come from one read, and a blocked one refuses only its own group", async () => {
    const memory = memoryStore({
      trace_content_mode: "metadata",
      trace_ingest_request_bytes: 1024,
    });
    const { source, advance } = sourceOver(memory);
    expect(await source.traceContent()).toEqual({
      mode: "metadata",
      maxBytes: 32_768,
    });
    expect(await source.ingestSizes()).toEqual({
      maxRequestBytes: 1024,
      maxBytesPerMinute: 33_554_432,
      maxBytesPerTrace: 20_971_520,
    });
    expect(await source.get("event_replay_batch_bytes")).toBe(1_048_576);
    memory.saved.trace_content_bytes = {
      refused_env: "TRACE_CONTENT_MAX_BYTES",
    };
    memory.saved.trace_bytes_per_trace = {
      refused_env: "TRACE_MAX_BYTES_PER_TRACE",
    };
    advance(10_000);
    const content = await source.traceContent().catch((error) => error);
    expect(content).toBeInstanceOf(InstallationConfigUnavailableError);
    expect((content as InstallationConfigUnavailableError).key).toBe(
      "trace_content_bytes",
    );
    const sizes = await source.ingestSizes().catch((error) => error);
    expect((sizes as InstallationConfigUnavailableError).key).toBe(
      "trace_bytes_per_trace",
    );
    expect(await source.get("event_replay_batch_bytes")).toBe(1_048_576);
  });

  // The read itself ends on the pool's connect and query timeouts; a store
  // that rejects is what the source then sees.
  test("with the database gone the replay page and trace settings keep the last read for 60 s, then refuse, and come back with it", async () => {
    const memory = memoryStore({ trace_content_mode: "metadata" });
    const { source, advance } = sourceOver(memory);
    await source.started;
    memory.fail(true);
    advance(59_999);
    expect(await source.traceContent()).toEqual({
      mode: "metadata",
      maxBytes: 32_768,
    });
    advance(1);
    for (const read of [
      () => source.traceContent(),
      () => source.ingestSizes(),
      () => source.get("event_replay_batch_bytes"),
    ]) {
      const error = await read().catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(InstallationConfigUnavailableError);
    }
    memory.fail(false);
    expect(await source.get("event_replay_batch_bytes")).toBe(1_048_576);
    expect((await source.traceContent()).mode).toBe("metadata");
  });

  // The claim path, as the API wires it: not a loop pass, so a blocked
  // content key closes the claim to metadata rather than failing it.
  test("a blocked trace content key gives each claim and next input metadata with no content, and tracing stays on", async () => {
    const memory = memoryStore({
      trace_content_mode: { refused_env: "TRACE_CONTENT_MODE" },
    });
    const { source } = sourceOver(memory);
    await source.started;
    const tracing = parseTracingSettings({
      OTEL_TRACES_EXPORTER: "otlp",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318",
      TRACE_INGEST_URL: "http://api.internal:4319",
    });
    if (tracing === undefined) throw new Error("tracing should be on");
    const policy = createTelemetryPolicy(tracing, source);
    await expect(source.traceContent()).rejects.toBeInstanceOf(
      InstallationConfigUnavailableError,
    );
    expect(await policy.claim("full")).toMatchObject({
      enabled: true,
      content_mode: "metadata",
      content_max_bytes: 1,
    });
    expect(await policy.contentMode("full")).toBe("metadata");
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
    const db = drizzlePool(pool, { schema }) as unknown as Database;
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
      const db = drizzle(client, { schema }) as unknown as Database;
      const save = (seconds: number) =>
        createPostgresInstallationConfigStore(db).importValue(
          "slack_task_reply_wait_sec",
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
        installationConfigOf(down, { warn }).get("slack_task_reply_wait_sec"),
      ).rejects.toBeInstanceOf(InstallationConfigUnavailableError);
      await save(45);
      expect(
        await installationConfigOf(db, { warn }).get(
          "slack_task_reply_wait_sec",
        ),
      ).toBe(45);
    } finally {
      await client.close();
    }
  }, 60_000);

  test("an installation that saved the removed workspace_reuse as false still reads every setting", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema }) as unknown as Database;
      const store = createPostgresInstallationConfigStore(db);
      await store.importValue("workspace_reuse", false);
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
      const db = drizzle(client, { schema }) as unknown as schema.Database;
      expect(await migrateStep(db, {}, true)).toEqual([]);
      await expect(migrateStep(db, {}, false)).rejects.toThrow();
    } finally {
      await client.close();
    }
  });

  test("after the migration it marks an installation with nothing to carry, so a connection added later passes the next check", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema }) as unknown as schema.Database;
      // An old variable carried no more gets its key no row; one still
      // carried does.
      await migrateStep(
        db,
        { TRACE_CONTENT_MODE: "metadata", TRACE_CONTENT_MAX_BYTES: "1000" },
        false,
      );
      const rows = await db.select().from(schema.installationConfig);
      expect(rows.map(({ key }) => key).sort()).toEqual([
        "model_rates_carried",
        "trace_content_mode",
      ]);
      await db.insert(schema.providerConnections).values(litellm);
      expect(await migrateStep(db, {}, true)).toEqual([]);
    } finally {
      await client.close();
    }
  });

  test("an installation with a priced connection that v0.6.15 never carried stops both before and after the migration", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema }) as unknown as schema.Database;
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
