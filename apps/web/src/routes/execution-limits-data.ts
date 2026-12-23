import type { InstallationConfigKey } from "@werft-ai/contracts";

export type SwitchKey =
  | "checkpoint_gc_dry_run"
  | "reconciler_dry_run"
  | "slack_close_links"
  | "workspace_reuse";
export type NumberKey = Exclude<
  InstallationConfigKey,
  | "workspace_enforce"
  | "session_archive_after_days"
  | "session_archive_dry_run"
  | "session_cleanup_after_days"
  | "turn_yield_enabled"
  | "packages_redirect_hosts"
  | "trace_content_mode"
  | "budget_time_zone"
  | SwitchKey
>;

export type NumberLimit = {
  readonly key: NumberKey;
  /** Its messages, under `limits.<name>.`. */
  readonly name:
    | "wait"
    | "turn"
    | "stall"
    | "retries"
    | "idle"
    | "cost"
    | "tokens"
    | "share"
    | "warmSeats"
    | "hold"
    | "longTurn"
    | "storage"
    | "checkpoint"
    | "stopped"
    | "paused"
    | "detached"
    | "gcAge"
    | "replayBytes"
    | "contentBytes"
    | "ingestRequestBytes"
    | "ingestMinuteBytes"
    | "traceBytes"
    | "inputHold"
    | "replyWait"
    | "packageAge";
  /** What migrate carried the value in from; none for a key born here. */
  readonly env: string | undefined;
  readonly min: number;
  /** True when min itself is refused. */
  readonly aboveMin: boolean;
  readonly max: number;
  readonly whole: boolean;
};

