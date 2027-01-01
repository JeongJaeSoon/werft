import { z } from "zod";
import {
  defineSettingLists,
  defineSettings,
  type SettingApplies,
  type SettingMove,
} from "../shared/setting-definition.ts";
import { settingSchema, valueSchema } from "../shared/setting-schema.ts";
import {
  HOST_PORT,
  isHostPort,
  CHECKED_VALUES as VALUES,
} from "../shared/setting-value-checked.ts";

/** The longest a turn may run, which no setting of one may pass. */
export const MAX_TURN_SECONDS_MAX = VALUES.turn_stall_after_sec.max;
export const PROVIDER_MAX_RETRIES_MAX = VALUES.provider_max_retries.max;

const sessionArchiveAfterDaysSchema = valueSchema(
  VALUES.session_archiving.fields.after_days,
);
const sessionArchivingSchema = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("off") }),
  z.strictObject({
    mode: z.literal("count"),
    after_days: sessionArchiveAfterDaysSchema,
  }),
  z.strictObject({
    mode: z.literal("move"),
    after_days: sessionArchiveAfterDaysSchema,
  }),
]);
export type SessionArchiving = z.infer<typeof sessionArchivingSchema>;
const SESSION_ARCHIVING_DEFAULT: SessionArchiving = {
  mode: "count",
  after_days: 180,
};

/** The two settings `session_archiving` was, in a saved row or a file. */
export const OLD_SESSION_ARCHIVING_KEYS = [
  "session_archive_after_days",
  "session_archive_dry_run",
] as const;

/**
 * `session_archiving` for what an installation or a file had under the two
 * old ids; null when it had neither. `move` deletes from the database, so it
 * comes only from a dry run someone turned off beside days that can be read.
 */
export function sessionArchivingOfOld(
  old: Readonly<Record<string, unknown>>,
): SessionArchiving | null {
  const [daysKey, dryRunKey] = OLD_SESSION_ARCHIVING_KEYS;
  if (!(daysKey in old) && !(dryRunKey in old)) return null;
  const days = daysKey in old ? old[daysKey] : 180;
  if (days === 0) return { mode: "off" };
  const read = sessionArchiveAfterDaysSchema.safeParse(days);
  if (!read.success) return SESSION_ARCHIVING_DEFAULT;
  return {
    mode: old[dryRunKey] === false ? "move" : "count",
    after_days: read.data,
  };
}

/**
 * `session_archiving` once `later`, what was saved under the two old ids after
 * it, is taken: only what was saved there changes, and what cannot be read
 * changes nothing. Days alone never make a move come sooner.
 */
export function sessionArchivingChangedBy(
  current: SessionArchiving,
  later: Readonly<Record<string, unknown>>,
): SessionArchiving {
  const [daysKey, dryRunKey] = OLD_SESSION_ARCHIVING_KEYS;
  if (later[daysKey] === 0) return { mode: "off" };
  const read = sessionArchiveAfterDaysSchema.safeParse(later[daysKey]);
  if (daysKey in later && !read.success) return current;
  const before = current.mode === "off" ? undefined : current.after_days;
  const days = read.data ?? before;
  if (days === undefined) return current;
  if (typeof later[dryRunKey] === "boolean")
    return { mode: later[dryRunKey] ? "count" : "move", after_days: days };
  return current.mode === "move"
    ? { mode: "move", after_days: Math.max(days, current.after_days) }
    : { mode: "count", after_days: days };
}

export const CHECKPOINT_WORKSPACE_LIMIT_BYTES_DEFAULT = 10 * 1024 ** 3;

/** One owner's share of the execution slots, in percent. */
export const QUEUE_OWNER_SHARE_PERCENT_DEFAULT = 10;
/** Seconds a session keeps its slot before it competes for it again. */
export const QUEUE_SLOT_HOLD_SEC_DEFAULT = 120;
/** Seconds a turn is open before it is long work. */
export const QUEUE_LONG_TURN_SEC_DEFAULT = 300;
/** Whether a turn that ran long is asked to give its slot up. */
export const TURN_YIELD_ENABLED_DEFAULT = true;

const hostPortSchema = z
  .string()
  .regex(HOST_PORT)
  .refine(isHostPort, "port must be 1 to 65535");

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

type InstallationShape = {
  schema: z.ZodType;
  default: unknown;
  applies: SettingApplies;
  change?: string;
  read?: string;
  move?: SettingMove;
  widens?: (value: never) => boolean;
};

