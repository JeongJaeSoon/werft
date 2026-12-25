import { z } from "zod";
import { timestampSchema, workspaceEnforceSchema } from "../shared/index.ts";

/** A worker's setTimeout overflows past 2^31-1 ms; a week is far inside that. */
export const MAX_TURN_SECONDS_MAX = 7 * 24 * 60 * 60;

/** Past this the engine clamps it anyway, and each retry backs off longer. */
export const PROVIDER_MAX_RETRIES_MAX = 10;

/** As long as a turn may run; no turn waits longer. */
export const PENDING_REQUEST_TTL_SEC_MAX = MAX_TURN_SECONDS_MAX;

/** Well inside what `sessions.cost_usd` can hold, so the limit is reachable. */
export const SESSION_COST_LIMIT_USD_MAX = 1_000_000;

export const SESSION_ARCHIVE_AFTER_DAYS_MIN = 30;
export const SESSION_ARCHIVE_AFTER_DAYS_MAX = 3650;

export const SESSION_CLEANUP_AFTER_DAYS_MIN = 30;
export const SESSION_CLEANUP_AFTER_DAYS_MAX = 3650;

/** Per api process and minute, for each Slack events limit. */
export const SLACK_EVENTS_PER_MINUTE_MAX = 100_000;
const slackEventsPerMinute = z
  .number()
  .int()
  .min(1)
  .max(SLACK_EVENTS_PER_MINUTE_MAX);

/** Ten years: past any session a person comes back to. */
export const WORKSPACE_TTL_SEC_MAX = 3650 * 24 * 60 * 60;

export const CHECKPOINT_WORKSPACE_LIMIT_BYTES_DEFAULT = 10 * 1024 ** 3;
/** The bundle limit a checkpoint always had room for. */
export const CHECKPOINT_WORKSPACE_LIMIT_BYTES_MIN = 256 * 1024 * 1024;
export const CHECKPOINT_WORKSPACE_LIMIT_BYTES_MAX = 1024 ** 4;

/** One owner's share of the execution slots, in percent. */
export const QUEUE_OWNER_SHARE_PERCENT_DEFAULT = 10;
/** Seconds a session keeps its slot before it competes for it again. */
export const QUEUE_SLOT_HOLD_SEC_DEFAULT = 120;
/** Seconds a turn is open before it is long work. */
export const QUEUE_LONG_TURN_SEC_DEFAULT = 300;
/** Read by nothing; kept with its key for two releases. */
export const QUEUE_LONG_SESSION_SEC_DEFAULT = 1800;
/** Whether a turn that ran long is asked to give its slot up. */
export const TURN_YIELD_ENABLED_DEFAULT = true;
/** Read by nothing; kept with its key for two releases. */
export const TURN_YIELD_AFTER_SEC_DEFAULT = 1800;
/** Read by nothing; kept with its key until the contract drops it. */
export const CONVERSATION_CELLS_DEFAULT = 8;

const MIB = 1024 * 1024;
/** A replay page is held while it is written, by up to 32 streams at once. */
export const EVENT_REPLAY_BATCH_BYTES_MAX = 16 * MIB;
export const TRACE_CONTENT_BYTES_MAX = MIB;
/** The ingest listener's body size is set to this when it starts. */
export const TRACE_INGEST_REQUEST_BYTES_MAX = 64 * MIB;
export const TRACE_INGEST_BYTES_MAX = 1024 * MIB;

/** A day: a web input's post that Slack has not placed by then never will be. */
const SLACK_INPUT_HOLD_SEC_MAX = 24 * 60 * 60;
/** An hour: the thread, and the channel's events, wait on it that long. */
const SLACK_TASK_REPLY_WAIT_SEC_MAX = 60 * 60;
/** Ten years, as the API's own parser took. */
const PACKAGES_MIN_RELEASE_AGE_DAYS_MAX = 3650;

/** `host:port`, or `[address]:port`, as the egress proxy's lists write one. */
const hostPortSchema = z
  .string()
  .regex(
    /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?):\d{1,5}$/,
  )
  .refine((value) => {
    const port = Number(value.slice(value.lastIndexOf(":") + 1));
    return port >= 1 && port <= 65_535;
  }, "port must be 1 to 65535");

let ianaZones: ReadonlySet<string> | undefined;

/**
 * An IANA zone name as the runtime lists it, exactly: no offset such as
 * `+09:00`, no alias the list does not carry. The database is asked too
 * when one is saved.
 */
export function isIanaTimeZone(name: string): boolean {
  ianaZones ??= new Set(["UTC", ...Intl.supportedValuesOf("timeZone")]);
  return ianaZones.has(name);
}

