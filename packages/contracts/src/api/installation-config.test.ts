import { describe, expect, test } from "bun:test";
import { TASK_PROPOSAL_OPEN_FOR_MS } from "../conversations/task-proposals.ts";
import {
  INSTALLATION_CONFIG,
  INSTALLATION_CONFIG_KEYS,
  type InstallationConfigKey,
  installationConfigRemovedEnvOf,
  sessionArchivingChangedBy,
  sessionArchivingOfOld,
  updateInstallationConfigRequestSchema,
} from "./installation-config.ts";

const past = Number.MAX_SAFE_INTEGER + 1;

// The ranges the env parsers held before these moved to the console.
const rejected: Record<InstallationConfigKey, unknown[]> = {
  pending_request_ttl_sec: [0, 1.5, 7 * 24 * 60 * 60 + 1, "1800"],
  storage_limit_bytes: [0, 1.5, past],
  session_cost_limit_usd: [0, -5, Number.POSITIVE_INFINITY, "abc", 1_000_001],
  session_token_limit: [-1, 1.5, "lots", past],
  workspace_enforce: ["strict", ""],
  provider_max_retries: [-1, 1.5, 11, "2"],
  worker_idle_sec: [59, 7201, 90.5, "1800", null],
  session_archiving: [
    { mode: "count" },
    { mode: "move" },
    { mode: "off", after_days: 180 },
    { mode: "purge", after_days: 180 },
    ...[0, 1, 29, 45.5, 3651, -30, "180"].map((after_days) => ({
      mode: "move",
      after_days,
    })),
  ],
  audit_export_enabled: ["true", 1, 0, null],
  checkpoint_gc_dry_run: ["true", 1, 0, null],
  reconciler_dry_run: ["false", 1, 0, null],
  session_cleanup_after_days: [1, 29, 30.5, 3651, -1, "30", null],
  workspace_stopped_ttl_sec: [-1, 1.5, 315_360_001, "86400"],
  workspace_paused_ttl_sec: [-1, 1.5, 315_360_001, "86400"],
  workspace_detached_ttl_sec: [-1, 1.5, 315_360_001, "86400"],
  pending_request_park_after_sec: [0, 1.5, 7 * 24 * 60 * 60 + 1, "300"],
  parked_request_ttl_sec: [0, 1.5, 7 * 24 * 60 * 60 + 1, "604800"],
  checkpoint_workspace_limit_bytes: [
    256 * 1024 * 1024 - 1,
    1024 ** 4 + 1,
    1.5,
    "10737418240",
  ],
  slack_events_global_per_minute: [0, 1.5, 100_001, "1000"],
  slack_events_agent_per_minute: [0, 1.5, 100_001, "600"],
  slack_events_bot_per_minute: [0, 1.5, 100_001, "120"],
  slack_close_links: ["true", 1, 0, null],
  turn_stall_after_sec: [59, 1.5, 7 * 24 * 60 * 60 + 1, "1800"],
  queue_owner_share_percent: [0, 1.5, 101, "10"],
  warm_seats: [-1, 1.5, 101, "2", null],
  turn_yield_enabled: ["true", 1, 0, null],
  session_title_by_model: ["true", 1, 0, null],
  task_proposal_open_sec: [59, 1.5, 30 * 24 * 60 * 60 + 1, "86400"],
  task_proposals_closed_per_pass: [0, 1.5, 10_001, "50"],
  // The proxy's own parser refused each: no port, a port past 65535, a
  // list in one string, a scheme.
  packages_redirect_hosts: [
    "objects.example.com:443",
    ["objects.example.com"],
    ["objects.example.com:0"],
    ["objects.example.com:65536"],
    ["a.example.com:443,b.example.com:443"],
    ["https://objects.example.com:443"],
    Array.from({ length: 257 }, (_, i) => `h${i}.example.com:443`),
  ],
  packages_min_release_age_days: [-1, 1.5, 3651, "7", null],
  // Offsets, wrong case and made-up names.
  budget_time_zone: [
    "",
    "+09:00",
    "UTC+9",
    "utc",
    "asia/seoul",
    "Mars/Olympus_Mons",
    9,
    null,
  ],
  slack_channel_kind_check_interval_hours: [0, 1.5, 169, "24"],
};

