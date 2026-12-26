// The session rules as data: what each setting takes, how its text is read
// and which section it sits in. The ranges are the server's; the web takes
// contracts as types only, so a test keeps these equal to the contract's.
import type { InstallationConfigKey } from "@werft-ai/contracts";

const DAY = 86_400;
const MB = 1024 ** 2;
const TEN_YEARS_SEC = 3650 * DAY;
const WEEK_SEC = 7 * DAY;

/** What a number is typed and shown in, smallest first, in stored units. */
export const UNITS = {
  seconds: { sec: 1, min: 60, hour: 3600, day: DAY },
  bytes: { byte: 1, kb: 1024, mb: MB, gb: 1024 ** 3 },
  hours: { hour: 1 },
  days: { day: 1 },
  percent: { percent: 1 },
  times: { times: 1 },
  usd: { usd: 1 },
  tokens: { token: 1 },
  seats: { seat: 1 },
} as const;
type UnitOf<T> = T extends unknown ? keyof T : never;
export type Unit = UnitOf<(typeof UNITS)[keyof typeof UNITS]>;

export interface NumberRule {
  readonly kind: "number";
  readonly of: keyof typeof UNITS;
  readonly min: number;
  readonly max: number;
  /** True when min itself is refused. */
  readonly aboveMin?: boolean;
  /** 0 is taken beside the range and has words of its own. */
  readonly zero?: boolean;
  /** Takes a fraction of its smallest unit. */
  readonly fraction?: boolean;
}

type Rule =
  | NumberRule
  | { readonly kind: "switch" }
  /** Each value's words are `limits.<name>.option.<value>`. */
  | { readonly kind: "choice"; readonly values: readonly (string | boolean)[] }
  | { readonly kind: "zone" }
  | { readonly kind: "utcTime" }
  | { readonly kind: "hosts" };

const number = (
  of: NumberRule["of"],
  min: number,
  max: number,
  more: Partial<NumberRule> = {},
): NumberRule => ({ kind: "number", of, min, max, ...more });

/**
 * Every setting on the page by the name its messages go under. `env` is the
 * variable migrate carried it in from; none for a key born in the console.
 */