export const budgetTimeZoneSchema = z
  .string()
  .refine(isIanaTimeZone, "must be an IANA time zone name, such as Asia/Seoul");

/**
 * The settings of the whole installation an owner keeps in the console, by
 * key. `env` is the variable they were read from before: migrate carries it
 * in once, while the key has no saved value, and nothing reads it again. A
 * key born in the console has none. `removedEnv` is such a variable a
 * release on carries no more: migrate only says it ignored it, and a row it
 * refused before still names it.
 */
export const INSTALLATION_CONFIG = {
  /** How long a registered permission or question takes answers. */
  pending_request_ttl_sec: {
    removedEnv: "PENDING_REQUEST_TTL_SEC",
    schema: z.number().int().min(1).max(PENDING_REQUEST_TTL_SEC_MAX),
    default: 1800,
  },
  /** Retained input bytes across the installation; the next input answers 413. */
  storage_limit_bytes: {
    removedEnv: "STORAGE_LIMIT_BYTES",
    schema: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    default: 1_073_741_824,
  },
  /** A session that has spent this much is dispatched nothing further. */
  session_cost_limit_usd: {
    removedEnv: "SESSION_COST_LIMIT_USD",
    schema: z.number().positive().max(SESSION_COST_LIMIT_USD_MAX),
    default: 25,
  },
  /** Provider tokens a session may use over its lifetime; 0 sets none. */
  session_token_limit: {
    removedEnv: "SESSION_TOKEN_LIMIT",
    schema: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    default: 0,
  },
  /** What a worker does when its workspace outgrows its quota. */
  workspace_enforce: {
    removedEnv: "WORKSPACE_ENFORCE",
    schema: workspaceEnforceSchema,
    default: "warn",
  },
  /**
   * Read by nothing: a turn runs 3600 seconds before it goes on in a new
   * one. A save is taken and changes nothing, so a web or api of the release
   * before still reads and saves it. The stored value stays.
   */
  max_turn_seconds: {
    removedEnv: "MAX_TURN_SECONDS",
    schema: z.number().int().min(1).max(MAX_TURN_SECONDS_MAX),
    default: 3600,
  },
  /**
   * Retries of a failed provider request before the turn fails; 0 fails it
   * at the first. A worker keeps the value it was started with.
   */
  provider_max_retries: {
    removedEnv: "PROVIDER_MAX_RETRIES",
    schema: z.number().int().min(0).max(PROVIDER_MAX_RETRIES_MAX),
    default: 2,
  },
  /**
   * How long a worker with no input waits before it ends and gives its room
   * back. A worker is started with it and keeps it; a change reaches the
   * next launch, and never makes a running worker one to replace.
   */
  worker_idle_sec: {
    removedEnv: "WORKER_IDLE_TIMEOUT_SEC",
    schema: z.number().int().min(60).max(7200),
    // A worker started again inside the five-minute prompt cache still reads
    // nearly all of it, so coming back after two minutes costs about 3 s.
    default: 120,
  },
  /**
   * Days a session stays idle before its events move into held objects;
   * 0 archives nothing.
   */
  session_archive_after_days: {
    removedEnv: "SESSION_ARCHIVE_AFTER_DAYS",
    schema: z.union([
      z.literal(0),
      z
        .number()
        .int()
        .min(SESSION_ARCHIVE_AFTER_DAYS_MIN)
        .max(SESSION_ARCHIVE_AFTER_DAYS_MAX),
    ]),
    default: 180,
  },
  /** True only counts what archiving would move. */
  session_archive_dry_run: {
    removedEnv: "SESSION_ARCHIVE_DRY_RUN",
    schema: z.boolean(),
    default: true,
  },
  /**
   * Whether the audit rows of the whole installation are copied to the object
   * store, those from before it was first turned on among them; read at each
   * reconciler pass. Turned off, nothing goes out, and what was written
   * meanwhile goes once it is on again. Refused while the API has no object
   * store.
   */
  audit_export_enabled: {
    schema: z.boolean(),
    default: false,
  },
  /**
   * True only reports what a checkpoint GC run would delete; read at the
   * start of each run.
   */
  checkpoint_gc_dry_run: {
    removedEnv: "CHECKPOINT_GC_DRY_RUN",
    schema: z.boolean(),
    default: false,
  },
  /**
   * True only reports what a reconciler pass would settle, expire or close;
   * read at the start of each pass.
   */
  reconciler_dry_run: {
    removedEnv: "RECONCILER_DRY_RUN",
    schema: z.boolean(),
    default: false,
  },
  /**
   * Days a session goes unused before it is gone: told seven days before,
   * hidden then, and purged seven days after unless an admin restores it.
   * 0 tells and hides none; sessions already hidden are still purged.
   */
  session_cleanup_after_days: {
    schema: z.union([
      z.literal(0),
      z
        .number()
        .int()
        .min(SESSION_CLEANUP_AFTER_DAYS_MIN)
        .max(SESSION_CLEANUP_AFTER_DAYS_MAX),
    ]),
    default: 0,
  },
  /**
   * How long a `stopped` session keeps its workspace before a scheduler
   * pass may take it; 0 takes it on the next pass. A resume after that
   * restores from the checkpoint.
   */
  workspace_stopped_ttl_sec: {
    removedEnv: "EXECUTION_WORKSPACE_STOPPED_TTL_SEC",
    schema: z.number().int().min(0).max(WORKSPACE_TTL_SEC_MAX),
    default: 86_400,
  },
  /**
   * The same from when a session paused, for one with a checkpoint to
   * resume from; a paused session without one keeps its workspace.
   */
  workspace_paused_ttl_sec: {
    removedEnv: "EXECUTION_WORKSPACE_PAUSED_TTL_SEC",
    schema: z.number().int().min(0).max(WORKSPACE_TTL_SEC_MAX),
    default: 86_400,
  },
  /**
   * The same from when the worker of an active session left, for one whose
   * checkpoint covers its last turn; its next input restores that
   * checkpoint on a new workspace.
   */
  workspace_detached_ttl_sec: {
    schema: z.number().int().min(0).max(WORKSPACE_TTL_SEC_MAX),
    default: 86_400,
  },
  /**
   * How old a workspace must be before a scheduler pass may reclaim it at
   * all, so a launch whose workspace exists before its worker is never
   * reclaimed in between; 0 judges every workspace at once.
   */
  workspace_gc_min_age_sec: {
    removedEnv: "EXECUTION_WORKSPACE_GC_MIN_AGE_SEC",
    schema: z.number().int().min(0).max(WORKSPACE_TTL_SEC_MAX),
    default: 3600,
  },
  /**
   * What one checkpoint may pin of a session's workspace: its git bundles
   * and its untracked files, a file stored once counted once. Ignored files
   * are never stored. Past it the worker keeps the session (it is not
   * stopped for idling) and tells its thread once. Read at each claim.
   */
  checkpoint_workspace_limit_bytes: {
    schema: z
      .number()
      .int()
      .min(CHECKPOINT_WORKSPACE_LIMIT_BYTES_MIN)
      .max(CHECKPOINT_WORKSPACE_LIMIT_BYTES_MAX),
    default: CHECKPOINT_WORKSPACE_LIMIT_BYTES_DEFAULT,
  },
  /**
   * A permission or question unanswered this long parks its turn and frees
   * the worker; sooner when every slot is taken and a session waits for
   * one. A session's own `park_after_seconds` only shortens it; one no
   * person asked parks at once. Not below `pending_request_ttl_sec`: such a
   * request waits on its worker and expires there.
   */
  pending_request_park_after_sec: {
    schema: z.number().int().min(1).max(PENDING_REQUEST_TTL_SEC_MAX),
    default: 300,
  },
  /**
   * How long a request that may park takes answers, from when it was
   * registered; a park does not extend it. A session's own
   * `expire_after_seconds` only shortens it. Below
   * `pending_request_ttl_sec`, requests wait on their worker and expire
   * there.
   */
  parked_request_ttl_sec: {
    schema: z.number().int().min(1).max(PENDING_REQUEST_TTL_SEC_MAX),
    default: 604_800,
  },
  /**
   * Signed Slack events one api process takes a minute, for every agent
   * together; past it Slack is answered 429 and retries. Counted only once
   * the signature holds.
   */
  slack_events_global_per_minute: {
    schema: slackEventsPerMinute,
    default: 1000,
  },
  /** The same for one agent: people's posts and this app's own. */
  slack_events_agent_per_minute: {
    schema: slackEventsPerMinute,
    default: 600,
  },
  /** The same for other bots' posts to one agent, counted apart from people's. */
  slack_events_bot_per_minute: {
    schema: slackEventsPerMinute,
    default: 120,
  },
  /**
   * Whether a closed session's Slack thread lets go of it once its last
   * report is in, so the thread's next mention starts a new session; off,
   * the thread keeps the closed session. Read at each Slack pass.
   */
  slack_close_links: {
    removedEnv: "SLACK_ROLE_CLOSE_LINKS",
    schema: z.boolean(),
    default: true,
  },
  /**
   * Whether a session that rested comes back to the workspace volume it left
   * where that still matches its checkpoint; off, no volume is marked and no
   * mark is used. Read at each claim and each exit. Removed next release.
   */
  workspace_reuse: {
    schema: z.boolean(),
    default: true,
  },
  /**
   * A turn that goes this long with no model request and no tool output is
   * ended `turn_stalled`; its session takes the next input. Handed to the
   * worker with each turn, so a change reaches the next turn. Not counted
   * while a request waits on a person, nor ending a turn whose running tool
   * still moves (`toolWorking` in the worker).
   */
  turn_stall_after_sec: {
    schema: z.number().int().min(60).max(MAX_TURN_SECONDS_MAX),
    default: 1800,
  },
  /**
   * The percent of the execution slots from which an owner counts as running
   * many, never under one slot. When the slots run short, an owner that runs
   * many hands a slot at its turn's end at once to an owner running fewer.
   */
  queue_owner_share_percent: {
    schema: z.number().int().min(1).max(100),
    default: QUEUE_OWNER_SHARE_PERCENT_DEFAULT,
  },
  /**
   * The longest a session keeps its slot, from when the slot was reserved,
   * before a turn's end may give it to whoever is ahead in line; 0 asks at
   * every turn's end. Only while every slot is taken.
   */
  queue_slot_hold_sec: {
    schema: z.number().int().min(0).max(86_400),
    default: QUEUE_SLOT_HOLD_SEC_DEFAULT,
  },
  /**
   * How long a session's last turn ran, within the last day, before it is
   * long work; a running turn past it may be asked to give its slot up.
   */
  queue_long_turn_sec: {
    schema: z.number().int().min(1).max(MAX_TURN_SECONDS_MAX),
    default: QUEUE_LONG_TURN_SEC_DEFAULT,
  },
  /**
   * Read by nothing: a session is long work by its last turn alone. The key
   * and its stored value stay for two releases, so a web or api of the
   * release before still reads and saves it, and are removed after.
   */
  queue_long_session_sec: {
    schema: z.number().int().min(1).max(86_400),
    default: QUEUE_LONG_SESSION_SEC_DEFAULT,
  },
  /**
   * Whether a turn that ran past `queue_long_turn_sec` is asked to stop
   * before its next tool when another owner's session would take its slot. The
   * turn goes on by itself, in a turn of its own, once a slot is free again.
   * Only while every slot is taken.
   */
  turn_yield_enabled: {
    schema: z.boolean(),
    default: TURN_YIELD_ENABLED_DEFAULT,
  },
  /**
   * Read by nothing: a turn may be asked to give its slot up once it ran
   * past `queue_long_turn_sec`. The key and its stored value stay for two
   * releases, so a web or api of the release before still reads and saves
   * it, and are removed after.
   */
  turn_yield_after_sec: {
    schema: z.number().int().min(60).max(MAX_TURN_SECONDS_MAX),
    default: TURN_YIELD_AFTER_SEC_DEFAULT,
  },
  /**
   * Read by nothing: how many turns run at once is the conversation runtime's
   * to say by its memory, and M1 judgments wait only in the egress proxy's
   * line and the provider's. A save is taken and changes nothing. The key
   * leaves the contract in the next release; its stored value follows the
   * two-release rule.
   */
  conversation_cells: {
    schema: z.number().int().min(2).max(1024),
    default: CONVERSATION_CELLS_DEFAULT,
  },
  /**
   * How long a task an agent proposes on its own stays open for [Start]; a
   * proposal keeps the time it was opened with. The default is the
   * conversations rule's own, which this folder may not import. A proposal
   * nobody started in thirty days is stale.
   */
  task_proposal_open_sec: {
    schema: z
      .number()
      .int()
      .min(60)
      .max(30 * 24 * 60 * 60),
    default: 24 * 60 * 60,
  },
  /**
   * How many expired proposals one reconciler pass closes, one after
   * another; the rest wait for the next pass.
   */
  task_proposals_closed_per_pass: {
    schema: z.number().int().min(1).max(10_000),
    default: 50,
  },
  /**
   * Where a package registry's redirect, or a repository's LFS object, may be
   * fetched from: the egress proxy follows one only to a host:port here, with
   * nothing the grant added. Sent on those grants to a proxy that reads it;
   * a proxy keeps no list of its own. Its bound is the proxy's on a grant's
   * lists.
   */
  packages_redirect_hosts: {
    removedEnv: "EGRESS_PACKAGES_REDIRECT_ALLOWLIST",
    schema: z.array(hostPortSchema).max(256),
    default: [] as string[],
  },
  /**
   * Payload bytes of one replay page an event stream sends, past its first
   * event; read when a stream opens.
   */
  event_replay_batch_bytes: {
    env: "SSE_REPLAY_MAX_BYTES",
    schema: z.number().int().min(1).max(EVENT_REPLAY_BATCH_BYTES_MAX),
    default: MIB,
  },
  /**
   * Whether prompts, answers and tool input and output go on a worker's
   * spans. A workspace may only turn them off. Read at each claim and input.
   */
  trace_content_mode: {
    env: "TRACE_CONTENT_MODE",
    schema: z.enum(["full", "metadata"]),
    default: "full",
  },
  /** Bytes of one content attribute on a span; read at each claim. */
  trace_content_bytes: {
    env: "TRACE_CONTENT_MAX_BYTES",
    schema: z.number().int().min(1).max(TRACE_CONTENT_BYTES_MAX),
    default: 32_768,
  },
  /** Bytes of one request the trace ingest takes; read at each request. */
  trace_ingest_request_bytes: {
    env: "TRACE_INGEST_MAX_REQUEST_BYTES",
    schema: z.number().int().min(1).max(TRACE_INGEST_REQUEST_BYTES_MAX),
    default: 4 * MIB,
  },
  /**
   * Bytes the trace ingest takes from one attempt in a minute; past them it
   * answers 429 with Retry-After. Read at each request.
   */
  trace_ingest_bytes_per_minute: {
    env: "TRACE_INGEST_MAX_BYTES_PER_MIN",
    schema: z.number().int().min(1).max(TRACE_INGEST_BYTES_MAX),
    default: 32 * MIB,
  },
  /**
   * Bytes the trace ingest forwards of one trace with their content; past
   * them its spans go on without it. Read at each request.
   */
  trace_bytes_per_trace: {
    env: "TRACE_MAX_BYTES_PER_TRACE",
    schema: z.number().int().min(1).max(TRACE_INGEST_BYTES_MAX),
    default: 20 * MIB,
  },
  /**
   * How long a Slack row held for a web input's post waits for Slack to
   * place that post before it closes unsent. Read at each Slack pass.
   */
  slack_input_hold_sec: {
    env: "SLACK_ROLE_INPUT_HOLD_SEC",
    schema: z.number().int().min(1).max(SLACK_INPUT_HOLD_SEC_MAX),
    default: 3600,
  },
  /**
   * With the conversation rollout on, how long a reply in an open work's
   * thread waits for its M1 judgment, and a reply judged By The Way for the
   * turn that answers it; 0 waits for none. Read at each Slack pass.
   */
  slack_task_reply_wait_sec: {
    env: "SLACK_ROLE_TASK_REPLY_WAIT_SEC",
    schema: z.number().int().min(0).max(SLACK_TASK_REPLY_WAIT_SEC_MAX),
    default: 30,
  },
  /**
   * Days a public registry's release must be out before a session gets it;
   * 0 takes every release. Read at each package grant.
   */
  packages_min_release_age_days: {
    env: "PACKAGES_MIN_RELEASE_AGE_DAYS",
    schema: z.number().int().min(0).max(PACKAGES_MIN_RELEASE_AGE_DAYS_MAX),
    default: 7,
  },
  /**
   * The time zone budget accounts cut months in: team and person accounts
   * alike, and the month an unknown price is held to. A change cuts from the
   * 1st of the next month as the zone in force counts it; the month under
   * way keeps the boundary it began with.
   */
  budget_time_zone: {
    schema: budgetTimeZoneSchema,
    default: "UTC",
  },
  /**
   * Minute of the UTC day the slack role checks again whether channels with
   * sessions are public or private.
   */
  slack_channel_kind_check_utc_minute: {
    schema: z
      .number()
      .int()
      .min(0)
      .max(24 * 60 - 1),
    default: 4 * 60,
  },
  /**
   * Hours between those checks, counted from that minute on 1970-01-01. One
   * hour at least: Slack limits how often a channel can be asked about.
   */
  slack_channel_kind_check_interval_hours: {
    schema: z
      .number()
      .int()
      .min(1)
      .max(7 * 24),
    default: 24,
  },
} as const;