const accepted: Record<InstallationConfigKey, unknown[]> = {
  pending_request_ttl_sec: [1, 7 * 24 * 60 * 60],
  storage_limit_bytes: [1, Number.MAX_SAFE_INTEGER],
  session_cost_limit_usd: [0.5, 1_000_000],
  session_token_limit: [0, 500_000],
  workspace_enforce: ["warn", "fail", "off"],
  provider_max_retries: [0, 10],
  worker_idle_sec: [60, 1800, 7200],
  session_archiving: [
    { mode: "off" },
    { mode: "count", after_days: 30 },
    { mode: "move", after_days: 3650 },
  ],
  audit_export_enabled: [true, false],
  checkpoint_gc_dry_run: [true, false],
  reconciler_dry_run: [true, false],
  session_cleanup_after_days: [0, 30, 3650],
  workspace_stopped_ttl_sec: [0, 86_400, 315_360_000],
  workspace_paused_ttl_sec: [0, 86_400, 315_360_000],
  workspace_detached_ttl_sec: [0, 86_400, 315_360_000],
  pending_request_park_after_sec: [1, 300, 7 * 24 * 60 * 60],
  parked_request_ttl_sec: [1, 7 * 24 * 60 * 60],
  checkpoint_workspace_limit_bytes: [
    256 * 1024 * 1024,
    10 * 1024 ** 3,
    1024 ** 4,
  ],
  slack_events_global_per_minute: [1, 1000, 100_000],
  slack_events_agent_per_minute: [1, 600, 100_000],
  slack_events_bot_per_minute: [1, 120, 100_000],
  slack_close_links: [true, false],
  turn_stall_after_sec: [60, 1800, 7 * 24 * 60 * 60],
  queue_owner_share_percent: [1, 50, 100],
  warm_seats: [0, 2, 100],
  turn_yield_enabled: [true, false],
  session_title_by_model: [true, false],
  task_proposal_open_sec: [60, 86_400, 30 * 24 * 60 * 60],
  task_proposals_closed_per_pass: [1, 50, 10_000],
  packages_redirect_hosts: [
    [],
    ["objects.githubusercontent.com:443", "[fd00::5]:9000", "10.0.0.5:9000"],
  ],
  packages_min_release_age_days: [0, 7, 3650],
  budget_time_zone: ["UTC", "Asia/Seoul", "America/New_York", "Etc/GMT-9"],
  slack_channel_kind_check_interval_hours: [1, 168],
};

test("each key holds the range its env variable held", () => {
  for (const key of INSTALLATION_CONFIG_KEYS) {
    const { schema } = INSTALLATION_CONFIG[key];
    for (const value of rejected[key]) {
      expect(schema.safeParse(value).success, `${key}=${value}`).toBe(false);
    }
    for (const value of accepted[key]) {
      expect(schema.safeParse(value).success, `${key}=${value}`).toBe(true);
    }
  }
});

test("each default is one its own rule accepts", () => {
  for (const key of INSTALLATION_CONFIG_KEYS) {
    const { schema, default: fallback } = INSTALLATION_CONFIG[key];
    expect(schema.safeParse(fallback).success, key).toBe(true);
  }
});

test("a proposal stays open 24 hours by default, as long as the rule's own default", () => {
  expect(INSTALLATION_CONFIG.task_proposal_open_sec.default).toBe(86_400);
  expect(INSTALLATION_CONFIG.task_proposal_open_sec.default * 1000).toBe(
    TASK_PROPOSAL_OPEN_FOR_MS,
  );
});

test("no worker is started ahead of a session by default", () => {
  expect(INSTALLATION_CONFIG.warm_seats.default).toBe(0);
});

test("a session whose worker left keeps its workspace 24 hours by default", () => {
  expect(INSTALLATION_CONFIG.workspace_detached_ttl_sec.default).toBe(86_400);
});