export const LIMITS = {
  wait: {
    key: "pending_request_ttl_sec",
    env: "PENDING_REQUEST_TTL_SEC",
    rule: number("seconds", 1, WEEK_SEC),
  },
  stall: {
    key: "turn_stall_after_sec",
    rule: number("seconds", 60, WEEK_SEC),
  },
  retries: {
    key: "provider_max_retries",
    env: "PROVIDER_MAX_RETRIES",
    rule: number("times", 0, 10),
  },
  idle: {
    key: "worker_idle_sec",
    env: "WORKER_IDLE_TIMEOUT_SEC",
    rule: number("seconds", 60, 7200),
  },
  cost: {
    key: "session_cost_limit_usd",
    env: "SESSION_COST_LIMIT_USD",
    rule: number("usd", 0, 1_000_000, { aboveMin: true, fraction: true }),
  },
  tokens: {
    key: "session_token_limit",
    env: "SESSION_TOKEN_LIMIT",
    rule: number("tokens", 1, Number.MAX_SAFE_INTEGER, { zero: true }),
  },
  budgetTimeZone: { key: "budget_time_zone", rule: { kind: "zone" } },
  share: {
    key: "queue_owner_share_percent",
    rule: number("percent", 1, 100),
  },
  warmSeats: { key: "warm_seats", rule: number("seats", 0, 100) },
  hold: { key: "queue_slot_hold_sec", rule: number("seconds", 0, DAY) },
  longTurn: {
    key: "queue_long_turn_sec",
    rule: number("seconds", 1, WEEK_SEC),
  },
  yield: { key: "turn_yield_enabled", rule: { kind: "switch" } },
  workspaceReuse: { key: "workspace_reuse", rule: { kind: "switch" } },
  stopped: {
    key: "workspace_stopped_ttl_sec",
    env: "EXECUTION_WORKSPACE_STOPPED_TTL_SEC",
    rule: number("seconds", 0, TEN_YEARS_SEC),
  },
  paused: {
    key: "workspace_paused_ttl_sec",
    env: "EXECUTION_WORKSPACE_PAUSED_TTL_SEC",
    rule: number("seconds", 0, TEN_YEARS_SEC),
  },
  detached: {
    key: "workspace_detached_ttl_sec",
    rule: number("seconds", 0, TEN_YEARS_SEC),
  },
  gcAge: {
    key: "workspace_gc_min_age_sec",
    env: "EXECUTION_WORKSPACE_GC_MIN_AGE_SEC",
    rule: number("seconds", 0, TEN_YEARS_SEC),
  },
  enforce: {
    key: "workspace_enforce",
    env: "WORKSPACE_ENFORCE",
    rule: { kind: "choice", values: ["warn", "fail", "off"] },
  },
  checkpoint: {
    key: "checkpoint_workspace_limit_bytes",
    rule: number("bytes", 256 * MB, 1024 ** 4),
  },
  storage: {
    key: "storage_limit_bytes",
    env: "STORAGE_LIMIT_BYTES",
    rule: number("bytes", 1, Number.MAX_SAFE_INTEGER),
  },
  archive: {
    key: "session_archive_after_days",
    env: "SESSION_ARCHIVE_AFTER_DAYS",
    rule: number("days", 30, 3650, { zero: true }),
  },
  archiveMode: {
    key: "session_archive_dry_run",
    env: "SESSION_ARCHIVE_DRY_RUN",
    rule: { kind: "choice", values: [true, false] },
  },
  auditExport: { key: "audit_export_enabled", rule: { kind: "switch" } },
  cleanup: {
    key: "session_cleanup_after_days",
    rule: number("days", 30, 3650, { zero: true }),
  },
  closeLinks: {
    key: "slack_close_links",
    env: "SLACK_ROLE_CLOSE_LINKS",
    rule: { kind: "switch" },
  },
  packageAge: {
    key: "packages_min_release_age_days",
    env: "PACKAGES_MIN_RELEASE_AGE_DAYS",
    rule: number("days", 0, 3650),
  },
  checkpointDryRun: {
    key: "checkpoint_gc_dry_run",
    env: "CHECKPOINT_GC_DRY_RUN",
    rule: { kind: "switch" },
  },
  reconcilerDryRun: {
    key: "reconciler_dry_run",
    env: "RECONCILER_DRY_RUN",
    rule: { kind: "switch" },
  },
  inputHold: {
    key: "slack_input_hold_sec",
    env: "SLACK_ROLE_INPUT_HOLD_SEC",
    rule: number("seconds", 1, DAY),
  },
  replyWait: {
    key: "slack_task_reply_wait_sec",
    env: "SLACK_ROLE_TASK_REPLY_WAIT_SEC",
    rule: number("seconds", 0, 3600),
  },
  channelKind: {
    key: "slack_channel_kind_check_utc_minute",
    rule: { kind: "utcTime" },
  },
  channelKindHours: {
    key: "slack_channel_kind_check_interval_hours",
    rule: number("hours", 1, 168),
  },
  redirects: {
    key: "packages_redirect_hosts",
    env: "EGRESS_PACKAGES_REDIRECT_ALLOWLIST",
    rule: { kind: "hosts" },
  },
  replayBytes: {
    key: "event_replay_batch_bytes",
    env: "SSE_REPLAY_MAX_BYTES",
    rule: number("bytes", 1, 16 * MB),
  },
  contentMode: {
    key: "trace_content_mode",
    env: "TRACE_CONTENT_MODE",
    rule: { kind: "choice", values: ["full", "metadata"] },
  },
  contentBytes: {
    key: "trace_content_bytes",
    env: "TRACE_CONTENT_MAX_BYTES",
    rule: number("bytes", 1, MB),
  },
  ingestRequestBytes: {
    key: "trace_ingest_request_bytes",
    env: "TRACE_INGEST_MAX_REQUEST_BYTES",
    rule: number("bytes", 1, 64 * MB),
  },
  ingestMinuteBytes: {
    key: "trace_ingest_bytes_per_minute",
    env: "TRACE_INGEST_MAX_BYTES_PER_MIN",
    rule: number("bytes", 1, 1024 * MB),
  },
  traceBytes: {
    key: "trace_bytes_per_trace",
    env: "TRACE_MAX_BYTES_PER_TRACE",
    rule: number("bytes", 1, 1024 * MB),
  },
} as const satisfies Record<
  string,
  {
    readonly key: InstallationConfigKey;
    readonly env?: string;
    readonly rule: Rule;
  }
>;

export type LimitName = keyof typeof LIMITS;