/** The env variable a key was read from before, if it ever was. */
export function installationConfigEnvOf(
  key: InstallationConfigKey,
): string | undefined {
  const entry = INSTALLATION_CONFIG[key];
  return "env" in entry ? entry.env : undefined;
}

/** The env variable a key was carried from once, and is carried from no more. */
export function installationConfigRemovedEnvOf(
  key: InstallationConfigKey,
): string | undefined {
  const entry = INSTALLATION_CONFIG[key];
  return "removedEnv" in entry ? entry.removedEnv : undefined;
}

export type InstallationConfigKey = keyof typeof INSTALLATION_CONFIG;

export const INSTALLATION_CONFIG_KEYS = Object.keys(
  INSTALLATION_CONFIG,
) as InstallationConfigKey[];

export type InstallationConfigValues = {
  [K in InstallationConfigKey]: z.infer<
    (typeof INSTALLATION_CONFIG)[K]["schema"]
  >;
};

const entrySchema = <S extends z.ZodType>(schema: S) =>
  z
    .object({
      /** What applies now: the saved value, else the default. */
      value: schema,
      default: schema,
      /** False while nothing was saved or carried in. */
      saved: z.boolean(),
      /**
       * True while the old env value could not be carried in and nothing is
       * saved: what the key sets is refused until a value is saved.
       */
      blocked: z.boolean(),
    })
    .strict();