test("the cleanup of unused sessions is off by default; a change turns it off with 0 or on with 30 to 3650 whole days", () => {
  expect(INSTALLATION_CONFIG.session_cleanup_after_days.default).toBe(0);
  const change = (days: unknown) =>
    updateInstallationConfigRequestSchema.safeParse({
      session_cleanup_after_days: days,
    }).success;
  for (const days of [0, 30, 3650]) expect(change(days), `${days}`).toBe(true);
  for (const days of [1, 29, 3651, 30.5, -1]) {
    expect(change(days), `${days}`).toBe(false);
  }
});

test("a change naming the removed queued-input or buffer key is refused, with any value", () => {
  for (const change of [
    { queued_input_limit_per_session: 20 },
    { queued_input_limit_per_session: 1 },
    { judgment_buffer_limit_per_channel: 100 },
    { judgment_buffer_limit_per_channel: 1, pending_request_ttl_sec: 3600 },
  ]) {
    expect(
      updateInstallationConfigRequestSchema.safeParse(change).success,
      JSON.stringify(change),
    ).toBe(false);
  }
  expect(
    updateInstallationConfigRequestSchema.safeParse({
      pending_request_ttl_sec: 3600,
    }).success,
  ).toBe(true);
});

test("a change naming a removed key is refused, with a value it used to take", () => {
  for (const change of [
    { max_turn_seconds: 3600 },
    { queue_long_session_sec: 1800 },
    { turn_yield_after_sec: 1800 },
    { conversation_cells: 8 },
    { trace_content_mode: "metadata" },
    { trace_content_bytes: 32_768 },
    { trace_bytes_per_trace: 1024, pending_request_ttl_sec: 3600 },
    { queue_long_share_percent: 70 },
    { queue_long_share_percent: 1 },
    { timed_park_enabled: true },
    { timed_park_enabled: false, pending_request_ttl_sec: 3600 },
    { event_replay_batch_bytes: 1_048_576 },
    { queue_long_turn_sec: 300 },
    { queue_slot_hold_sec: 120 },
    { session_archive_after_days: 180 },
    { session_archive_dry_run: true },
    { slack_channel_kind_check_utc_minute: 240 },
    { slack_input_hold_sec: 3600 },
    { slack_task_reply_wait_sec: 30 },
    { trace_ingest_bytes_per_minute: 33_554_432 },
    { trace_ingest_request_bytes: 4_194_304 },
    { workspace_gc_min_age_sec: 3600 },
  ]) {
    expect(
      updateInstallationConfigRequestSchema.safeParse(change).success,
      JSON.stringify(change),
    ).toBe(false);
  }
});

test("each key that was once an env variable names it", () => {
  const removed = INSTALLATION_CONFIG_KEYS.flatMap((key) =>
    installationConfigRemovedEnvOf(key).map((name) => [key, name] as const),
  );
  expect<(readonly [InstallationConfigKey, string])[]>(removed).toEqual([
    ["pending_request_ttl_sec", "PENDING_REQUEST_TTL_SEC"],
    ["storage_limit_bytes", "STORAGE_LIMIT_BYTES"],
    ["session_cost_limit_usd", "SESSION_COST_LIMIT_USD"],
    ["session_token_limit", "SESSION_TOKEN_LIMIT"],
    ["workspace_enforce", "WORKSPACE_ENFORCE"],
    ["provider_max_retries", "PROVIDER_MAX_RETRIES"],
    ["worker_idle_sec", "WORKER_IDLE_TIMEOUT_SEC"],
    ["session_archiving", "SESSION_ARCHIVE_AFTER_DAYS"],
    ["session_archiving", "SESSION_ARCHIVE_DRY_RUN"],
    ["checkpoint_gc_dry_run", "CHECKPOINT_GC_DRY_RUN"],
    ["reconciler_dry_run", "RECONCILER_DRY_RUN"],
    ["workspace_stopped_ttl_sec", "EXECUTION_WORKSPACE_STOPPED_TTL_SEC"],
    ["workspace_paused_ttl_sec", "EXECUTION_WORKSPACE_PAUSED_TTL_SEC"],
    ["slack_close_links", "SLACK_ROLE_CLOSE_LINKS"],
    ["packages_redirect_hosts", "EGRESS_PACKAGES_REDIRECT_ALLOWLIST"],
    ["packages_min_release_age_days", "PACKAGES_MIN_RELEASE_AGE_DAYS"],
  ]);
});

