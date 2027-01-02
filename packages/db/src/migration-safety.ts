import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runsOutsideTransaction } from "./migrate.ts";
import {
  type JournalEntry,
  readBaseline,
  readJournal,
} from "./migration-journal.ts";

// Tables that grow with use. DDL that rewrites one, or scans it under a lock
// that blocks writes, stalls the API for as long as the table is large; a
// backfill of one inside the migration transaction holds its row locks to
// the end. Every table is here or in SMALL_TABLES.
export const GROWING_TABLES: readonly string[] = [
  "achievement_judgment_usage",
  "achievement_judgments",
  "agent_activation_events",
  "agent_handoffs",
  "agent_pushed_branches",
  "agent_releases",
  "agent_versions",
  "agent_waits",
  "agent_work_reads",
  "applied_deletion_records",
  "approval_checkpoint_voids",
  "approval_checkpoints",
  "approval_spends",
  "attempts",
  "audit_export_bundles",
  "audit_export_marks",
  "authz_decision_repeats",
  "authz_decisions",
  "budget_adjustments",
  "budget_reservations",
  "channel_contexts",
  "channel_summaries",
  "channel_summary_line_sources",
  "channel_summary_lines",
  "channel_summary_versions",
  "checkpoint_bundle_verdicts",
  "checkpoint_file_changes",
  "checkpoint_output_expiries",
  "checkpoint_output_objects",
  "checkpoint_outputs",
  "checkpoint_restore_check",
  "checkpoints",
  "code_channels",
  "control_intents",
  "conversation_calls",
  "conversation_engagements",
  "conversation_follow_ups",
  "conversation_hide_requests",
  "conversation_inputs",
  "conversation_judgments",
  "conversation_message_threads",
  "conversation_topic_summaries",
  "conversation_topic_summary_sources",
  "conversation_topics",
  "conversation_turn_channel_reads",
  "conversation_turn_permits",
  "conversation_turn_queue",
  "conversation_turn_repository_reads",
  "conversation_turn_sessions",
  "conversation_turns",
  "conversations",
  "deleted_sources",
  "edited_sources",
  "egress_accesses",
  "egress_denials",
  "egress_requests",
  "environment_build_files",
  "environment_build_packages",
  "events",
  "executions",
  "github_mention_reads",
  "github_mentions",
  "github_webhook_deliveries",
  "github_work",
  "github_workflow_dispatches",
  "handoff_lines",
  "handoff_messages",
  "handoff_wakes",
  "hidden_conversations",
  "hidden_sessions",
  "idempotency_keys",
  "inbound_events",
  "isolation_checks",
  "judgment_batches",
  "launch_plans",
  "look_around_channels",
  "mcp_account_asks",
  "mcp_connection_waits",
  "memory_documents",
  "memory_dropped_paths",
  "memory_folders",
  "memory_harvest_answers",
  "memory_harvest_refusals",
  "memory_index_lines",
  "memory_mounts",
  "memory_moves",
  "memory_revisions",
  "memory_secret_scans",
  "memory_unsaved_files",
  "message_files",
  "model_call_added_days",
  "model_call_archives",
  "model_call_day_hours",
  "model_call_day_places",
  "model_call_day_sums",
  "model_calls",
  "no_approver_notices",
  "package_alerts",
  "package_update_sessions",
  "package_versions",
  "pending_requests",
  "permission_grants",
  "person_routine_runs",
  "provider_usage",
  "pull_requests",
  "push_intents",
  "push_requests",
  "receipts",
  "repository_vulnerable_packages",
  "retired_catalog_mcp_notices",
  "routine_cards",
  "routine_proposals",
  "routine_runs",
  "session_achievements",
  "session_carried_turns",
  "session_cleanups",
  "session_commit_attributions",
  "session_continuations",
  "session_ending_notices",
  "session_endings",
  "session_event_archives",
  "session_file_origins",
  "session_forks",
  "session_links",
  "session_model_usage",
  "session_opened_files",
  "session_outcomes",
  "session_own_work",
  "session_package_notices",
  "session_package_versions",
  "session_posts",
  "session_pre_metering_cost",
  "session_progress_notes",
  "session_pushes",
  "session_repository_attachments",
  "session_repository_commands",
  "session_repository_pins",
  "session_sent_files",
  "session_share_targets",
  "session_shares",
  "session_signal_windows",
  "session_stops",
  "session_title_requests",
  "session_unread_files",
  "sessions",
  "slack_emoji_asks",
  "slack_finish_tells",
  "slack_held_files",
  "slack_inbound_events",
  "slack_member_notices",
  "slack_outbox",
  "slack_post_removals",
  "slack_post_authors",
  "slack_request_marks",
  "slack_thread_status",
  "system_notices",
  "task_proposal_skips",
  "task_proposal_sources",
  "task_proposals",
  "task_thread_mirrors",
  "thread_personal_sessions",
  "told_errors",
  "tool_call_audits",
  "tool_call_days",
  "tool_calls",
  "tool_descriptions",
  "turn_continuations",
  "turns",
  "web_addresses",
  "web_sessions",
  "web_task_drafts",
  "worker_credentials",
  "worker_launches",
];

