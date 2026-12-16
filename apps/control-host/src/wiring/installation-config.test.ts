import { describe, expect, test } from "bun:test";
import { INSTALLATION_CONFIG } from "@werft-ai/contracts";
import type { InstallationConfigStore } from "@werft-ai/db";
import {
  createTelemetryPolicy,
  parseTracingSettings,
} from "@werft-ai/observability";
import { InstallationConfigUnavailableError } from "@werft-ai/platform";
import {
  carryInstallationConfig,
  createInstallationConfigSource,
} from "./installation-config.ts";
import {
  carryEgressAllowlist as carryJudged,
  carrySnapshotRates,
} from "./installation-config-carry.ts";

// The store here is a fake that ignores the judge; the judge's verdicts are
// tested over the real store in egress-destination-routes.test.ts.
const carryEgressAllowlist = (
  env: Parameters<typeof carryJudged>[0],
  store: Parameters<typeof carryJudged>[1],
) => carryJudged(env, store, { objectStoreUrl: null, resolve: async () => [] });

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

const carried = (name: string) =>
  `${name} was carried into Settings > Workspace > Execution settings and is no longer read; remove it`;
const IGNORED = "Ignored removed settings: PENDING_REQUEST_TTL_SEC";

describe("carryInstallationConfig", () => {
  test("nothing set reads nothing", async () => {
    const memory = memoryStore();
    expect(await carryInstallationConfig({}, memory.store)).toEqual({
      warnings: [],
    });
    expect(memory.calls.readAll).toBe(0);
  });

  test("a blank variable is one nobody set", async () => {
    const memory = memoryStore();
    expect(
      await carryInstallationConfig(
        { SESSION_COST_LIMIT_USD: "", WORKSPACE_ENFORCE: "  " },
        memory.store,
      ),
    ).toEqual({ warnings: [] });
    expect(memory.saved).toEqual({});
  });

  test("a valid value with nothing saved is carried in once; after that it is ignored", async () => {
    const memory = memoryStore();
    const env = { PENDING_REQUEST_TTL_SEC: " 90 " };
    expect(await carryInstallationConfig(env, memory.store)).toEqual({
      warnings: [carried("PENDING_REQUEST_TTL_SEC")],
    });
    expect(memory.saved).toEqual({ pending_request_ttl_sec: 90 });
    expect(await carryInstallationConfig(env, memory.store)).toEqual({
      warnings: [IGNORED],
    });
  });

  test("every limit the roles read from env is carried in, as each read it; a removed key's variable is not", async () => {
    const memory = memoryStore();
    await carryInstallationConfig(
      {
        QUEUED_INPUT_LIMIT_PER_SESSION: "5",
        STORAGE_LIMIT_BYTES: "2048",
        SESSION_COST_LIMIT_USD: "0.5",
        SESSION_TOKEN_LIMIT: "0",
        WORKSPACE_ENFORCE: "fail",
        MAX_TURN_SECONDS: "600",
        PROVIDER_MAX_RETRIES: "0",
        EXECUTION_WORKSPACE_STOPPED_TTL_SEC: "0",
        EXECUTION_WORKSPACE_PAUSED_TTL_SEC: "3600",
        CHECKPOINT_GC_DRY_RUN: "true",
        RECONCILER_DRY_RUN: "1",
        SLACK_ROLE_CLOSE_LINKS: "false",
        EXECUTION_WORKSPACE_GC_MIN_AGE_SEC: "0",
        WORKER_IDLE_TIMEOUT_SEC: "600",
      },
      memory.store,
    );
    expect(memory.saved).toEqual({
      storage_limit_bytes: 2048,
      session_cost_limit_usd: 0.5,
      session_token_limit: 0,
      workspace_enforce: "fail",
      max_turn_seconds: 600,
      provider_max_retries: 0,
      workspace_stopped_ttl_sec: 0,
      workspace_paused_ttl_sec: 3600,
    });
  });

  test("the replay page and trace sizes are carried in as the API read them: a number for the page, digits alone for the trace sizes", async () => {
    const memory = memoryStore();
    const { warnings } = await carryInstallationConfig(
      {
        SSE_REPLAY_MAX_BYTES: "6.4e4",
        TRACE_CONTENT_MODE: " metadata ",
        TRACE_CONTENT_MAX_BYTES: " 1000 ",
        TRACE_INGEST_MAX_REQUEST_BYTES: "2097152",
        TRACE_INGEST_MAX_BYTES_PER_MIN: "1048576",
        TRACE_MAX_BYTES_PER_TRACE: "4194304",
      },
      memory.store,
    );
    expect(memory.saved).toEqual({
      event_replay_batch_bytes: 64_000,
      trace_content_mode: "metadata",
      trace_content_bytes: 1000,
      trace_ingest_request_bytes: 2_097_152,
      trace_ingest_bytes_per_minute: 1_048_576,
      trace_bytes_per_trace: 4_194_304,
    });
    expect(warnings).toEqual(
      [
        "SSE_REPLAY_MAX_BYTES",
        "TRACE_CONTENT_MODE",
        "TRACE_CONTENT_MAX_BYTES",
        "TRACE_INGEST_MAX_REQUEST_BYTES",
        "TRACE_INGEST_MAX_BYTES_PER_MIN",
        "TRACE_MAX_BYTES_PER_TRACE",
      ].map(carried),
    );
  });

  test("an empty replay page size, or a blank trace key, is unset, as the API read it", async () => {
    const memory = memoryStore();
    expect(
      await carryInstallationConfig(
        {
          SSE_REPLAY_MAX_BYTES: "",
          TRACE_CONTENT_MODE: "  ",
          TRACE_CONTENT_MAX_BYTES: "",
          TRACE_INGEST_MAX_REQUEST_BYTES: " ",
          TRACE_INGEST_MAX_BYTES_PER_MIN: "\t",
          TRACE_MAX_BYTES_PER_TRACE: "",
        },
        memory.store,
      ),
    ).toEqual({ warnings: [] });
    expect(memory.saved).toEqual({});
  });

  test("the Slack waits and the package age are carried in as their roles read them, up to each range's ends", async () => {
    for (const [env, saved] of [
      [
        {
          SLACK_ROLE_INPUT_HOLD_SEC: "1",
          SLACK_ROLE_TASK_REPLY_WAIT_SEC: "0",
          PACKAGES_MIN_RELEASE_AGE_DAYS: "0",
        },
        {
          slack_input_hold_sec: 1,
          slack_task_reply_wait_sec: 0,
          packages_min_release_age_days: 0,
        },
      ],
      [
        {
          SLACK_ROLE_INPUT_HOLD_SEC: "86400",
          SLACK_ROLE_TASK_REPLY_WAIT_SEC: "3600",
          PACKAGES_MIN_RELEASE_AGE_DAYS: "3650",
        },
        {
          slack_input_hold_sec: 86_400,
          slack_task_reply_wait_sec: 3600,
          packages_min_release_age_days: 3650,
        },
      ],
      // The slack role read a number with `Number`; the API took one to
      // four digits around blanks.
      [
        {
          SLACK_ROLE_INPUT_HOLD_SEC: "1.2e3",
          SLACK_ROLE_TASK_REPLY_WAIT_SEC: " 45 ",
          PACKAGES_MIN_RELEASE_AGE_DAYS: " 0014 ",
        },
        {
          slack_input_hold_sec: 1200,
          slack_task_reply_wait_sec: 45,
          packages_min_release_age_days: 14,
        },
      ],
    ] as const) {
      const memory = memoryStore();
      const { warnings } = await carryInstallationConfig(env, memory.store);
      expect(memory.saved).toEqual(saved);
      expect(warnings).toEqual(
        [
          "SLACK_ROLE_INPUT_HOLD_SEC",
          "SLACK_ROLE_TASK_REPLY_WAIT_SEC",
          "PACKAGES_MIN_RELEASE_AGE_DAYS",
        ].map(carried),
      );
    }
  });

  test("an empty Slack wait, or a blank package age, is unset, as Compose and the API read it", async () => {
    const memory = memoryStore();
    expect(
      await carryInstallationConfig(
        {
          SLACK_ROLE_INPUT_HOLD_SEC: "",
          SLACK_ROLE_TASK_REPLY_WAIT_SEC: "",
          PACKAGES_MIN_RELEASE_AGE_DAYS: "  ",
        },
        memory.store,
      ),
    ).toEqual({ warnings: [] });
    expect(memory.saved).toEqual({});
  });

  test("a saved Slack wait or package age wins over its old variable", async () => {
    const memory = memoryStore({
      slack_input_hold_sec: 600,
      slack_task_reply_wait_sec: 5,
      packages_min_release_age_days: 3,
    });
    expect(
      await carryInstallationConfig(
        {
          SLACK_ROLE_INPUT_HOLD_SEC: "7200",
          SLACK_ROLE_TASK_REPLY_WAIT_SEC: "60",
          PACKAGES_MIN_RELEASE_AGE_DAYS: "14",
        },
        memory.store,
      ),
    ).toEqual({
      warnings: [
        "Ignored removed settings: SLACK_ROLE_INPUT_HOLD_SEC, SLACK_ROLE_TASK_REPLY_WAIT_SEC, PACKAGES_MIN_RELEASE_AGE_DAYS",
      ],
    });
    expect(memory.saved).toEqual({
      slack_input_hold_sec: 600,
      slack_task_reply_wait_sec: 5,
      packages_min_release_age_days: 3,
    });
  });

  test("a saved trace content mode wins over TRACE_CONTENT_MODE", async () => {
    const memory = memoryStore({ trace_content_mode: "metadata" });
    expect(
      await carryInstallationConfig(
        { TRACE_CONTENT_MODE: "full" },
        memory.store,
      ),
    ).toEqual({ warnings: ["Ignored removed settings: TRACE_CONTENT_MODE"] });
    expect(memory.saved).toEqual({ trace_content_mode: "metadata" });
  });

  test("the GC age, the three switches and the worker idle time are carried no more: any value, even one once refused, is only named as ignored", async () => {
    const names = [
      "WORKER_IDLE_TIMEOUT_SEC",
      "CHECKPOINT_GC_DRY_RUN",
      "RECONCILER_DRY_RUN",
      "EXECUTION_WORKSPACE_GC_MIN_AGE_SEC",
      "SLACK_ROLE_CLOSE_LINKS",
    ];
    for (const raw of ["0", "600", "true", "-1", "yes"]) {
      const memory = memoryStore();
      expect(
        await carryInstallationConfig(
          Object.fromEntries(names.map((name) => [name, raw])),
          memory.store,
        ),
      ).toEqual({
        warnings: [
          "Ignored removed settings: WORKER_IDLE_TIMEOUT_SEC, CHECKPOINT_GC_DRY_RUN, RECONCILER_DRY_RUN, EXECUTION_WORKSPACE_GC_MIN_AGE_SEC, SLACK_ROLE_CLOSE_LINKS",
        ],
      });
      expect(memory.saved).toEqual({});
      expect(memory.calls.readAll).toBe(0);
    }
    // Compose passed `${X:-}` through; a blank one was set by nobody.
    const memory = memoryStore();
    expect(
      await carryInstallationConfig(
        Object.fromEntries(names.map((name) => [name, " "])),
        memory.store,
      ),
    ).toEqual({ warnings: [] });
  });

  test("a saved GC age or switch stays as saved, and its old variable is only named", async () => {
    const memory = memoryStore({
      reconciler_dry_run: false,
      workspace_gc_min_age_sec: 600,
      worker_idle_sec: 900,
    });
    expect(
      await carryInstallationConfig(
        { RECONCILER_DRY_RUN: "true", WORKER_IDLE_TIMEOUT_SEC: "600" },
        memory.store,
      ),
    ).toEqual({
      warnings: [
        "Ignored removed settings: WORKER_IDLE_TIMEOUT_SEC, RECONCILER_DRY_RUN",
      ],
    });
    expect(memory.saved).toEqual({
      reconciler_dry_run: false,
      workspace_gc_min_age_sec: 600,
      worker_idle_sec: 900,
    });
  });

  test("a saved value wins over the env, whatever it holds", async () => {
    const memory = memoryStore({ pending_request_ttl_sec: 600 });
    expect(
      await carryInstallationConfig(
        { PENDING_REQUEST_TTL_SEC: "nonsense" },
        memory.store,
      ),
    ).toEqual({ warnings: [IGNORED] });
    expect(memory.saved).toEqual({ pending_request_ttl_sec: 600 });
  });

  // What the earlier env parser took (`Number`), so an upgrade keeps it.
  for (const [raw, value] of [
    ["1800.0", 1800],
    ["+1800", 1800],
    ["1e3", 1000],
  ] as const) {
    test(`${JSON.stringify(raw)} is carried in as ${value}, as the earlier release read it`, async () => {
      const memory = memoryStore();
      expect(
        await carryInstallationConfig(
          { PENDING_REQUEST_TTL_SEC: raw },
          memory.store,
        ),
      ).toEqual({ warnings: [carried("PENDING_REQUEST_TTL_SEC")] });
      expect(memory.saved).toEqual({ pending_request_ttl_sec: value });
    });
  }

  // The archive read whole digits for its days and booleanFlag's four words
  // for its dry run, nothing looser.
  for (const [name, key, raw, value] of [
    ["SESSION_ARCHIVE_AFTER_DAYS", "session_archive_after_days", "0", 0],
    ["SESSION_ARCHIVE_AFTER_DAYS", "session_archive_after_days", "180", 180],
    ["SESSION_ARCHIVE_DRY_RUN", "session_archive_dry_run", "true", true],
    ["SESSION_ARCHIVE_DRY_RUN", "session_archive_dry_run", "1", true],
    ["SESSION_ARCHIVE_DRY_RUN", "session_archive_dry_run", "0", false],
    ["SESSION_ARCHIVE_DRY_RUN", "session_archive_dry_run", "false", false],
  ] as const) {
    test(`${name}=${JSON.stringify(raw)} is carried in as ${value}, as the archive read it`, async () => {
      const memory = memoryStore();
      expect(
        await carryInstallationConfig({ [name]: raw }, memory.store),
      ).toEqual({ warnings: [carried(name)] });
      expect(memory.saved).toEqual({ [key]: value });
    });
  }

  // `integerSetting` took what `Number` reads as a safe integer, blanks
  // around it included.
  for (const [raw, value] of [
    [" 30 ", 30],
    ["1e3", 1000],
    ["0x10", 16],
    ["315360000", 315_360_000],
  ] as const) {
    test(`EXECUTION_WORKSPACE_STOPPED_TTL_SEC=${JSON.stringify(raw)} is carried in as ${value}`, async () => {
      const memory = memoryStore();
      expect(
        await carryInstallationConfig(
          { EXECUTION_WORKSPACE_STOPPED_TTL_SEC: raw },
          memory.store,
        ),
      ).toEqual({
        warnings: [carried("EXECUTION_WORKSPACE_STOPPED_TTL_SEC")],
      });
      expect(memory.saved).toEqual({ workspace_stopped_ttl_sec: value });
    });
  }

  test("the packages redirect variable is carried no more: only named as ignored, nothing read or saved", async () => {
    for (const raw of ["objects.example.com:443", "objects.example.com"]) {
      const memory = memoryStore();
      expect(
        await carryInstallationConfig(
          { EGRESS_PACKAGES_REDIRECT_ALLOWLIST: raw },
          memory.store,
        ),
      ).toEqual({
        warnings: [
          "Ignored removed settings: EGRESS_PACKAGES_REDIRECT_ALLOWLIST",
        ],
      });
      expect(memory.saved).toEqual({});
      expect(memory.calls.readAll).toBe(0);
    }
    const memory = memoryStore();
    expect(
      await carryInstallationConfig(
        { EGRESS_PACKAGES_REDIRECT_ALLOWLIST: "  " },
        memory.store,
      ),
    ).toEqual({ warnings: [] });
  });

  test("the packages redirect variable is named after the ones a saved value outlived", async () => {
    const memory = memoryStore({ pending_request_ttl_sec: 60 });
    expect(
      await carryInstallationConfig(
        {
          PENDING_REQUEST_TTL_SEC: "90",
          EGRESS_PACKAGES_REDIRECT_ALLOWLIST: "objects.example.com:443",
        },
        memory.store,
      ),
    ).toEqual({
      warnings: [
        "Ignored removed settings: PENDING_REQUEST_TTL_SEC, EGRESS_PACKAGES_REDIRECT_ALLOWLIST",
      ],
    });
    expect(memory.saved).toEqual({ pending_request_ttl_sec: 60 });
  });

  test("an empty workspace TTL is unset, as Compose's ${X:-default} made it", async () => {
    const memory = memoryStore();
    expect(
      await carryInstallationConfig(
        {
          EXECUTION_WORKSPACE_STOPPED_TTL_SEC: "",
          EXECUTION_WORKSPACE_PAUSED_TTL_SEC: "",
        },
        memory.store,
      ),
    ).toEqual({ warnings: [] });
    expect(memory.saved).toEqual({});
  });

  // The values that used to stop a role at start.
  for (const [name, key, raw] of [
    ["SESSION_ARCHIVE_AFTER_DAYS", "session_archive_after_days", "29"],
    ["SESSION_ARCHIVE_AFTER_DAYS", "session_archive_after_days", "3e1"],
    ["SESSION_ARCHIVE_AFTER_DAYS", "session_archive_after_days", "+30"],
    ["SESSION_ARCHIVE_AFTER_DAYS", "session_archive_after_days", " 30"],
    // Only "" was unset to the archive; blank space was a refusal.
    ["SESSION_ARCHIVE_AFTER_DAYS", "session_archive_after_days", "   "],
    ["SESSION_ARCHIVE_DRY_RUN", "session_archive_dry_run", "\t"],
    ["SESSION_ARCHIVE_DRY_RUN", "session_archive_dry_run", "maybe"],
    ["SESSION_ARCHIVE_DRY_RUN", "session_archive_dry_run", "TRUE"],
    ["PENDING_REQUEST_TTL_SEC", "pending_request_ttl_sec", "30m"],
    ["PENDING_REQUEST_TTL_SEC", "pending_request_ttl_sec", "604801"],
    ["SESSION_COST_LIMIT_USD", "session_cost_limit_usd", "0"],
    ["SESSION_TOKEN_LIMIT", "session_token_limit", "1.5"],
    ["STORAGE_LIMIT_BYTES", "storage_limit_bytes", "lots"],
    ["WORKSPACE_ENFORCE", "workspace_enforce", "force"],
    ["MAX_TURN_SECONDS", "max_turn_seconds", "0"],
    ["PROVIDER_MAX_RETRIES", "provider_max_retries", "11"],
    // A blank one stopped the scheduler; only "" was unset.
    ["EXECUTION_WORKSPACE_STOPPED_TTL_SEC", "workspace_stopped_ttl_sec", "   "],
    ["EXECUTION_WORKSPACE_PAUSED_TTL_SEC", "workspace_paused_ttl_sec", "\t"],
    ["EXECUTION_WORKSPACE_STOPPED_TTL_SEC", "workspace_stopped_ttl_sec", "-1"],
    ["EXECUTION_WORKSPACE_PAUSED_TTL_SEC", "workspace_paused_ttl_sec", "1.5"],
    ["EXECUTION_WORKSPACE_PAUSED_TTL_SEC", "workspace_paused_ttl_sec", "abc"],
    // A blank one stopped the API; only an unset one was the default.
    ["SSE_REPLAY_MAX_BYTES", "event_replay_batch_bytes", "  "],
    ["SSE_REPLAY_MAX_BYTES", "event_replay_batch_bytes", "25O"],
    ["SSE_REPLAY_MAX_BYTES", "event_replay_batch_bytes", "1.5"],
    ["TRACE_CONTENT_MODE", "trace_content_mode", "partial"],
    ["TRACE_CONTENT_MODE", "trace_content_mode", "FULL"],
    // The tracing parser took digits alone.
    ["TRACE_CONTENT_MAX_BYTES", "trace_content_bytes", "1e3"],
    ["TRACE_CONTENT_MAX_BYTES", "trace_content_bytes", "+5"],
    ["TRACE_INGEST_MAX_REQUEST_BYTES", "trace_ingest_request_bytes", "4.0"],
    ["TRACE_INGEST_MAX_BYTES_PER_MIN", "trace_ingest_bytes_per_minute", "0"],
    ["TRACE_MAX_BYTES_PER_TRACE", "trace_bytes_per_trace", "-1"],
    // Past the console's range, though the earlier parsers had no top.
    ["SSE_REPLAY_MAX_BYTES", "event_replay_batch_bytes", "16777217"],
    ["TRACE_CONTENT_MAX_BYTES", "trace_content_bytes", "1048577"],
    [
      "TRACE_INGEST_MAX_REQUEST_BYTES",
      "trace_ingest_request_bytes",
      "67108865",
    ],
    [
      "TRACE_INGEST_MAX_BYTES_PER_MIN",
      "trace_ingest_bytes_per_minute",
      "1073741825",
    ],
    ["TRACE_MAX_BYTES_PER_TRACE", "trace_bytes_per_trace", "1073741825"],
    // The slack role stopped on these; a blank one too, only "" was unset.
    ["SLACK_ROLE_INPUT_HOLD_SEC", "slack_input_hold_sec", "0"],
    ["SLACK_ROLE_INPUT_HOLD_SEC", "slack_input_hold_sec", "1.5"],
    ["SLACK_ROLE_INPUT_HOLD_SEC", "slack_input_hold_sec", "  "],
    ["SLACK_ROLE_TASK_REPLY_WAIT_SEC", "slack_task_reply_wait_sec", "-1"],
    ["SLACK_ROLE_TASK_REPLY_WAIT_SEC", "slack_task_reply_wait_sec", "30s"],
    ["SLACK_ROLE_TASK_REPLY_WAIT_SEC", "slack_task_reply_wait_sec", "\t"],
    // Past the console's range, though the slack role's parser had no top.
    ["SLACK_ROLE_INPUT_HOLD_SEC", "slack_input_hold_sec", "86401"],
    ["SLACK_ROLE_TASK_REPLY_WAIT_SEC", "slack_task_reply_wait_sec", "3601"],
    // The API stopped on these: one to four digits, 3650 at most.
    ["PACKAGES_MIN_RELEASE_AGE_DAYS", "packages_min_release_age_days", "-1"],
    ["PACKAGES_MIN_RELEASE_AGE_DAYS", "packages_min_release_age_days", "1.5"],
    ["PACKAGES_MIN_RELEASE_AGE_DAYS", "packages_min_release_age_days", "7d"],
    ["PACKAGES_MIN_RELEASE_AGE_DAYS", "packages_min_release_age_days", "+7"],
    ["PACKAGES_MIN_RELEASE_AGE_DAYS", "packages_min_release_age_days", "00007"],
    ["PACKAGES_MIN_RELEASE_AGE_DAYS", "packages_min_release_age_days", "3651"],
    // Past the console's range, though the earlier parser had no top.
    [
      "EXECUTION_WORKSPACE_STOPPED_TTL_SEC",
      "workspace_stopped_ttl_sec",
      "315360001",
    ],
  ] as const) {
    test(`${name}=${JSON.stringify(raw)} is kept as a refusal, and the warning never carries it`, async () => {
      const memory = memoryStore();
      const { warnings } = await carryInstallationConfig(
        { [name]: raw },
        memory.store,
      );
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toStartWith(`${name} was not carried in`);
      expect(warnings[0]).not.toContain(raw);
      expect(memory.saved).toEqual({ [key]: { refused_env: name } });
    });
  }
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

describe("carryEgressAllowlist", () => {
  function carrier(
    outcome: Awaited<
      ReturnType<
        Parameters<typeof carryEgressAllowlist>[1]["carryEnvAllowlist"]
      >
    > = { outcome: "carried", workspaces: 2, added: 4 },
  ) {
    const given: { host: string; port: number }[][] = [];
    return {
      given,
      store: {
        async carryEnvAllowlist(
          entries: readonly { host: string; port: number }[],
        ) {
          given.push([...entries]);
          return outcome;
        },
      },
    };
  }

  test("unset or blank carries nothing and says nothing", async () => {
    for (const value of [undefined, "", " , "]) {
      const { given, store } = carrier();
      expect(
        await carryEgressAllowlist({ EGRESS_ALLOWLIST: value }, store),
      ).toEqual([]);
      expect(given).toEqual([]);
    }
  });

  test("each entry as the proxy keeps it, once, and the notes name no host", async () => {
    const { given, store } = carrier();
    const notes = await carryEgressAllowlist(
      {
        EGRESS_ALLOWLIST:
          " API.Example.com.:443,b.example.com:8443,api.example.com:443,[2001:DB8::1]:443",
      },
      store,
    );
    expect(given).toEqual([
      [
        { host: "api.example.com", port: 443 },
        { host: "b.example.com", port: 8443 },
        { host: "2001:db8::1", port: 443 },
      ],
    ]);
    expect(notes).toEqual([
      "EGRESS_ALLOWLIST was carried into the allowed addresses of 2 workspaces (4 added) and is no longer read; remove it",
    ]);
    expect(notes.join(" ")).not.toContain("example");
  });

  test("an entry that is no exact host:port is left out and named by its place", async () => {
    const { given, store } = carrier();
    const notes = await carryEgressAllowlist(
      {
        EGRESS_ALLOWLIST:
          "*.example.com:443,ok.example.com:443,nohost,bad.example.com:0",
      },
      store,
    );
    expect(given).toEqual([[{ host: "ok.example.com", port: 443 }]]);
    expect(notes[0]).toStartWith(
      "EGRESS_ALLOWLIST entries 1, 3, 4 are no exact host:port",
    );
    expect(notes.join(" ")).not.toContain("example");
  });

  test("the trace collector's host is left out on any port and named by its place, from the collector's address alone", async () => {
    // Migrate gets the collector's address and none of the API's other trace
    // settings: neither their absence nor a tenant headers file stops it.
    for (const endpoint of [
      { OTEL_EXPORTER_OTLP_ENDPOINT: "http://Collector.Example.com.:4318/" },
      {
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT:
          "https://collector.example.com/v1/traces",
      },
    ]) {
      const { given, store } = carrier();
      const notes = await carryEgressAllowlist(
        {
          EGRESS_ALLOWLIST:
            "a.example.com:443,collector.example.com:4318,COLLECTOR.example.com:443",
          OTEL_TRACES_EXPORTER: "otlp",
          TRACE_TENANT_HEADERS_FILE: "/nonexistent/tenant-headers.json",
          ...endpoint,
        },
        store,
      );
      expect(given).toEqual([[{ host: "a.example.com", port: 443 }]]);
      expect(notes[0]).toStartWith(
        "EGRESS_ALLOWLIST entries 2, 3 name the trace collector's host and were not carried",
      );
      expect(notes).toHaveLength(2);
      expect(notes.join(" ")).not.toContain("example");
    }
  });

  test("with tracing off the collector's address is not read, and every entry is carried", async () => {
    const { given, store } = carrier();
    await carryEgressAllowlist(
      {
        EGRESS_ALLOWLIST: "collector.example.com:4318",
        OTEL_TRACES_EXPORTER: "none",
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.example.com:4318",
      },
      store,
    );
    expect(given).toEqual([[{ host: "collector.example.com", port: 4318 }]]);
  });

  test("with no entry left, the store is not asked, so a later fix still carries", async () => {
    const { given, store } = carrier();
    const notes = await carryEgressAllowlist(
      { EGRESS_ALLOWLIST: "*.example.com:443" },
      store,
    );
    expect(given).toEqual([]);
    expect(notes).toHaveLength(1);
  });

  test("carried before, or no workspace yet, each says so", async () => {
    const before = carrier({ outcome: "already_carried" });
    expect(
      await carryEgressAllowlist(
        { EGRESS_ALLOWLIST: "a.example.com:443" },
        before.store,
      ),
    ).toEqual([
      "EGRESS_ALLOWLIST was carried into the allowed addresses before, is not carried again and is no longer read; remove it",
    ]);
    const empty = carrier({ outcome: "no_workspace" });
    expect(
      await carryEgressAllowlist(
        { EGRESS_ALLOWLIST: "a.example.com:443" },
        empty.store,
      ),
    ).toEqual([
      "EGRESS_ALLOWLIST is no longer read; the first migrate after a workspace exists carries it into the allowed addresses",
    ]);
  });
});

describe("createInstallationConfigSource", () => {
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

  test("the worker limits come from one read, and either blocked refuses both", async () => {
    const memory = memoryStore({ max_turn_seconds: 1200 });
    const { source, advance } = sourceOver(memory);
    expect(await source.workerLimits()).toEqual({
      maxTurnSeconds: 1200,
      providerMaxRetries: 2,
    });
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
  });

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

  test("the workspace TTLs come from one read in milliseconds, and either blocked refuses both", async () => {
    const memory = memoryStore({ workspace_stopped_ttl_sec: 0 });
    const { source, advance } = sourceOver(memory);
    expect(await source.workspaceTtls()).toEqual({
      stoppedTtlMs: 0,
      pausedTtlMs: 86_400_000,
    });
    memory.saved.workspace_paused_ttl_sec = {
      refused_env: "EXECUTION_WORKSPACE_PAUSED_TTL_SEC",
    };
    advance(10_000);
    const refused = await source.workspaceTtls().catch((error) => error);
    expect(refused).toBeInstanceOf(InstallationConfigUnavailableError);
    expect((refused as InstallationConfigUnavailableError).key).toBe(
      "workspace_paused_ttl_sec",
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

describe("carrySnapshotRates", () => {
  test("a carry says what it carried and, by count alone, what it left out", async () => {
    expect(
      await carrySnapshotRates(async () => ({
        outcome: "carried",
        connections: 2,
        models: 5,
        notCarried: 3,
        unlinked: 7,
      })),
    ).toEqual([
      "The LiteLLM snapshot's rates were carried into the operator's rates of 5 models on 2 connections; the next release no longer has the snapshot",
      "3 models the LiteLLM snapshot prices by prompt length were not carried; set their rates in the console before the next release, or their calls are refused on a public endpoint and cost nothing inside the operator's network",
      "7 calls the LiteLLM snapshot priced name no connection or no model asked for, and were not read for names to carry",
    ]);
  });

  test("nothing left out says nothing of it, and a carry done before says nothing at all", async () => {
    expect(
      await carrySnapshotRates(async () => ({
        outcome: "carried",
        connections: 0,
        models: 0,
        notCarried: 0,
        unlinked: 0,
      })),
    ).toEqual([
      "The LiteLLM snapshot's rates were carried into the operator's rates of 0 models on 0 connections; the next release no longer has the snapshot",
    ]);
    expect(
      await carrySnapshotRates(async () => ({ outcome: "already_carried" })),
    ).toEqual([]);
  });
});
