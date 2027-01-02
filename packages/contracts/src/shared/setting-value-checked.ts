import type { NumberValue, SettingValue } from "./setting-kind.ts";

// The settings whose server schema is made from their definition. Apart from
// the rest of setting-value.ts only so the schemas a browser downloads carry
// no more of it than they check.

type Extras = Omit<NumberValue, "kind" | "of" | "min" | "max">;
const number = <const E extends Extras = Record<never, never>>(
  of: NumberValue["of"],
  min: number,
  max: number,
  extras?: E,
) => ({ kind: "number", of, min, max, ...extras }) as NumberValue & E;
const flag = () => ({ kind: "switch" }) as const;
const choice = <const V extends readonly [string, ...string[]]>(...values: V) =>
  ({ kind: "choice", values }) as const;
const lines = (max: number) => ({ kind: "lines", max }) as const;
const group = <const F extends Readonly<Record<string, SettingValue>>>(
  fields: F,
) => ({ kind: "group", fields }) as const;

const DAY = 86_400;
const MB = 1024 ** 2;
/** A worker's setTimeout overflows past 2^31-1 ms; a week is far inside that. */
const WEEK_SEC = 7 * DAY;
/** Past any session a person comes back to. */
const TEN_YEARS_DAYS = 3650;
const TEN_YEARS_SEC = TEN_YEARS_DAYS * DAY;

/** How long a sign-in or a key lasts; empty is no maximum. */
const lifetime = () => number("days", 1, 365, { empty: true });
/** How long a session's workspace stays once nothing runs in it. */
const workspaceKept = () => number("seconds", 0, TEN_YEARS_SEC);
const slackEventsPerMinute = () => number("perMinute", 1, 100_000);

export const CHECKED_VALUES = {
  web_search_domains: lines(100),
  channel_history_days: number("days", 1, 90),
  channel_history_posts: number("posts", 1, 100),
  // The upper bound only keeps a typo from meaning forever.
  audit_retention_days: number("days", 30, TEN_YEARS_DAYS),
  output_retention_days: number("days", 7, 90, {
    empty: true,
    only: [7, 30, 90],
  }),
  achievement_judge: group({
    connection_id: { kind: "text", max: 200 },
    threshold: number("ratio", 0, 1, { fraction: true }),
    on_evidence: flag(),
    every_n_turns: number("turns", 5, 100, { empty: true }),
    on_idle: flag(),
    transcript: choice("none", "recent"),
    daily_budget_usd: number("usd", 0, Infinity, { fraction: true }),
    max_per_session: number("times", 1, Infinity),
  }),
  dispatch_model: { kind: "text", max: 128 },
  daily_cost_limit_usd: number("usd", 0, Infinity, {
    empty: true,
    fraction: true,
  }),
  idle_pause_minutes: number("minutes", 1, Infinity),
  workspace_name: { kind: "text", max: 120 },
  web_session_max_days: lifetime(),
  personal_key_max_days: lifetime(),
  agent_key_max_days: lifetime(),
  // As long as a turn may run; no turn waits longer.
  pending_request_ttl_sec: number("seconds", 1, WEEK_SEC),
  storage_limit_bytes: number("bytes", 1, Number.MAX_SAFE_INTEGER),
  // Well inside what `sessions.cost_usd` can hold, so the limit is reachable.
  session_cost_limit_usd: number("usd", 0, 1_000_000, {
    aboveMin: true,
    fraction: true,
  }),
  session_token_limit: number("tokens", 1, Number.MAX_SAFE_INTEGER, {
    zero: true,
  }),
  session_title_by_model: flag(),
  workspace_enforce: choice("warn", "fail", "off"),
  // Past this the engine clamps it anyway, and each retry backs off longer.
  provider_max_retries: number("times", 0, 10),
  worker_idle_sec: number("seconds", 60, 7200),
  session_archiving: group({
    mode: choice("off", "count", "move"),
    after_days: number("days", 30, TEN_YEARS_DAYS),
  }),
  audit_export_enabled: flag(),
  checkpoint_gc_dry_run: flag(),
  reconciler_dry_run: flag(),
  session_cleanup_after_days: number("days", 30, TEN_YEARS_DAYS, {
    zero: true,
  }),
  workspace_stopped_ttl_sec: workspaceKept(),
  workspace_paused_ttl_sec: workspaceKept(),
  workspace_detached_ttl_sec: workspaceKept(),
  // At least the bundle limit a checkpoint always had room for.
  checkpoint_workspace_limit_bytes: number("bytes", 256 * MB, 1024 * 1024 * MB),
  pending_request_park_after_sec: number("seconds", 1, WEEK_SEC),
  parked_request_ttl_sec: number("seconds", 1, WEEK_SEC),
  slack_events_global_per_minute: slackEventsPerMinute(),
  slack_events_agent_per_minute: slackEventsPerMinute(),
  slack_events_bot_per_minute: slackEventsPerMinute(),
  slack_close_links: flag(),
  turn_stall_after_sec: number("seconds", 60, WEEK_SEC),
  queue_owner_share_percent: number("percent", 1, 100),
  // Each one holds a worker's memory on a node while no session uses it.
  warm_seats: number("seats", 0, 100),
  turn_yield_enabled: flag(),
  task_proposal_open_sec: number("seconds", 60, 30 * DAY),
  // The egress proxy's own bound on a grant's lists.
  packages_redirect_hosts: lines(256),
  packages_min_release_age_days: number("days", 0, TEN_YEARS_DAYS),
  slack_channel_kind_check_interval_hours: number("hours", 1, 7 * 24),
} as const satisfies Record<string, SettingValue>;

/** `host:port`, or `[address]:port`, as the egress proxy's lists write one. */
export const HOST_PORT =
  /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?):\d{1,5}$/;
export function isHostPort(text: string): boolean {
  const port = Number(text.slice(text.lastIndexOf(":") + 1));
  return HOST_PORT.test(text) && port >= 1 && port <= 65_535;
}

/**
 * The variables a setting was read from before the console held it, where
 * ignoring one would change security, data or cost: the console names them
 * beside a saved value that cannot be used.
 */
export const REMOVED_ENV_OF = {
  pending_request_ttl_sec: ["PENDING_REQUEST_TTL_SEC"],
  storage_limit_bytes: ["STORAGE_LIMIT_BYTES"],
  session_cost_limit_usd: ["SESSION_COST_LIMIT_USD"],
  session_token_limit: ["SESSION_TOKEN_LIMIT"],
  workspace_enforce: ["WORKSPACE_ENFORCE"],
  provider_max_retries: ["PROVIDER_MAX_RETRIES"],
  worker_idle_sec: ["WORKER_IDLE_TIMEOUT_SEC"],
  session_archiving: ["SESSION_ARCHIVE_AFTER_DAYS", "SESSION_ARCHIVE_DRY_RUN"],
  checkpoint_gc_dry_run: ["CHECKPOINT_GC_DRY_RUN"],
  reconciler_dry_run: ["RECONCILER_DRY_RUN"],
  workspace_stopped_ttl_sec: ["EXECUTION_WORKSPACE_STOPPED_TTL_SEC"],
  workspace_paused_ttl_sec: ["EXECUTION_WORKSPACE_PAUSED_TTL_SEC"],
  slack_close_links: ["SLACK_ROLE_CLOSE_LINKS"],
  packages_redirect_hosts: ["EGRESS_PACKAGES_REDIRECT_ALLOWLIST"],
  packages_min_release_age_days: ["PACKAGES_MIN_RELEASE_AGE_DAYS"],
} as const satisfies Partial<
  Record<keyof typeof CHECKED_VALUES, readonly string[]>
>;