type Installation<S extends InstallationShape> = {
  scope: "installation";
  receipt: "update_installation_config";
  store: "installation_config";
  change: S extends { change: infer C extends string }
    ? C
    : "installation.settings.manage";
  move: S extends { move: infer M extends SettingMove } ? M : { file: true };
} & S;

/** What every setting of this store shares; an entry may say otherwise. */
function installationSettings<
  const T extends Record<string, InstallationShape>,
>(shapes: T) {
  return defineSettings(
    Object.fromEntries(
      Object.entries(shapes).map(([key, shape]) => [
        key,
        {
          scope: "installation",
          receipt: "update_installation_config",
          store: "installation_config",
          change: "installation.settings.manage",
          move: { file: true },
          ...shape,
        },
      ]),
    ) as { [K in keyof T]: Installation<T[K]> },
  );
}

/**
 * The settings of the whole installation an owner keeps in the console, by
 * key.
 */
export const INSTALLATION_CONFIG = installationSettings({
  /** How long a registered permission or question takes answers. */
  pending_request_ttl_sec: {
    schema: settingSchema("pending_request_ttl_sec"),
    default: 1800,
    applies: "next_call",
  },
  /** Retained input bytes across the installation; the next input answers 413. */
  storage_limit_bytes: {
    schema: settingSchema("storage_limit_bytes"),
    default: 1_073_741_824,
    applies: "now",
  },
  /** A session that has spent this much is dispatched nothing further. */
  session_cost_limit_usd: {
    schema: settingSchema("session_cost_limit_usd"),
    default: 25,
    applies: "now",
  },
  /** Provider tokens a session may use over its lifetime; 0 sets none. */
  session_token_limit: {
    schema: settingSchema("session_token_limit"),
    default: 0,
    applies: "now",
  },
  /**
   * Whether a model names a session after its first turn, one more call billed
   * to the session; off, the title cut from the first message stays. Off by
   * default on an API with no `SESSION_TITLE_EGRESS_URL`.
   */
  session_title_by_model: {
    schema: settingSchema("session_title_by_model"),
    default: true,
    applies: "now",
  },
  /** What a worker does when its workspace outgrows its quota. */
  workspace_enforce: {
    schema: settingSchema("workspace_enforce"),
    default: "warn",
    applies: "next_turn",
  },
  /**
   * Retries of a failed provider request before the turn fails; 0 fails it
   * at the first. A worker keeps the value it was started with.
   */
  provider_max_retries: {
    schema: settingSchema("provider_max_retries"),
    default: 2,
    applies: "next_run",
  },
  /**
   * How long a worker with no input waits before it ends and gives its room
   * back. A worker is started with it and keeps it; a change reaches the
   * next launch, and never makes a running worker one to replace.
   */
  worker_idle_sec: {
    schema: settingSchema("worker_idle_sec"),
    // A worker started again inside the five-minute prompt cache still reads
    // nearly all of it, so coming back after two minutes costs about 3 s.
    default: 120,
    applies: "next_run",
  },
  /**
   * Whether the events of a session idle for `after_days`, and the model
   * calls of days that old, move into held objects: not at all (`off`), only
   * counted (`count`), or moved and deleted from the database (`move`).
   */
  session_archiving: {
    schema: sessionArchivingSchema,
    default: SESSION_ARCHIVING_DEFAULT,
    applies: "next_run",
  },
  /**
   * Whether the audit rows of the whole installation are copied to the object
   * store, those from before it was first turned on among them; read at each
   * reconciler pass. Turned off, nothing goes out, and what was written
   * meanwhile goes once it is on again. Refused while the API has no object
   * store.
   */
  audit_export_enabled: {
    schema: settingSchema("audit_export_enabled"),
    default: false,
    applies: "next_run",
  },
  /**
   * True only reports what a checkpoint GC run would delete; read at the
   * start of each run.
   */
  checkpoint_gc_dry_run: {
    schema: settingSchema("checkpoint_gc_dry_run"),
    default: false,
    applies: "next_run",
  },
  /**
   * True only reports what a reconciler pass would settle, expire or close;
   * read at the start of each pass.
   */
  reconciler_dry_run: {
    schema: settingSchema("reconciler_dry_run"),
    default: false,
    applies: "next_run",
  },
  /**
   * Days a session goes unused before it is gone: told seven days before,
   * hidden then, and purged seven days after unless an owner restores it.
   * 0 tells and hides none; sessions already hidden are still purged.
   */
  session_cleanup_after_days: {
    schema: settingSchema("session_cleanup_after_days"),
    default: 0,
    applies: "next_run",
    change: "session_cleanup.manage",
    read: "installation.settings.manage",
  },
  /**
   * How long a `stopped` session keeps its workspace before a scheduler
   * pass may take it; 0 takes it on the next pass. A resume after that
   * restores from the checkpoint.
   */
  workspace_stopped_ttl_sec: {
    schema: settingSchema("workspace_stopped_ttl_sec"),
    default: 86_400,
    applies: "next_run",
  },
  /**
   * The same from when a session paused, for one with a checkpoint to
   * resume from; a paused session without one keeps its workspace.
   */
  workspace_paused_ttl_sec: {
    schema: settingSchema("workspace_paused_ttl_sec"),
    default: 86_400,
    applies: "next_run",
  },
  /**
   * The same from when the worker of an active session left, for one whose
   * checkpoint covers its last turn; its next input restores that
   * checkpoint on a new workspace.
   */
  workspace_detached_ttl_sec: {
    schema: settingSchema("workspace_detached_ttl_sec"),
    default: 86_400,
    applies: "next_run",
  },
  /**
   * What one checkpoint may pin of a session's workspace: its git bundles
   * and its untracked files, a file stored once counted once. Ignored files
   * are never stored. Past it the worker keeps the session (it is not
   * stopped for idling) and tells its thread once. Read at each claim.
   */
  checkpoint_workspace_limit_bytes: {
    schema: settingSchema("checkpoint_workspace_limit_bytes"),
    default: CHECKPOINT_WORKSPACE_LIMIT_BYTES_DEFAULT,
    applies: "next_session",
  },
  /**
   * A permission or question unanswered this long parks its turn and frees
   * the worker; sooner when every slot is taken and a session waits for
   * one. A session's own `park_after_seconds` only shortens it; one no
   * person asked parks at once. Not below `pending_request_ttl_sec`: such a
   * request waits on its worker and expires there.
   */
  pending_request_park_after_sec: {
    schema: settingSchema("pending_request_park_after_sec"),
    default: 300,
    applies: "next_call",
  },
  /**
   * How long a request that may park takes answers, from when it was
   * registered; a park does not extend it. A session's own
   * `expire_after_seconds` only shortens it. Below
   * `pending_request_ttl_sec`, requests wait on their worker and expire
   * there.
   */
  parked_request_ttl_sec: {
    schema: settingSchema("parked_request_ttl_sec"),
    default: 604_800,
    applies: "next_call",
  },
  /**
   * Signed Slack events one api process takes a minute, for every agent
   * together; past it Slack is answered 429 and retries. Counted only once
   * the signature holds.
   */
  slack_events_global_per_minute: {
    schema: settingSchema("slack_events_global_per_minute"),
    default: 1000,
    applies: "now",
  },
  /** The same for one agent: people's posts and this app's own. */
  slack_events_agent_per_minute: {
    schema: settingSchema("slack_events_agent_per_minute"),
    default: 600,
    applies: "now",
  },
  /** The same for other bots' posts to one agent, counted apart from people's. */
  slack_events_bot_per_minute: {
    schema: settingSchema("slack_events_bot_per_minute"),
    default: 120,
    applies: "now",
  },
  /**
   * Whether a closed session's Slack thread lets go of it once its last
   * report is in, so the thread's next mention starts a new session; off,
   * the thread keeps the closed session. A session a person ended lets go
   * either way. Read at each Slack pass.
   */
  slack_close_links: {
    schema: settingSchema("slack_close_links"),
    default: true,
    applies: "now",
  },
  /**
   * A turn that goes this long with no model request and no tool output is
   * ended `turn_stalled`; its session takes the next input. Handed to the
   * worker with each turn, so a change reaches the next turn. Not counted
   * while a request waits on a person, nor ending a turn whose running tool
   * still moves (`toolWorking` in the worker).
   */
  turn_stall_after_sec: {
    schema: settingSchema("turn_stall_after_sec"),
    default: 1800,
    applies: "next_turn",
  },
  /**
   * The percent of the execution slots from which an owner counts as running
   * many, never under one slot. When the slots run short, an owner that runs
   * many hands a slot at its turn's end at once to an owner running fewer.
   */
  queue_owner_share_percent: {
    schema: settingSchema("queue_owner_share_percent"),
    default: QUEUE_OWNER_SHARE_PERCENT_DEFAULT,
    applies: "now",
  },
  /**
   * Workers a Kubernetes installation keeps started ahead of any session,
   * beside its execution slots; a new session takes one instead of waiting
   * for its own to start. 0 keeps none.
   */
  warm_seats: {
    schema: settingSchema("warm_seats"),
    default: 0,
    applies: "now",
  },
  /**
   * Whether a turn that ran past `QUEUE_LONG_TURN_SEC_DEFAULT` is asked to
   * stop before its next tool when another owner's session would take its
   * slot. The turn goes on by itself, in a turn of its own, once a slot is
   * free again. Only while every slot is taken.
   */
  turn_yield_enabled: {
    schema: settingSchema("turn_yield_enabled"),
    default: TURN_YIELD_ENABLED_DEFAULT,
    applies: "now",
  },
  /**
   * How long a task an agent proposes on its own stays open for [Start]; a
   * proposal keeps the time it was opened with. The default is the
   * conversations rule's own, which this folder may not import. A proposal
   * nobody started in thirty days is stale.
   */
  task_proposal_open_sec: {
    schema: settingSchema("task_proposal_open_sec"),
    default: 24 * 60 * 60,
    applies: "next_call",
  },
  /**
   * How many expired proposals one reconciler pass closes, one after
   * another; the rest wait for the next pass.
   */
  task_proposals_closed_per_pass: {
    schema: settingSchema("task_proposals_closed_per_pass"),
    default: 50,
    applies: "next_run",
  },
  /**
   * Where a package registry's redirect, or a repository's LFS object, may be
   * fetched from: the egress proxy follows one only to a host:port here, with
   * nothing the grant added. Sent on those grants to a proxy that reads it;
   * a proxy keeps no list of its own.
   */
  packages_redirect_hosts: {
    schema: z.array(hostPortSchema).max(VALUES.packages_redirect_hosts.max),
    default: [] as string[],
    applies: "next_call",
    widens: (hosts: readonly string[]) => hosts.length > 0,
  },
  /**
   * Days a public registry's release must be out before a session gets it;
   * 0 takes every release. Read at each package grant.
   */
  packages_min_release_age_days: {
    schema: settingSchema("packages_min_release_age_days"),
    default: 7,
    applies: "next_call",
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
    applies: "next_month",
  },
  /**
   * Hours between the slack role's checks of whether channels with sessions
   * are public or private, counted from 04:00 UTC on 1970-01-01. One hour at
   * least: Slack limits how often a channel can be asked about.
   */
  slack_channel_kind_check_interval_hours: {
    schema: settingSchema("slack_channel_kind_check_interval_hours"),
    default: 1,
    applies: "next_run",
  },
});

