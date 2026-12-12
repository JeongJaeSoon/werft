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

/** The default of `judgment_buffer_limit_per_channel`, which nothing enforces. */
export const JUDGMENT_BUFFER_LIMIT_PER_CHANNEL = 100;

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
/** The part of the slots long work is newly given, in percent. */
export const QUEUE_LONG_SHARE_PERCENT_DEFAULT = 70;
/** Seconds a turn is open before it is long work. */
export const QUEUE_LONG_TURN_SEC_DEFAULT = 300;
/** Read by nothing; kept with its key for two releases. */
export const QUEUE_LONG_SESSION_SEC_DEFAULT = 1800;
/** Whether a turn that ran long is asked to give its slot up. */
export const TURN_YIELD_ENABLED_DEFAULT = true;
/** Read by nothing; kept with its key for two releases. */
export const TURN_YIELD_AFTER_SEC_DEFAULT = 1800;
/** The model calls conversations hold at once over the installation. */
export const CONVERSATION_CELLS_DEFAULT = 8;

/**
 * The settings of the whole installation an owner keeps in the console, by
 * key. `env` is the variable they were read from before: migrate carries it
 * in once, while the key has no saved value, and nothing reads it again. A
 * key born in the console has none.
 */
export const INSTALLATION_CONFIG = {
  /** How long a registered permission or question takes answers. */
  pending_request_ttl_sec: {
    env: "PENDING_REQUEST_TTL_SEC",
    schema: z.number().int().min(1).max(PENDING_REQUEST_TTL_SEC_MAX),
    default: 1800,
  },
  /**
   * Taken and saved, and enforced nowhere: a session queues every input it
   * is given. Kept for the clients that still send or read it; the next
   * release drops it.
   */
  queued_input_limit_per_session: {
    env: "QUEUED_INPUT_LIMIT_PER_SESSION",
    schema: z.number().int().min(1).max(100_000),
    default: 20,
  },
  /** Retained input bytes across the installation; the next input answers 413. */
  storage_limit_bytes: {
    env: "STORAGE_LIMIT_BYTES",
    schema: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    default: 1_073_741_824,
  },
  /** A session that has spent this much is dispatched nothing further. */
  session_cost_limit_usd: {
    env: "SESSION_COST_LIMIT_USD",
    schema: z.number().positive().max(SESSION_COST_LIMIT_USD_MAX),
    default: 25,
  },
  /** Provider tokens a session may use over its lifetime; 0 sets none. */
  session_token_limit: {
    env: "SESSION_TOKEN_LIMIT",
    schema: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    default: 0,
  },
  /** What a worker does when its workspace outgrows its quota. */
  workspace_enforce: {
    env: "WORKSPACE_ENFORCE",
    schema: workspaceEnforceSchema,
    default: "warn",
  },
  /**
   * How long one turn runs before it goes on in a new one: a turn past it
   * stops before its next tool and a turn queued for it carries it on, in
   * the same worker. Nothing fails; a turn whose input never reached the
   * engine in that time is the one that does. A worker is started with it
   * and keeps the value it was started with; a change reaches the next
   * launch.
   */
  max_turn_seconds: {
    env: "MAX_TURN_SECONDS",
    schema: z.number().int().min(1).max(MAX_TURN_SECONDS_MAX),
    default: 3600,
  },
  /**
   * Retries of a failed provider request before the turn fails; 0 fails it
   * at the first. Fixed per worker, as the turn time is.
   */
  provider_max_retries: {
    env: "PROVIDER_MAX_RETRIES",
    schema: z.number().int().min(0).max(PROVIDER_MAX_RETRIES_MAX),
    default: 2,
  },
  /**
   * Days a session stays idle before its events move into held objects;
   * 0 archives nothing.
   */
  session_archive_after_days: {
    env: "SESSION_ARCHIVE_AFTER_DAYS",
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
    env: "SESSION_ARCHIVE_DRY_RUN",
    schema: z.boolean(),
    default: true,
  },
  /**
   * How long a `stopped` session keeps its workspace before a scheduler
   * pass may take it; 0 takes it on the next pass. A resume after that
   * restores from the checkpoint.
   */
  workspace_stopped_ttl_sec: {
    env: "EXECUTION_WORKSPACE_STOPPED_TTL_SEC",
    schema: z.number().int().min(0).max(WORKSPACE_TTL_SEC_MAX),
    default: 86_400,
  },
  /**
   * The same from when a session paused, for one with a checkpoint to
   * resume from; a paused session without one keeps its workspace.
   */
  workspace_paused_ttl_sec: {
    env: "EXECUTION_WORKSPACE_PAUSED_TTL_SEC",
    schema: z.number().int().min(0).max(WORKSPACE_TTL_SEC_MAX),
    default: 86_400,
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
   * Taken and saved, and enforced nowhere: a channel's held unmentioned
   * messages wait for their judgment however many there are. Kept for the
   * clients that still send or read it; the next release drops it.
   */
  judgment_buffer_limit_per_channel: {
    schema: z.number().int().min(1).max(100_000),
    default: JUDGMENT_BUFFER_LIMIT_PER_CHANNEL,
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
   * Taken and saved, and read nowhere: a request that can park always
   * does. Kept for the clients that still send or read it; the next
   * release drops it.
   */
  timed_park_enabled: {
    schema: z.boolean(),
    default: false,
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
   * A turn that goes this long with no model request and no tool output is
   * ended `turn_stalled`; its session takes the next input. Handed to the
   * worker with each turn, so a change reaches the next turn. Not counted
   * while a request waits on a person.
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
   * Read by nothing: long work waits only behind short work in line. The
   * key and its stored value stay for two releases, so a web or api of the
   * release before still reads and saves it, and are removed after.
   */
  queue_long_share_percent: {
    schema: z.number().int().min(1).max(100),
    default: QUEUE_LONG_SHARE_PERCENT_DEFAULT,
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
   * How many conversation turns and judgments run at once over the whole
   * installation. Any of them may take a free cell; while they run short, a
   * turn a person called takes the next one first.
   *
   * Called `conversation_slots` before: the settings source reads a row saved
   * under that key while this key has none.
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
} as const;

/** The env variable a key was read from before, if it ever was. */
export function installationConfigEnvOf(
  key: InstallationConfigKey,
): string | undefined {
  const entry = INSTALLATION_CONFIG[key];
  return "env" in entry ? entry.env : undefined;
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

/** Every key's entry, as the settings source reads them. */
export const installationConfigEntriesSchema = z
  .object({
    pending_request_ttl_sec: entrySchema(rule("pending_request_ttl_sec")),
    queued_input_limit_per_session: entrySchema(
      rule("queued_input_limit_per_session"),
    ),
    storage_limit_bytes: entrySchema(rule("storage_limit_bytes")),
    session_cost_limit_usd: entrySchema(rule("session_cost_limit_usd")),
    session_token_limit: entrySchema(rule("session_token_limit")),
    workspace_enforce: entrySchema(rule("workspace_enforce")),
    max_turn_seconds: entrySchema(rule("max_turn_seconds")),
    provider_max_retries: entrySchema(rule("provider_max_retries")),
    session_archive_after_days: entrySchema(rule("session_archive_after_days")),
    session_archive_dry_run: entrySchema(rule("session_archive_dry_run")),
    workspace_stopped_ttl_sec: entrySchema(rule("workspace_stopped_ttl_sec")),
    workspace_paused_ttl_sec: entrySchema(rule("workspace_paused_ttl_sec")),
    judgment_buffer_limit_per_channel: entrySchema(
      rule("judgment_buffer_limit_per_channel"),
    ),
    pending_request_park_after_sec: entrySchema(
      rule("pending_request_park_after_sec"),
    ),
    parked_request_ttl_sec: entrySchema(rule("parked_request_ttl_sec")),
    timed_park_enabled: entrySchema(rule("timed_park_enabled")),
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
    turn_stall_after_sec: entrySchema(rule("turn_stall_after_sec")),
    queue_owner_share_percent: entrySchema(rule("queue_owner_share_percent")),
    queue_slot_hold_sec: entrySchema(rule("queue_slot_hold_sec")),
    queue_long_share_percent: entrySchema(rule("queue_long_share_percent")),
    queue_long_turn_sec: entrySchema(rule("queue_long_turn_sec")),
    queue_long_session_sec: entrySchema(rule("queue_long_session_sec")),
    turn_yield_enabled: entrySchema(rule("turn_yield_enabled")),
    turn_yield_after_sec: entrySchema(rule("turn_yield_after_sec")),
    conversation_cells: entrySchema(rule("conversation_cells")),
    task_proposal_open_sec: entrySchema(rule("task_proposal_open_sec")),
    task_proposals_closed_per_pass: entrySchema(
      rule("task_proposals_closed_per_pass"),
    ),
  } satisfies Record<InstallationConfigKey, z.ZodType>)
  .strict();

export const installationConfigSchema = installationConfigEntriesSchema
  .extend({
    session_archive: sessionArchiveStatusSchema,
    /**
     * How many turns the conversation runtime runs at once, worked out from
     * its memory, as it last said when asking for a turn: conversation cells
     * past it are used by judgments alone. Null when no runtime ever asked,
     * or the last one is older than this field; absent from an API older
     * than it.
     */
    conversation_turns_at_once: z.number().int().min(1).nullable().optional(),
    /** When the runtime last asked; null when none ever did. */
    conversation_turns_reported_at: timestampSchema.nullable().optional(),
  })
  .strict();

/** Only the keys to change; one transaction for all of them. */
export const updateInstallationConfigRequestSchema = z
  .object({
    pending_request_ttl_sec: rule("pending_request_ttl_sec").optional(),
    queued_input_limit_per_session: rule(
      "queued_input_limit_per_session",
    ).optional(),
    storage_limit_bytes: rule("storage_limit_bytes").optional(),
    session_cost_limit_usd: rule("session_cost_limit_usd").optional(),
    session_token_limit: rule("session_token_limit").optional(),
    workspace_enforce: rule("workspace_enforce").optional(),
    max_turn_seconds: rule("max_turn_seconds").optional(),
    provider_max_retries: rule("provider_max_retries").optional(),
    session_archive_after_days: rule("session_archive_after_days").optional(),
    session_archive_dry_run: rule("session_archive_dry_run").optional(),
    workspace_stopped_ttl_sec: rule("workspace_stopped_ttl_sec").optional(),
    workspace_paused_ttl_sec: rule("workspace_paused_ttl_sec").optional(),
    judgment_buffer_limit_per_channel: rule(
      "judgment_buffer_limit_per_channel",
    ).optional(),
    pending_request_park_after_sec: rule(
      "pending_request_park_after_sec",
    ).optional(),
    parked_request_ttl_sec: rule("parked_request_ttl_sec").optional(),
    timed_park_enabled: rule("timed_park_enabled").optional(),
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
    turn_stall_after_sec: rule("turn_stall_after_sec").optional(),
    queue_owner_share_percent: rule("queue_owner_share_percent").optional(),
    queue_slot_hold_sec: rule("queue_slot_hold_sec").optional(),
    queue_long_share_percent: rule("queue_long_share_percent").optional(),
    queue_long_turn_sec: rule("queue_long_turn_sec").optional(),
    queue_long_session_sec: rule("queue_long_session_sec").optional(),
    turn_yield_enabled: rule("turn_yield_enabled").optional(),
    turn_yield_after_sec: rule("turn_yield_after_sec").optional(),
    conversation_cells: rule("conversation_cells").optional(),
    task_proposal_open_sec: rule("task_proposal_open_sec").optional(),
    task_proposals_closed_per_pass: rule(
      "task_proposals_closed_per_pass",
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
export type InstallationConfig = z.infer<typeof installationConfigSchema>;
export type UpdateInstallationConfigRequest = z.infer<
  typeof updateInstallationConfigRequestSchema
>;
export type UpdateInstallationConfigResponse = z.infer<
  typeof updateInstallationConfigResponseSchema
>;