describe("sessionArchivingOfOld", () => {
  const unreadable = { refused_env: "X" };
  const count180 = { mode: "count", after_days: 180 } as const;
  const days = (after_days: unknown) => ({
    session_archive_after_days: after_days,
  });
  const dryRun = (on: unknown) => ({ session_archive_dry_run: on });

  for (const [name, old, merged] of [
    ["neither saved", {}, null],
    ["the starting values", { ...days(180), ...dryRun(true) }, count180],
    ["counting only, other days", days(90), { mode: "count", after_days: 90 }],
    [
      "counting only, said so",
      { ...days(90), ...dryRun(true) },
      { mode: "count", after_days: 90 },
    ],
    ["moving, no days saved", dryRun(false), { mode: "move", after_days: 180 }],
    [
      "moving after 30 days",
      { ...days(30), ...dryRun(false) },
      { mode: "move", after_days: 30 },
    ],
    ["0 days", days(0), { mode: "off" }],
    ["0 days, moving", { ...days(0), ...dryRun(false) }, { mode: "off" }],
    [
      "an unreadable switch",
      { ...days(30), ...dryRun(unreadable) },
      { mode: "count", after_days: 30 },
    ],
    [
      "a switch in another type",
      { ...days(30), ...dryRun("false") },
      { mode: "count", after_days: 30 },
    ],
    [
      "unreadable days, moving",
      { ...days(unreadable), ...dryRun(false) },
      count180,
    ],
    ["days out of range, moving", { ...days(29), ...dryRun(false) }, count180],
  ] as const) {
    test(name, () => {
      expect(sessionArchivingOfOld(old)).toEqual(merged);
    });
  }
});

describe("sessionArchivingChangedBy", () => {
  const off = { mode: "off" } as const;
  const count = { mode: "count", after_days: 90 } as const;
  const move = { mode: "move", after_days: 90 } as const;
  const days = (after_days: unknown) => ({
    session_archive_after_days: after_days,
  });
  const dryRun = (on: unknown) => ({ session_archive_dry_run: on });

  for (const [name, current, later, next] of [
    [
      "counting, days alone",
      count,
      days(30),
      { mode: "count", after_days: 30 },
    ],
    ["counting, a move alone", count, dryRun(false), move],
    [
      "counting, days that cannot be read, moving",
      count,
      { ...days(29), ...dryRun(false) },
      count,
    ],
    ["counting, a switch that cannot be read", count, dryRun("false"), count],
    ["moving, a count alone", move, dryRun(true), count],
    [
      "moving, longer days alone",
      move,
      days(365),
      { mode: "move", after_days: 365 },
    ],
    ["moving, shorter days alone", move, days(30), move],
    [
      "moving, both",
      move,
      { ...days(30), ...dryRun(false) },
      { mode: "move", after_days: 30 },
    ],
    ["moving, 0 days", move, days(0), off],
    ["off, a move alone", off, dryRun(false), off],
    ["off, a count alone", off, dryRun(true), off],
    ["off, days alone", off, days(30), { mode: "count", after_days: 30 }],
    [
      "off, both",
      off,
      { ...days(30), ...dryRun(false) },
      { mode: "move", after_days: 30 },
    ],
    ["off, 0 days and a move", off, { ...days(0), ...dryRun(false) }, off],
  ] as const) {
    test(name, () => {
      expect(sessionArchivingChangedBy(current, later)).toEqual(next);
    });
  }
});

test("a carried-in value that failed is a row no rule accepts", () => {
  for (const key of INSTALLATION_CONFIG_KEYS) {
    const { schema } = INSTALLATION_CONFIG[key];
    expect(schema.safeParse({ refused_env: key }).success, key).toBe(false);
  }
});