export const limitOf = (
  name: LimitName,
): {
  readonly key: InstallationConfigKey;
  readonly env?: string;
  readonly rule: Rule;
} => LIMITS[name];

/** The page's rows by section, in its order. */
export const SECTION_ROWS = {
  time: ["wait", "stall", "retries", "idle"],
  cost: ["cost", "tokens", "budgetTimeZone"],
  share: ["share", "warmSeats", "hold", "longTurn", "yield"],
  keep: [
    "workspaceReuse",
    "stopped",
    "paused",
    "detached",
    "gcAge",
    "enforce",
    "checkpoint",
    "storage",
  ],
  history: ["archive", "archiveMode"],
  audit: ["auditExport"],
  clean: ["cleanup", "closeLinks"],
  programs: ["packageAge"],
  server: [
    "checkpointDryRun",
    "reconcilerDryRun",
    "inputHold",
    "replyWait",
    "channelKind",
    "channelKindHours",
    "redirects",
    "replayBytes",
  ],
  trace: [
    "contentMode",
    "contentBytes",
    "ingestRequestBytes",
    "ingestMinuteBytes",
    "traceBytes",
  ],
} as const satisfies Record<string, readonly LimitName[]>;

/** What is typed or chosen in a row's dialog. */
export interface Draft {
  readonly text: string;
  readonly unit?: Unit;
}

export const unitsOf = (rule: NumberRule) =>
  Object.entries(UNITS[rule.of]) as [Unit, number][];

/** The largest unit the value is a whole number of, so nothing is rounded. */
export function inUnits(
  rule: NumberRule,
  value: number,
): { readonly count: number; readonly unit: Unit } {
  const [unit, size] = unitsOf(rule)
    .filter(
      ([, each], index) => index === 0 || (value !== 0 && value % each === 0),
    )
    .at(-1) as [Unit, number];
  return { count: value / size, unit };
}

const utcTimeText = (minute: number) =>
  [Math.floor(minute / 60), minute % 60]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");

/** A saved value as its dialog starts with it, and as the row shows a time. */
export function draftOf(rule: Rule, value: unknown): Draft {
  if (rule.kind === "number") {
    const { count, unit } = inUnits(rule, value as number);
    return { text: `${count}`, unit };
  }
  if (rule.kind === "utcTime") return { text: utcTimeText(value as number) };
  if (rule.kind === "hosts") return { text: (value as string[]).join("\n") };
  return { text: `${value}` };
}

function numberOf(rule: NumberRule, { text, unit }: Draft): number | null {
  const trimmed = text.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const size = unitsOf(rule).find(([name]) => name === unit)?.[1] ?? 1;
  const exact = Number(trimmed) * size;
  // 1.1 hours is 3960.0000000000005 seconds in floating point.
  const value =
    !rule.fraction && Math.abs(exact - Math.round(exact)) < 1e-6
      ? Math.round(exact)
      : exact;
  if (!rule.fraction && !Number.isSafeInteger(value)) return null;
  if (rule.zero && value === 0) return 0;
  const aboveMin = rule.aboveMin ? value > rule.min : value >= rule.min;
  return aboveMin && value <= rule.max ? value : null;
}

export const REDIRECT_HOSTS_MAX = 256;
const HOST_PORT =
  /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?):(\d{1,5})$/;

/** The hosts, one `host:port` a line (or comma), blanks dropped; else null. */
function hostsOf(text: string): string[] | null {
  const hosts = text.split(/[\s,]+/).filter((entry) => entry !== "");
  if (hosts.length > REDIRECT_HOSTS_MAX) return null;
  const valid = hosts.every((entry) => {
    const port = Number(HOST_PORT.exec(entry)?.[1] ?? 0);
    return port >= 1 && port <= 65_535;
  });
  return valid ? hosts : null;
}

/** What a draft saves; null when the server would refuse it. */
export function savedValue(rule: Rule, draft: Draft): unknown {
  switch (rule.kind) {
    case "number":
      return numberOf(rule, draft);
    case "switch":
      return draft.text === "true";
    case "choice":
      return rule.values.find((value) => `${value}` === draft.text) ?? null;
    case "zone":
      return draft.text;
    case "utcTime": {
      const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(draft.text.trim());
      return match ? Number(match[1]) * 60 + Number(match[2]) : null;
    }
    case "hosts":
      return hostsOf(draft.text);
  }
}