const rule = <K extends InstallationConfigKey>(
  key: K,
): (typeof INSTALLATION_CONFIG)[K]["schema"] => INSTALLATION_CONFIG[key].schema;

/**
 * Whether archiving can run, as the API's object store settings say; the
 * archive job reads its own and may be switched off apart.
 */
export const sessionArchiveStatusSchema = z
  .object({
    available: z.boolean(),
    reason: z.enum(["object_store_disabled", "unversioned"]).nullable(),
  })
  .strict();

/**
 * How the audit export stands. "unavailable": this API has no object store,
 * so it cannot be turned on. "waiting": it is on, and the reconciler has not
 * said how it went for a while (`checked_at`; null when it never did).
 * "stopped": it is on and nothing goes out, or with "rows_failed" not all of
 * it, for `reason`, since `stopped_since`.
 */
export const auditExportStatusSchema = z
  .object({
    state: z.enum(["off", "unavailable", "waiting", "running", "stopped"]),
    reason: z
      .enum([
        "object_store_disabled",
        "key_missing",
        "key_differs",
        "object_store_failed",
        "rows_failed",
      ])
      .nullable(),
    stopped_since: timestampSchema.nullable(),
    checked_at: timestampSchema.nullable(),
    /** Rows of the installation not copied yet; null while it is off. */
    waiting_rows: z.number().int().min(0).nullable(),
    oldest_waiting_at: timestampSchema.nullable(),
    /** Some rows from before the start are still to be counted. */
    reading_earlier_rows: z.boolean(),
    last_uploaded_at: timestampSchema.nullable(),
    /**
     * Whether the bucket holds each object against deletion; null before the
     * first pass.
     */
    object_lock: z.boolean().nullable(),
  })
  .strict();