// Tables that stay small enough for any DDL, by why they do. A table whose
// rows come with sessions, turns, calls or messages and stay is not one.
export const SMALL_TABLES: Readonly<Record<string, readonly string[]>> = {
  "one row, or one per fixed name": [
    "audit_export_backfills",
    "audit_export_start",
    "audit_export_status",
    "checkpoint_output_totals",
    "conversation_repository_read_tallies",
    "conversation_runtime_reports",
    "deletion_replay",
    "execution_seats",
    "github_webhook_settings",
    "installation_config",
    "login_settings",
    "monitoring_connections",
    "monitoring_metric_turns",
    "monitoring_signal_states",
    "neutral_field_progress",
    "fetched_file_list",
    "package_advisory_list",
    "scheduler_pass_totals",
    "session_cleanup_sweep",
    "settings_generation",
    "slack_settings",
    "storage_usage",
    "tool_call_progress",
    "tool_version_list",
    "worker_startup_totals",
  ],
  "counts summed per name, model, status or duration": [
    "provider_usage_totals",
    "tool_call_outcomes",
    "turn_failed_totals",
    "turn_settled_totals",
  ],
  "rows go once their work is done, or within about a day": [
    "achievement_judgment_exchanges",
    "auth_attempt_windows",
    "conversation_topic_sessions",
    "execution_queue_samples",
    "github_app_manifest_states",
    "github_installation_states",
    "installation_host_addresses",
    "mcp_token_revocations",
    "mention_thread_statuses",
    "pending_deletion_records",
    "provider_call_line",
    "provider_exchanges",
    "provider_line_outs",
    "push_follow_ups",
    "queue_messages",
    "setup_links",
    "slack_app_cleanups",
    "slack_install_states",
    "telemetry_sender_tokens",
    "unassigned_sessions",
    "web_read_grants",
  ],
  "one per person, their account, or their group": [
    "budget_accounts",
    "held_address_notices",
    "invites",
    "linked_accounts",
    "login_directory_people",
    "login_methods",
    "member_team_members",
    "member_teams",
    "memberships",
    "password_resets",
    "person_routines",
    "slack_account_states",
    "slack_people_kinds",
    "unlinked_members",
    "user_photos",
    "users",
    "view_marks",
  ],
  "one per agent, and what an owner sets on it": [
    "agent_admin_teams",
    "agent_admins",
    "agent_api_connections",
    "agent_budget_alerts",
    "agent_caller_limits",
    "agent_github_settings",
    "agent_identities",
    "agent_mcp_server_settings",
    "agent_routine_digests",
    "agent_team_changes",
    "agent_team_periods",
    "agent_usage",
    "agent_usage_targets",
    "agent_workspace_mcp_server_tools",
    "agent_workspace_mcp_servers",
    "agent_workspace_mcp_servers_off",
    "agents",
    "routines",
  ],
  "one per Slack install or channel": [
    "channel_introductions",
    "judgment_channel_tallies",
    "slack_app_questions",
    "slack_apps",
    "slack_channel_kind_checks",
    "slack_channel_lifecycle",
    "slack_channel_member_cache",
    "slack_config_tokens",
    "slack_installations",
    "slack_member_check_failures",
    "slack_outbox_rate_blocks",
    "slack_people_reads",
    "slack_uninstall_purges",
    "surface_bindings",
  ],
  "what owners registered or decided": [
    "achievement_categories",
    "achievement_rules",
    "achievement_types",
    "api_connection_fields",
    "api_connection_hosts",
    "api_connection_keys",
    "api_connections",
    "api_keys",
    "auto_mode_allow_rules",
    "budget_limits",
    "catalog_repositories",
    "catalog_repository_github_apps",
    "credential_bindings",
    "egress_allow_request_agents",
    "egress_allow_request_co_askers",
    "egress_allow_requests",
    "egress_bundle_entries",
    "egress_bundle_places",
    "egress_bundles",
    "egress_cas",
    "environment_builds",
    "extension_attachments",
    "extension_bundles",
    "github_apps",
    "github_installation_links",
    "github_installation_snapshots",
    "github_packages_settings",
    "github_workspace_settings",
    "key_custody",
    "login_directories",
    "login_providers",
    "look_around_marks",
    "memory_workspace_settings",
    "package_allowances",
    "provider_connections",
    "provider_refusals",
    "provider_throttles",
    "repository_configs",
    "repository_dependabot_alerts",
    "repository_docker_notices",
    "repository_environments",
    "repository_lockfiles",
    "retired_catalog_mcp",
    "secret_values",
    "skill_default_installs",
    "skill_git_sources",
    "skill_repositories",
    "skill_repository_skills",
    "workspace_mcp_connections",
    "workspace_mcp_server_icons",
    "workspace_mcp_servers",
    "workspace_permission_policies",
    "workspaces",
  ],
  "one per process or worker image": [
    "conversation_runtime_tokens",
    "egress_access_reporters",
    "installation_component_addresses",
    "lost_checkpoint_notices",
    "worker_image_packages",
    "worker_image_refusals",
  ],
  "one per GitHub App": ["github_webhook_mismatches"],
  "one per GitHub rate limit": ["outcome_refresh_quotas"],
};