const workspace = { scope: "workspace", change: "workspace.manage" } as const;
const achievements = {
  scope: "workspace",
  change: "achievement_rule.manage",
  applies: "next_run",
  // A rule names agents, and a type belongs to its rules.
  move: { file: false, why: "people_agents" },
} as const;

/** The settings kept as many entries that no other domain folder defines. */
export const API_SETTING_LISTS = defineSettingLists({
  connections: {
    table: "provider_connections",
    identity: "id",
    scope: "installation",
    change: "installation.settings.manage",
    applies: "now",
    receipt: "import_connection",
    move: { file: true, needs: "key" },
  },
  mcp_servers: {
    ...workspace,
    table: "workspace_mcp_servers",
    identity: "name",
    applies: "next_session",
    receipt: "create_workspace_mcp_server",
    move: { file: true, needs: "sign_in" },
  },
  api_connections: {
    scope: "workspace",
    change: "api_connection.manage",
    table: "api_connections",
    identity: "name",
    applies: "next_session",
    receipt: "create_api_connection",
    move: { file: true, needs: "key" },
  },
  egress: {
    ...workspace,
    table: "egress_bundles",
    identity: "address",
    applies: "next_call",
    receipt: "allow_egress_destination",
    move: { file: true },
  },
  skills: {
    ...workspace,
    table: "extension_bundles",
    identity: "name",
    applies: "next_session",
    receipt: "register_extension",
    move: { file: false, why: "has_files" },
  },
  skill_repositories: {
    ...workspace,
    table: "skill_repositories",
    identity: "repository",
    applies: "next_session",
    receipt: "register_skill_repository",
    move: { file: false, why: ["has_files", "this_installation"] },
  },
  achievement_categories: {
    ...achievements,
    table: "achievement_categories",
    identity: "name",
    receipt: "create_achievement_category",
  },
  achievement_types: {
    ...achievements,
    table: "achievement_types",
    identity: "name",
    receipt: "create_achievement_type",
  },
  achievement_rules: {
    ...achievements,
    table: "achievement_rules",
    identity: "id",
    receipt: "create_achievement_rule",
  },
  egress_certificates: {
    scope: "installation",
    change: "installation.settings.manage",
    table: "egress_cas",
    identity: "fingerprint",
    applies: "now",
    receipt: "rotate_egress_ca",
    move: { file: false, why: "secret" },
  },
});