/** Every key's entry, as the settings source reads them. */
export const installationConfigEntriesSchema = z
  .object({
    pending_request_ttl_sec: entrySchema(rule("pending_request_ttl_sec")),
    storage_limit_bytes: entrySchema(rule("storage_limit_bytes")),
    session_cost_limit_usd: entrySchema(rule("session_cost_limit_usd")),
    session_token_limit: entrySchema(rule("session_token_limit")),
    workspace_enforce: entrySchema(rule("workspace_enforce")),
    max_turn_seconds: entrySchema(rule("max_turn_seconds")),
    provider_max_retries: entrySchema(rule("provider_max_retries")),
    worker_idle_sec: entrySchema(rule("worker_idle_sec")),
    session_archive_after_days: entrySchema(rule("session_archive_after_days")),
    session_archive_dry_run: entrySchema(rule("session_archive_dry_run")),
    audit_export_enabled: entrySchema(rule("audit_export_enabled")),
    checkpoint_gc_dry_run: entrySchema(rule("checkpoint_gc_dry_run")),
    reconciler_dry_run: entrySchema(rule("reconciler_dry_run")),
    session_cleanup_after_days: entrySchema(rule("session_cleanup_after_days")),
    workspace_stopped_ttl_sec: entrySchema(rule("workspace_stopped_ttl_sec")),
    workspace_paused_ttl_sec: entrySchema(rule("workspace_paused_ttl_sec")),
    workspace_detached_ttl_sec: entrySchema(rule("workspace_detached_ttl_sec")),
    workspace_gc_min_age_sec: entrySchema(rule("workspace_gc_min_age_sec")),
    pending_request_park_after_sec: entrySchema(
      rule("pending_request_park_after_sec"),
    ),
    parked_request_ttl_sec: entrySchema(rule("parked_request_ttl_sec")),
    checkpoint_workspace_limit_bytes: entrySchema(
      rule("checkpoint_workspace_limit_bytes"),
    ),
    slack_events_global_per_minute: entrySchema(
      rule("slack_events_global_per_minute"),
    ),
    slack_events_agent_per_minute: entrySchema(
      rule("slack_events_agent_per_minute"),
    ),
    slack_events_bot_per_minute: entrySchema(
      rule("slack_events_bot_per_minute"),
    ),
    slack_close_links: entrySchema(rule("slack_close_links")),
    workspace_reuse: entrySchema(rule("workspace_reuse")),
    turn_stall_after_sec: entrySchema(rule("turn_stall_after_sec")),
    queue_owner_share_percent: entrySchema(rule("queue_owner_share_percent")),
    queue_slot_hold_sec: entrySchema(rule("queue_slot_hold_sec")),
    queue_long_turn_sec: entrySchema(rule("queue_long_turn_sec")),
    queue_long_session_sec: entrySchema(rule("queue_long_session_sec")),
    turn_yield_enabled: entrySchema(rule("turn_yield_enabled")),
    turn_yield_after_sec: entrySchema(rule("turn_yield_after_sec")),
    conversation_cells: entrySchema(rule("conversation_cells")),
    task_proposal_open_sec: entrySchema(rule("task_proposal_open_sec")),
    task_proposals_closed_per_pass: entrySchema(
      rule("task_proposals_closed_per_pass"),
    ),
    packages_redirect_hosts: entrySchema(rule("packages_redirect_hosts")),
    event_replay_batch_bytes: entrySchema(rule("event_replay_batch_bytes")),
    trace_content_mode: entrySchema(rule("trace_content_mode")),
    trace_content_bytes: entrySchema(rule("trace_content_bytes")),
    trace_ingest_request_bytes: entrySchema(rule("trace_ingest_request_bytes")),
    trace_ingest_bytes_per_minute: entrySchema(
      rule("trace_ingest_bytes_per_minute"),
    ),
    trace_bytes_per_trace: entrySchema(rule("trace_bytes_per_trace")),
    slack_input_hold_sec: entrySchema(rule("slack_input_hold_sec")),
    slack_task_reply_wait_sec: entrySchema(rule("slack_task_reply_wait_sec")),
    packages_min_release_age_days: entrySchema(
      rule("packages_min_release_age_days"),
    ),
    budget_time_zone: entrySchema(rule("budget_time_zone")),
    slack_channel_kind_check_utc_minute: entrySchema(
      rule("slack_channel_kind_check_utc_minute"),
    ),
    slack_channel_kind_check_interval_hours: entrySchema(
      rule("slack_channel_kind_check_interval_hours"),
    ),
  } satisfies Record<InstallationConfigKey, z.ZodType>)
  .strict();