const VOLATILE_DEFAULT =
  /\bDEFAULT\s+[^,;]*\b(gen_random_uuid|uuid_generate_v\d\w*|random|clock_timestamp|timeofday|nextval)\s*\(/i;
const ADDS_COLUMN =
  /\bADD (?:COLUMN )?(?:IF NOT EXISTS )?(?!(?:CONSTRAINT|FOREIGN|UNIQUE|PRIMARY|CHECK|EXCLUDE)\b)"?\w/i;
const FILLED_COLUMN = /\b(?:small|big)?serial\b|\bGENERATED\b/i;
const INLINE_INDEX_OR_KEY = /\b(?:UNIQUE|PRIMARY KEY|REFERENCES)\b/i;

function statementsOf(sql: string): string[] {
  return sql
    .split("--> statement-breakpoint")
    .map((chunk) =>
      chunk
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("--"))
        .map((line) => line.replace(/\s+--[^'"]*$/, ""))
        .join("\n")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((statement) => statement.length > 0);
}

const name = `"?([a-z_0-9]+)"?`;
const qualified = String.raw`(?:"?public"?\.)?${name}`;
const INSERT_WITHOUT_COLUMNS = new RegExp(
  String.raw`\b(?:INSERT INTO) ${qualified}(?: AS "?\w+"?)? ?(?:OVERRIDING \w+ VALUE )?\(? ?(?:SELECT|VALUES|WITH|TABLE)\b`,
  "i",
);

/**
 * Why a statement of a no-transaction migration fails when it runs a second
 * time: such a migration that stops part way runs again from its first
 * statement. `undone` holds the names a DROP ... IF EXISTS before it took
 * away. A DO block and a data statement are not read.
 */
function rerunProblems(statement: string, undone: Set<string>): string[] {
  for (const drop of statement.matchAll(
    new RegExp(
      `\\bDROP (?:CONSTRAINT|INDEX(?: CONCURRENTLY)?|TRIGGER) IF EXISTS ${qualified}`,
      "gi",
    ),
  )) {
    if (drop[1]) undone.add(drop[1]);
  }
  if (
    /^(?:DO|INSERT|UPDATE|DELETE|SELECT|WITH|COMMENT|GRANT|REVOKE)\b/i.test(
      statement,
    )
  ) {
    return [];
  }
  const problems: string[] = [];
  if (/^CREATE TABLE (?!IF NOT EXISTS)/i.test(statement)) {
    problems.push("CREATE TABLE needs IF NOT EXISTS");
  }
  // A concurrent build has its own rule below: IF NOT EXISTS would keep an
  // invalid index a failed build left, so only a drop first will do.
  const index = statement.match(
    new RegExp(`^CREATE (?:UNIQUE )?INDEX (IF NOT EXISTS )?${name}`, "i"),
  );
  if (
    index?.[2] &&
    !index[1] &&
    !/^(?:on|concurrently)$/i.test(index[2]) &&
    !undone.has(index[2])
  ) {
    problems.push(
      `index ${index[2]} needs IF NOT EXISTS, or DROP INDEX IF EXISTS before it`,
    );
  }
  if (/^CREATE (?:FUNCTION|VIEW)\b/i.test(statement)) {
    problems.push("CREATE FUNCTION and CREATE VIEW need OR REPLACE");
  }
  const trigger = statement.match(
    new RegExp(`^CREATE (?:CONSTRAINT )?TRIGGER ${name}`, "i"),
  );
  if (trigger?.[1] && !undone.has(trigger[1])) {
    problems.push(
      `trigger ${trigger[1]} needs DROP TRIGGER IF EXISTS before it`,
    );
  }
  if (
    /^CREATE (?:SEQUENCE|SCHEMA|EXTENSION) (?!IF NOT EXISTS)/i.test(statement)
  ) {
    problems.push("CREATE SEQUENCE, SCHEMA and EXTENSION need IF NOT EXISTS");
  }
  if (/^CREATE TYPE\b/i.test(statement)) {
    problems.push(
      "CREATE TYPE has no IF NOT EXISTS; create it in a DO block that checks pg_type",
    );
  }
  if (/^ALTER TYPE\b.*\bADD VALUE (?!IF NOT EXISTS)/i.test(statement)) {
    problems.push("ALTER TYPE ... ADD VALUE needs IF NOT EXISTS");
  }
  if (
    /^DROP (?:TABLE|INDEX|TYPE|FUNCTION|TRIGGER|VIEW|SEQUENCE)\b(?! (?:CONCURRENTLY )?IF EXISTS)/i.test(
      statement,
    )
  ) {
    problems.push("DROP needs IF EXISTS");
  }
  if (/^ALTER TABLE\b/i.test(statement)) {
    for (const add of statement.matchAll(
      /\bADD (?:COLUMN )?(IF NOT EXISTS )?(?!(?:CONSTRAINT|FOREIGN|UNIQUE|PRIMARY|CHECK|EXCLUDE)\b)"?(\w+)/gi,
    )) {
      if (!add[1])
        problems.push(`column ${add[2]} needs ADD COLUMN IF NOT EXISTS`);
    }
    for (const add of statement.matchAll(
      new RegExp(`\\bADD CONSTRAINT ${name}`, "gi"),
    )) {
      if (add[1] && !undone.has(add[1])) {
        problems.push(
          `constraint ${add[1]} needs DROP CONSTRAINT IF EXISTS before it`,
        );
      }
    }
    if (
      /\bADD (?:FOREIGN KEY|CHECK|UNIQUE|PRIMARY KEY|EXCLUDE)\b/i.test(
        statement,
      )
    ) {
      problems.push(
        "a constraint needs a name, so a second run can drop it first",
      );
    }
    if (/\bDROP (?:COLUMN |CONSTRAINT )(?!IF EXISTS)/i.test(statement)) {
      problems.push("DROP COLUMN and DROP CONSTRAINT need IF EXISTS");
    }
    if (/\bRENAME\b/i.test(statement)) {
      problems.push(
        "a rename fails once done; do it in a DO block that checks the name",
      );
    }
  }
  return problems;
}

/** The migrations that run on tables with rows in them. */
function afterBaseline(folder: string): JournalEntry[] {
  const { tag } = readBaseline(folder);
  return readJournal(folder).filter((entry) => entry.tag !== tag);
}

/** Every rule a migration after the baseline breaks; empty when all hold. */
export function migrationSafetyProblems(folder: string): string[] {
  const growing = new Set(GROWING_TABLES);
  const problems: string[] = [];
  for (const entry of afterBaseline(folder)) {
    const file = `${entry.tag}.sql`;
    const raw = readFileSync(join(folder, file), "utf8");
    const outside = runsOutsideTransaction(
      raw.split("--> statement-breakpoint"),
    );
    const created = new Set<string>();
    const dropped = new Set<string>();
    const addedNotValid = new Set<string>();
    const undone = new Set<string>();
    const existingGrowing = (table: string) =>
      growing.has(table) && !created.has(table);
    for (const statement of statementsOf(raw)) {
      // Every check reads one statement from its start, and a no-transaction
      // migration sent as one query string runs in an implicit transaction.
      const bare = statement.replace(/'(?:[^']|'')*'/g, "''");
      if (!/\$\w*\$/.test(bare) && /;\s*\S/.test(bare)) {
        problems.push(
          `${file}: more than one statement between breakpoints; put "--> statement-breakpoint" after each`,
        );
      }
      if (outside) {
        for (const problem of rerunProblems(bare, undone)) {
          problems.push(
            `${file}: ${problem} to run again after a failure part way`,
          );
        }
      }
      // Two branches may add a column to one table, and which comes first then
      // depends on the order a database ran them in.
      const byPosition = bare.match(INSERT_WITHOUT_COLUMNS);
      if (byPosition?.[1]) {
        problems.push(
          `${file}: the INSERT of ${byPosition[1]} rows goes by the order of the columns, which can differ between databases; name them`,
        );
      }
      const createTable = statement.match(
        new RegExp(`^CREATE TABLE (?:IF NOT EXISTS )?${qualified}`, "i"),
      );
      if (createTable?.[1]) {
        created.add(createTable[1]);
        continue;
      }
      if (/\bCONCURRENTLY\b/i.test(statement) && !outside) {
        problems.push(
          `${file}: CONCURRENTLY needs the migration's first line to be "-- migrate:no-transaction"`,
        );
      }
      const dropIndex = statement.match(
        new RegExp(`^DROP INDEX CONCURRENTLY IF EXISTS ${qualified}`, "i"),
      );
      if (dropIndex?.[1]) {
        dropped.add(dropIndex[1]);
      }
      const index = statement.match(
        new RegExp(
          `^CREATE (?:UNIQUE )?INDEX (CONCURRENTLY )?(?:IF NOT EXISTS )?(?:${name} )?ON (?:ONLY )?${qualified}`,
          "i",
        ),
      );
      if (index?.[3]) {
        const [, concurrently, indexName, table] = index;
        if (existingGrowing(table) && !concurrently) {
          problems.push(
            `${file}: index ${indexName ?? "(unnamed)"} on ${table} must be built CONCURRENTLY in a no-transaction migration`,
          );
        }
        if (concurrently && !indexName) {
          problems.push(
            `${file}: CREATE INDEX CONCURRENTLY on ${table} needs a name, so a failed build can be dropped before the next try`,
          );
        } else if (concurrently && indexName && !dropped.has(indexName)) {
          // A failed concurrent build leaves an INVALID index that IF NOT
          // EXISTS would then keep for good.
          problems.push(
            `${file}: CREATE INDEX CONCURRENTLY ${indexName} needs DROP INDEX CONCURRENTLY IF EXISTS ${indexName} before it`,
          );
        }
      }
      const alter = statement.match(
        new RegExp(
          `^ALTER TABLE (?:ONLY )?(?:IF EXISTS )?${qualified} (.*)$`,
          "i",
        ),
      );
      // An api started before the migration has statements on the table parsed
      // for its open connections, and PostgreSQL refuses one whose result changed.
      if (
        alter?.[1] &&
        !created.has(alter[1]) &&
        /\bALTER COLUMN \S+ (SET DATA )?TYPE\b/i.test(alter[2] ?? "")
      ) {
        problems.push(
          `${file}: changing a column type rewrites ${alter[1]} under an exclusive lock, and fails requests of the servers still running; add a new column`,
        );
      }
      if (alter?.[1] && alter[2] !== undefined && existingGrowing(alter[1])) {
        const [, table, action] = alter;
        const addsColumn = ADDS_COLUMN.test(action);
        // A quoted column may be named "generated" or "references".
        const unquoted = action.replace(/"[^"]*"/g, '""');
        if (addsColumn && VOLATILE_DEFAULT.test(action)) {
          problems.push(
            `${file}: a volatile DEFAULT on a new column rewrites ${table}; add the column without it and backfill in batches`,
          );
        }
        if (addsColumn && FILLED_COLUMN.test(unquoted)) {
          problems.push(
            `${file}: a serial, identity or generated column rewrites ${table}; add a plain column and fill it in batches`,
          );
        } else if (
          addsColumn &&
          /\bNOT NULL\b/i.test(action) &&
          !/\bDEFAULT\b/i.test(action)
        ) {
          problems.push(
            `${file}: a NOT NULL column without a DEFAULT fails on a non-empty ${table}`,
          );
        }
        if (addsColumn && INLINE_INDEX_OR_KEY.test(unquoted)) {
          problems.push(
            `${file}: a UNIQUE, PRIMARY KEY or REFERENCES clause on a new column locks ${table} while it builds or checks; add the column, then the index or constraint the safe way`,
          );
        }
        if (/\bSET NOT NULL\b/i.test(action)) {
          problems.push(
            `${file}: SET NOT NULL scans ${table} under an exclusive lock; VALIDATE a CHECK (... IS NOT NULL) NOT VALID in an earlier migration first`,
          );
        }
        const notValid = action.match(
          new RegExp(`\\bADD CONSTRAINT ${name} .*\\bNOT VALID\\b`, "i"),
        );
        if (notValid?.[1]) {
          addedNotValid.add(notValid[1]);
        }
        const validate = action.match(
          new RegExp(`\\bVALIDATE CONSTRAINT ${name}`, "i"),
        );
        if (!outside && validate?.[1] && addedNotValid.has(validate[1])) {
          problems.push(
            `${file}: VALIDATE CONSTRAINT ${validate[1]} runs under the lock its ADD took; validate it in a later migration`,
          );
        }
        if (
          /\bADD (?:CONSTRAINT \S+ )?(FOREIGN KEY|CHECK)\b/i.test(action) &&
          !/\bNOT VALID\b/i.test(action)
        ) {
          problems.push(
            // VALIDATE in the same transaction as the ADD still runs under
            // the ADD's exclusive lock, so it goes in a migration of its own.
            `${file}: a new constraint on ${table} scans it under a lock that blocks writes; add it NOT VALID and VALIDATE CONSTRAINT in a later migration`,
          );
        }
        if (
          /\bADD (?:CONSTRAINT \S+ )?(UNIQUE|PRIMARY KEY)\b/i.test(action) &&
          !/\bUSING INDEX\b/i.test(action)
        ) {
          problems.push(
            `${file}: a new UNIQUE or PRIMARY KEY constraint builds its index on ${table} under an exclusive lock; build the index CONCURRENTLY and add the constraint USING INDEX`,
          );
        }
      }
      const update = statement.match(
        new RegExp(
          `^(?:WITH\\b.*?\\)\\s*)?(UPDATE|DELETE FROM) (?:ONLY )?${qualified}`,
          "i",
        ),
      );
      if (update?.[1] && update[2] && existingGrowing(update[2])) {
        problems.push(
          `${file}: ${update[1].toUpperCase()} on ${update[2]} inside the migration holds its row locks until the whole migration commits; backfill in batches outside it`,
        );
      }
    }
  }
  return problems;
}

// The support window is the current release and the one before it, and a
// release preparation merged before its tag still ships what follows: with
// the newest heading being the release under way, its predecessor's
// control-host still runs on the new schema during the rollout. So the last
// release that used what a migration drops must have two releases after it.
const RELEASES_AFTER_LAST_USE = 2;

const CONTRACT_MARKER =
  /^--\s*contract:\s*(\S+)\s+last used by\s+(v\d+\.\d+\.\d+)\s*$/gm;

type Token = {
  kind: "word" | "quoted" | "string" | "body" | "punct";
  text: string;
};

// Words lowercased, quoted identifiers as written, comments dropped, and a
// dollar-quoted body kept whole so the DDL inside it is read on its own.
function tokenize(sql: string): Token[] {
  const out: Token[] = [];
  let at = 0;
  while (at < sql.length) {
    const char = sql[at] ?? "";
    if (/\s/.test(char)) {
      at++;
      continue;
    }
    if (sql.startsWith("--", at)) {
      const end = sql.indexOf("\n", at);
      at = end === -1 ? sql.length : end + 1;
      continue;
    }
    if (sql.startsWith("/*", at)) {
      // PostgreSQL block comments nest.
      let depth = 0;
      do {
        if (sql.startsWith("/*", at)) {
          depth++;
          at += 2;
        } else if (sql.startsWith("*/", at)) {
          depth--;
          at += 2;
        } else {
          at++;
        }
      } while (depth > 0 && at < sql.length);
      continue;
    }
    if (char === '"' || char === "'") {
      // E'...' takes backslash escapes; its E was read as a word just before.
      const previous = out.at(-1);
      const escapes =
        char === "'" &&
        previous?.kind === "word" &&
        previous.text === "e" &&
        /[eE]/.test(sql[at - 1] ?? "");
      if (escapes) {
        out.pop();
      }
      let text = "";
      at++;
      while (at < sql.length) {
        const next = sql[at] ?? "";
        if (escapes && next === "\\") {
          text += sql[at + 1] ?? "";
          at += 2;
        } else if (next === char && sql[at + 1] === char) {
          text += char;
          at += 2;
        } else if (next === char) {
          at++;
          break;
        } else {
          text += next;
          at++;
        }
      }
      out.push({ kind: char === '"' ? "quoted" : "string", text });
      continue;
    }
    const dollar = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(
      sql.slice(at, at + 64),
    );
    if (dollar) {
      const tag = dollar[0];
      const end = sql.indexOf(tag, at + tag.length);
      out.push({
        kind: "body",
        text: sql.slice(at + tag.length, end === -1 ? sql.length : end),
      });
      at = end === -1 ? sql.length : end + tag.length;
      continue;
    }
    const word = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(sql.slice(at, at + 128));
    if (word) {
      out.push({ kind: "word", text: word[0].toLowerCase() });
      at += word[0].length;
      continue;
    }
    out.push({ kind: "punct", text: char });
    at++;
  }
  return out;
}

// Splits at a separator outside parentheses.
function splitAt(tokens: Token[], separator: string): Token[][] {
  const parts: Token[][] = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (token.kind === "punct") {
      if (token.text === "(") {
        depth++;
      } else if (token.text === ")") {
        depth--;
      } else if (token.text === separator && depth === 0) {
        parts.push([]);
        continue;
      }
    }
    parts.at(-1)?.push(token);
  }
  return parts.filter((part) => part.length > 0);
}

const isWord = (token: Token | undefined, ...words: string[]) =>
  token?.kind === "word" && words.includes(token.text);
const isIdentifier = (token: Token | undefined) =>
  token?.kind === "word" || token?.kind === "quoted";
const isPunct = (token: Token | undefined, text: string) =>
  token?.kind === "punct" && token.text === text;

// The index past `words` when they all follow `at`, else `at`.
function past(tokens: Token[], at: number, ...words: string[]): number {
  return words.every((word, offset) => isWord(tokens[at + offset], word))
    ? at + words.length
    : at;
}

type Name = { name: string; schema: string | undefined; next: number };

// A name, schema-qualified or not, and the index after it.
function nameAt(tokens: Token[], at: number): Name | undefined {
  let next = at;
  const parts: string[] = [];
  while (isIdentifier(tokens[next])) {
    parts.push(tokens[next]?.text ?? "");
    next++;
    if (!isPunct(tokens[next], ".")) {
      break;
    }
    next++;
  }
  const name = parts.at(-1);
  return name === undefined ? undefined : { name, schema: parts.at(-2), next };
}

// A table's key: a pair, since a quoted name may itself hold a dot.
const tableKey = (schema: string, name: string) =>
  JSON.stringify([schema, name]);

// The key of the table this migration made that a name reaches, if any. An
// unqualified name reaches a temporary table first, then public.
function madeHere(created: Set<string>, table: Name): string | undefined {
  const reached =
    table.schema === undefined
      ? [tableKey("pg_temp", table.name), tableKey("public", table.name)]
      : [tableKey(table.schema, table.name)];
  return reached.find((key) => created.has(key));
}

type Removal = { target: string; how: string } | { refused: string };

// Tables and columns the statements drop, rename or move away. What this
// cannot follow (a whole schema, SQL assembled in a string) is refused. A
// procedural body (DO, a function) is read like the file, but what it
// creates may never run, so it exempts nothing.
function removals(
  tokens: Token[],
  created: Set<string>,
  inBody: boolean,
): Removal[] {
  const out: Removal[] = [];
  for (const whole of splitAt(tokens, ";")) {
    // DO and CREATE FUNCTION may also carry their body as a quoted string.
    const procedural =
      isWord(whole[0], "do") ||
      (isWord(whole[0], "create") &&
        whole.some((token) => isWord(token, "function", "procedure")));
    for (const token of whole) {
      if (
        token.kind === "body" ||
        (procedural && !inBody && token.kind === "string")
      ) {
        out.push(...removals(tokenize(token.text), created, true));
      } else if (
        inBody &&
        token.kind === "string" &&
        /\b(drop|rename|set\s+schema)\b/i.test(token.text)
      ) {
        out.push({
          refused: `SQL built in a string may drop or rename (${JSON.stringify(token.text.slice(0, 60))}); write it as a plain statement`,
        });
      }
    }
    // In a procedural body a statement may follow BEGIN, THEN, LOOP and such.
    const statement = inBody
      ? whole.slice(
          Math.max(
            0,
            whole.findIndex((token) =>
              isWord(token, "create", "drop", "alter"),
            ),
          ),
        )
      : whole;
    const [first, second] = statement;
    if (isWord(first, "create")) {
      let at = isWord(statement[1], "global", "local") ? 2 : 1;
      const temporary = isWord(statement[at], "temp", "temporary");
      if (temporary || isWord(statement[at], "unlogged")) {
        at++;
      }
      if (!isWord(statement[at], "table")) {
        continue;
      }
      const unless = past(statement, at + 1, "if", "not", "exists");
      const table = nameAt(statement, unless);
      // IF NOT EXISTS may name a table the database already has.
      if (table && !inBody && (temporary || unless === at + 1)) {
        created.add(
          tableKey(
            table.schema ?? (temporary ? "pg_temp" : "public"),
            table.name,
          ),
        );
      }
    } else if (isWord(first, "drop") && isWord(second, "schema")) {
      out.push({
        refused:
          "DROP SCHEMA drops every table in it; drop each table on its own",
      });
    } else if (isWord(first, "drop") && isWord(second, "table")) {
      let at = past(statement, 2, "if", "exists");
      for (
        let table = nameAt(statement, at);
        table;
        table = nameAt(statement, at)
      ) {
        // Once dropped, the same name reaches whatever it hid.
        const made = madeHere(created, table);
        if (made === undefined) {
          out.push({ target: table.name, how: "DROP TABLE" });
        } else {
          created.delete(made);
        }
        if (!isPunct(statement[table.next], ",")) {
          break;
        }
        at = table.next + 1;
      }
    } else if (isWord(first, "alter") && isWord(second, "table")) {
      const table = nameAt(
        statement,
        past(statement, past(statement, 2, "if", "exists"), "only"),
      );
      if (!table) {
        continue;
      }
      const rest = statement.slice(table.next);
      if (isPunct(rest[0], "*")) {
        rest.shift();
      }
      const made = madeHere(created, table);
      if (made !== undefined) {
        // A table this migration made keeps its exemption under the name
        // or schema it moves to, and its old name reaches what it hid.
        let [schema = "public", name = table.name] = JSON.parse(
          made,
        ) as string[];
        for (const action of splitAt(rest, ",")) {
          if (isWord(action[0], "rename") && isWord(action[1], "to")) {
            name = nameAt(action, 2)?.name ?? name;
          } else if (isWord(action[0], "set") && isWord(action[1], "schema")) {
            schema = nameAt(action, 2)?.name ?? schema;
          }
        }
        created.delete(made);
        created.add(tableKey(schema, name));
        continue;
      }
      for (const action of splitAt(rest, ",")) {
        const [verb, object] = action;
        // DROP DEFAULT, NOT NULL and the like belong to ALTER COLUMN, and
        // keep the data like DROP CONSTRAINT and RENAME CONSTRAINT do.
        if (isWord(verb, "drop") && !isWord(object, "constraint")) {
          const column =
            action[past(action, past(action, 1, "column"), "if", "exists")];
          if (isIdentifier(column)) {
            out.push({
              target: `${table.name}.${column?.text}`,
              how: "DROP COLUMN",
            });
          }
        } else if (isWord(verb, "rename") && isWord(object, "to")) {
          out.push({ target: table.name, how: "RENAME TO" });
        } else if (isWord(verb, "rename") && !isWord(object, "constraint")) {
          const column = action[past(action, 1, "column")];
          if (isIdentifier(column)) {
            out.push({
              target: `${table.name}.${column?.text}`,
              how: "RENAME COLUMN",
            });
          }
        } else if (isWord(verb, "set") && isWord(object, "schema")) {
          out.push({ target: table.name, how: "SET SCHEMA" });
        }
      }
    }
  }
  return out;
}

/** Release headings of CHANGELOG.md, newest first. */
export function changelogReleases(
  changelog = join(import.meta.dir, "../../../CHANGELOG.md"),
): string[] {
  return [
    ...readFileSync(changelog, "utf8").matchAll(/^## (v\d+\.\d+\.\d+)$/gm),
  ]
    .map((match) => match[1])
    .filter((release): release is string => release !== undefined);
}

/**
 * A table or column a migration drops or renames must be unused by every
 * release still in the support window, so old code reading it keeps working.
 * The migration names
 * the last release that used it in a `-- contract: <table>[.<column>] last
 * used by vX.Y.Z` line; that release needs RELEASES_AFTER_LAST_USE newer
 * ones in CHANGELOG.md.
 */
export function contractProblems(
  folder: string,
  releases = changelogReleases(),
): string[] {
  const problems: string[] = [];
  for (const entry of afterBaseline(folder)) {
    const file = `${entry.tag}.sql`;
    const raw = readFileSync(join(folder, file), "utf8");
    const lastUse = new Map(
      [...raw.matchAll(CONTRACT_MARKER)].map(([, target, release]) => [
        target,
        release,
      ]),
    );
    for (const removal of removals(tokenize(raw), new Set(), false)) {
      if ("refused" in removal) {
        problems.push(`${file}: ${removal.refused}`);
        continue;
      }
      const { target, how } = removal;
      const release = lastUse.get(target);
      if (release === undefined) {
        problems.push(
          `${file}: ${how} ${target} while a release in the support window may still use it; ` +
            `name the last release that did with "-- contract: ${target} last used by vX.Y.Z"`,
        );
        continue;
      }
      const newer = releases.indexOf(release);
      if (newer === -1) {
        problems.push(
          `${file}: ${target} names ${release}, which is no release heading in CHANGELOG.md`,
        );
      } else if (newer < RELEASES_AFTER_LAST_USE) {
        problems.push(
          `${file}: ${how} ${target} needs ${RELEASES_AFTER_LAST_USE} releases after ${release}, its last user; CHANGELOG.md has ${newer}`,
        );
      }
    }
  }
  return problems;
}