// The server's ranges; the web takes contracts as types only, so a test
// keeps these equal to the contract's.
export const NUMBER_LIMITS: readonly NumberLimit[] = [
  {
    key: "pending_request_ttl_sec",
    name: "wait",
    env: "PENDING_REQUEST_TTL_SEC",
    min: 1,
    aboveMin: false,
    max: 604_800,
    whole: true,
  },
  {
    key: "max_turn_seconds",
    name: "turn",
    env: "MAX_TURN_SECONDS",
    min: 1,
    aboveMin: false,
    max: 604_800,
    whole: true,
  },
  {
    key: "turn_stall_after_sec",
    name: "stall",
    env: undefined,
    min: 60,
    aboveMin: false,
    max: 604_800,
    whole: true,
  },
  {
    key: "provider_max_retries",
    name: "retries",
    env: "PROVIDER_MAX_RETRIES",
    min: 0,
    aboveMin: false,
    max: 10,
    whole: true,
  },
  {
    key: "worker_idle_sec",
    name: "idle",
    env: "WORKER_IDLE_TIMEOUT_SEC",
    min: 60,
    aboveMin: false,
    max: 7200,
    whole: true,
  },
  {
    key: "session_cost_limit_usd",
    name: "cost",
    env: "SESSION_COST_LIMIT_USD",
    min: 0,
    aboveMin: true,
    max: 1_000_000,
    whole: false,
  },
  {
    key: "session_token_limit",
    name: "tokens",
    env: "SESSION_TOKEN_LIMIT",
    min: 0,
    aboveMin: false,
    max: Number.MAX_SAFE_INTEGER,
    whole: true,
  },
  {
    key: "queue_owner_share_percent",
    name: "share",
    env: undefined,
    min: 1,
    aboveMin: false,
    max: 100,
    whole: true,
  },
  {
    key: "warm_seats",
    name: "warmSeats",
    env: undefined,
    min: 0,
    aboveMin: false,
    max: 100,
    whole: true,
  },
  {
    key: "queue_slot_hold_sec",
    name: "hold",
    env: undefined,
    min: 0,
    aboveMin: false,
    max: 86_400,
    whole: true,
  },
  {
    key: "queue_long_turn_sec",
    name: "longTurn",
    env: undefined,
    min: 1,
    aboveMin: false,
    max: 604_800,
    whole: true,
  },
  {
    key: "storage_limit_bytes",
    name: "storage",
    env: "STORAGE_LIMIT_BYTES",
    min: 1,
    aboveMin: false,
    max: Number.MAX_SAFE_INTEGER,
    whole: true,
  },
  {
    key: "checkpoint_workspace_limit_bytes",
    name: "checkpoint",
    env: undefined,
    min: 268_435_456,
    aboveMin: false,
    max: 1_099_511_627_776,
    whole: true,
  },
  {
    key: "workspace_stopped_ttl_sec",
    name: "stopped",
    env: "EXECUTION_WORKSPACE_STOPPED_TTL_SEC",
    min: 0,
    aboveMin: false,
    max: 315_360_000,
    whole: true,
  },
  {
    key: "workspace_paused_ttl_sec",
    name: "paused",
    env: "EXECUTION_WORKSPACE_PAUSED_TTL_SEC",
    min: 0,
    aboveMin: false,
    max: 315_360_000,
    whole: true,
  },
  {
    key: "workspace_detached_ttl_sec",
    name: "detached",
    env: undefined,
    min: 0,
    aboveMin: false,
    max: 315_360_000,
    whole: true,
  },
  {
    key: "workspace_gc_min_age_sec",
    name: "gcAge",
    env: "EXECUTION_WORKSPACE_GC_MIN_AGE_SEC",
    min: 0,
    aboveMin: false,
    max: 315_360_000,
    whole: true,
  },
  {
    key: "event_replay_batch_bytes",
    name: "replayBytes",
    env: "SSE_REPLAY_MAX_BYTES",
    min: 1,
    aboveMin: false,
    max: 16_777_216,
    whole: true,
  },
  {
    key: "trace_content_bytes",
    name: "contentBytes",
    env: "TRACE_CONTENT_MAX_BYTES",
    min: 1,
    aboveMin: false,
    max: 1_048_576,
    whole: true,
  },
  {
    key: "trace_ingest_request_bytes",
    name: "ingestRequestBytes",
    env: "TRACE_INGEST_MAX_REQUEST_BYTES",
    min: 1,
    aboveMin: false,
    max: 67_108_864,
    whole: true,
  },
  {
    key: "trace_ingest_bytes_per_minute",
    name: "ingestMinuteBytes",
    env: "TRACE_INGEST_MAX_BYTES_PER_MIN",
    min: 1,
    aboveMin: false,
    max: 1_073_741_824,
    whole: true,
  },
  {
    key: "trace_bytes_per_trace",
    name: "traceBytes",
    env: "TRACE_MAX_BYTES_PER_TRACE",
    min: 1,
    aboveMin: false,
    max: 1_073_741_824,
    whole: true,
  },
  {
    key: "slack_input_hold_sec",
    name: "inputHold",
    env: "SLACK_ROLE_INPUT_HOLD_SEC",
    min: 1,
    aboveMin: false,
    max: 86_400,
    whole: true,
  },
  {
    key: "slack_task_reply_wait_sec",
    name: "replyWait",
    env: "SLACK_ROLE_TASK_REPLY_WAIT_SEC",
    min: 0,
    aboveMin: false,
    max: 3600,
    whole: true,
  },
  {
    key: "packages_min_release_age_days",
    name: "packageAge",
    env: "PACKAGES_MIN_RELEASE_AGE_DAYS",
    min: 0,
    aboveMin: false,
    max: 3650,
    whole: true,
  },
];

export type SwitchSetting = {
  readonly key: SwitchKey;
  /** Its messages, under `limits.<name>.`. */
  readonly name:
    | "checkpointDryRun"
    | "reconcilerDryRun"
    | "closeLinks"
    | "workspaceReuse";
  /** What migrate carried the value in from; a key born here has none. */
  readonly env: string | undefined;
};

export const SWITCH_SETTINGS: readonly SwitchSetting[] = [
  {
    key: "checkpoint_gc_dry_run",
    name: "checkpointDryRun",
    env: "CHECKPOINT_GC_DRY_RUN",
  },
  {
    key: "reconciler_dry_run",
    name: "reconcilerDryRun",
    env: "RECONCILER_DRY_RUN",
  },
  {
    key: "slack_close_links",
    name: "closeLinks",
    env: "SLACK_ROLE_CLOSE_LINKS",
  },
  { key: "workspace_reuse", name: "workspaceReuse", env: undefined },
];