/**
 * A saved budget time zone that does not cut months yet: until `applies_from`
 * the month under way keeps `previous`'s boundary.
 */
export const budgetTimeZoneChangeSchema = z
  .object({ previous: z.string(), applies_from: timestampSchema })
  .strict();

export const installationConfigSchema = installationConfigEntriesSchema
  .extend({
    session_archive: sessionArchiveStatusSchema,
    /** Absent from an API older than this field. */
    audit_export: auditExportStatusSchema.optional(),
    /**
     * Null when the saved budget time zone already cuts months. Absent from
     * an API older than this field.
     */
    budget_time_zone_change: budgetTimeZoneChangeSchema.nullable().optional(),
    /**
     * How many conversation runtimes are there: each one that asked for a turn
     * lately or holds one now. Absent from an API older than this field.
     */
    conversation_runtimes: z.number().int().min(0).optional(),
    /**
     * How many turns those runtimes run at once, all together, each working
     * its share out from its memory. Null when no runtime is there, or none of
     * them says; absent from an API older than this field.
     */
    conversation_turns_at_once: z.number().int().min(1).nullable().optional(),
    /** When a runtime that is there last asked; null when none is. */
    conversation_turns_reported_at: timestampSchema.nullable().optional(),
    /**
     * The package download hosts, as saved, that some workspace also allows
     * its agents to reach directly; saved before saving refused that.
     * Absent from an API older than this field.
     */
    packages_redirect_overlaps: z.array(z.string()).optional(),
    /**
     * Saved allowed addresses of any workspace, public or private, that the
     * console would refuse there now, each `host:port` once with why; the
     * rows stay. Absent from an API older than this field.
     */
    allowed_address_refusals: z
      .array(
        z
          .object({
            host: z.string(),
            reason: z.enum([
              "credential_route_host",
              "packages_redirect_host",
              "resolves_to_private",
            ]),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

/** Only the keys to change; one transaction for all of them. */
export const updateInstallationConfigRequestSchema = z
  .object({
    pending_request_ttl_sec: rule("pending_request_ttl_sec").optional(),
    storage_limit_bytes: rule("storage_limit_bytes").optional(),
    session_cost_limit_usd: rule("session_cost_limit_usd").optional(),
    session_token_limit: rule("session_token_limit").optional(),
    workspace_enforce: rule("workspace_enforce").optional(),
    max_turn_seconds: rule("max_turn_seconds").optional(),
    provider_max_retries: rule("provider_max_retries").optional(),
    worker_idle_sec: rule("worker_idle_sec").optional(),
    session_archive_after_days: rule("session_archive_after_days").optional(),
    session_archive_dry_run: rule("session_archive_dry_run").optional(),
    audit_export_enabled: rule("audit_export_enabled").optional(),
    checkpoint_gc_dry_run: rule("checkpoint_gc_dry_run").optional(),
    reconciler_dry_run: rule("reconciler_dry_run").optional(),
    session_cleanup_after_days: rule("session_cleanup_after_days").optional(),
    workspace_stopped_ttl_sec: rule("workspace_stopped_ttl_sec").optional(),
    workspace_paused_ttl_sec: rule("workspace_paused_ttl_sec").optional(),
    workspace_detached_ttl_sec: rule("workspace_detached_ttl_sec").optional(),
    workspace_gc_min_age_sec: rule("workspace_gc_min_age_sec").optional(),
    pending_request_park_after_sec: rule(
      "pending_request_park_after_sec",
    ).optional(),
    parked_request_ttl_sec: rule("parked_request_ttl_sec").optional(),
    checkpoint_workspace_limit_bytes: rule(
      "checkpoint_workspace_limit_bytes",
    ).optional(),
    slack_events_global_per_minute: rule(
      "slack_events_global_per_minute",
    ).optional(),
    slack_events_agent_per_minute: rule(
      "slack_events_agent_per_minute",
    ).optional(),
    slack_events_bot_per_minute: rule("slack_events_bot_per_minute").optional(),
    slack_close_links: rule("slack_close_links").optional(),
    workspace_reuse: rule("workspace_reuse").optional(),
    turn_stall_after_sec: rule("turn_stall_after_sec").optional(),
    queue_owner_share_percent: rule("queue_owner_share_percent").optional(),
    queue_slot_hold_sec: rule("queue_slot_hold_sec").optional(),
    queue_long_turn_sec: rule("queue_long_turn_sec").optional(),
    queue_long_session_sec: rule("queue_long_session_sec").optional(),
    turn_yield_enabled: rule("turn_yield_enabled").optional(),
    turn_yield_after_sec: rule("turn_yield_after_sec").optional(),
    conversation_cells: rule("conversation_cells").optional(),
    task_proposal_open_sec: rule("task_proposal_open_sec").optional(),
    task_proposals_closed_per_pass: rule(
      "task_proposals_closed_per_pass",
    ).optional(),
    packages_redirect_hosts: rule("packages_redirect_hosts").optional(),
    event_replay_batch_bytes: rule("event_replay_batch_bytes").optional(),
    trace_content_mode: rule("trace_content_mode").optional(),
    trace_content_bytes: rule("trace_content_bytes").optional(),
    trace_ingest_request_bytes: rule("trace_ingest_request_bytes").optional(),
    trace_ingest_bytes_per_minute: rule(
      "trace_ingest_bytes_per_minute",
    ).optional(),
    trace_bytes_per_trace: rule("trace_bytes_per_trace").optional(),
    slack_input_hold_sec: rule("slack_input_hold_sec").optional(),
    slack_task_reply_wait_sec: rule("slack_task_reply_wait_sec").optional(),
    packages_min_release_age_days: rule(
      "packages_min_release_age_days",
    ).optional(),
    budget_time_zone: rule("budget_time_zone").optional(),
    slack_channel_kind_check_utc_minute: rule(
      "slack_channel_kind_check_utc_minute",
    ).optional(),
    slack_channel_kind_check_interval_hours: rule(
      "slack_channel_kind_check_interval_hours",
    ).optional(),
  } satisfies Record<InstallationConfigKey, z.ZodType>)
  .strict();

export const updateInstallationConfigResponseSchema = installationConfigSchema
  .extend({
    /** Only when a saved value changed. */
    receipt_id: z.uuid().optional(),
  })
  .strict();

export type InstallationConfigEntries = z.infer<
  typeof installationConfigEntriesSchema
>;
export type SessionArchiveStatus = z.infer<typeof sessionArchiveStatusSchema>;
export type AuditExportStatus = z.infer<typeof auditExportStatusSchema>;
export type BudgetTimeZoneChange = z.infer<typeof budgetTimeZoneChangeSchema>;
export type InstallationConfig = z.infer<typeof installationConfigSchema>;
export type UpdateInstallationConfigRequest = z.infer<
  typeof updateInstallationConfigRequestSchema
>;
export type UpdateInstallationConfigResponse = z.infer<
  typeof updateInstallationConfigResponseSchema
>;
