import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Queryable } from "./release-data.ts";
import type { UPGRADE_GUIDES } from "./way-back.ts";

/** The migration that drops what no release has used for two releases. */
export const UNUSED_GO = "20261231104153_unused_tables_and_columns_go";

/** The tables it drops, rows and all. */
export const DROPPED_TABLES = [
  "agent_pull_request_settings",
  "bootstrap_token_uses",
  "judgment_buffer_overflows",
  "memory_candidate_releases",
  "memory_candidates",
  "memory_derivations",
  "memory_promotions",
  "memory_tombstones",
  "slack_thread_bot_turns",
  "workers",
] as const;

/** Where the guide looks for a value someone may want to keep. */
export const KEPT_PLACES = [
  "agent_pull_request_settings",
  "agent_releases.note",
  "agents.auto_model_migration",
  "github_workspace_settings.pull_request",
  "login_settings",
  "memory_candidate_releases",
  "memory_candidates",
  "memory_derivations",
  "memory_promotions",
  "memory_tombstones",
  "provider_connections.model_families",
];

const hex = (bytes: number) => randomBytes(bytes).toString("hex");

/**
 * Gives every table and column {@link UNUSED_GO} drops a value, in a database
 * of v0.6.21 that holds a release's rows (release-data.json), and one to the
 * audit columns and the start repository it leaves. Needs a superuser: the
 * rows these name are not what is under test.
 */
export async function fillUnusedValues(db: Queryable): Promise<void> {
  await db.query("SET session_replication_role = replica");
  try {
    for (const statement of [
      `INSERT INTO agent_pull_request_settings (agent_id, workspace_id, formatting, template, template_name)
         SELECT id, workspace_id, 'on', 'our template', 'ours' FROM agents LIMIT 1`,
      "INSERT INTO bootstrap_token_uses (token_hash) VALUES (sha256('used'::bytea))",
      `INSERT INTO judgment_buffer_overflows
         SELECT workspace_id, id, 'T1', 'C1', 3, now() FROM agents LIMIT 1`,
      `INSERT INTO memory_candidates (document_id, workspace_id, releaser_user_id, expires_at)
         SELECT gen_random_uuid(), id, gen_random_uuid(), now() FROM workspaces`,
      `INSERT INTO memory_candidate_releases (document_id, user_id, released_body_sha256)
         VALUES (gen_random_uuid(), gen_random_uuid(), '${hex(32)}')`,
      `INSERT INTO memory_derivations (workspace_id, document_id, derives_from_id)
         SELECT id, gen_random_uuid(), gen_random_uuid() FROM workspaces`,
      `INSERT INTO memory_promotions (id, workspace_id, target_document_id, target_revision, target_scope,
           released_body_sha256, released_by, released_at, adopted_by)
         SELECT gen_random_uuid(), id, gen_random_uuid(), 1, 'workspace', '${hex(32)}',
           gen_random_uuid(), now(), gen_random_uuid() FROM workspaces`,
      `INSERT INTO memory_tombstones (document_id, workspace_id, kind)
         SELECT gen_random_uuid(), id, 'normal' FROM workspaces`,
      `INSERT INTO slack_thread_bot_turns (workspace_id, team_id, channel_id, thread_ts, counted_turns)
         SELECT id, 'T1', 'C1', '1.0', '{one,two}' FROM workspaces`,
      "INSERT INTO workers (pod_id, lease_expires_at) VALUES ('old-worker', now())",
      `INSERT INTO agent_github_settings (agent_id, workspace_id, repositories, push_approval, features, actions_allow, start_repository_id)
         SELECT id, workspace_id, '["acme/api"]', true, '{}', '[]', 'acme/api' FROM agents LIMIT 1`,
      "UPDATE agent_releases SET note = 'before the spring launch'",
      `UPDATE agents SET auto_model_migration = false, model_migration_failed_revision = 1,
         model_migration_failure = 'no newer model', model_migration_failed_at = now()
         WHERE id = (SELECT id FROM agents ORDER BY id LIMIT 1)`,
      `INSERT INTO github_workspace_settings (workspace_id, ceiling, pull_request, pull_request_revision)
         SELECT id, '{}', '{"formatting":"on"}', 4 FROM workspaces`,
      "UPDATE login_settings SET operator_key_max_days = 30, org_admin_key_max_days = 7, personal_key_max_days = 200, agent_key_max_days = 100",
      `INSERT INTO api_keys (id, key_hash, owner_id, kind, expires_at) VALUES
         (gen_random_uuid(), sha256('soon'::bytea), 'operator', 'operator', now() + interval '300 days'),
         (gen_random_uuid(), sha256('never'::bytea), 'operator', 'operator', NULL)`,
      `INSERT INTO provider_connections (id, definition, credential_source, origin, model_families, auto_mode)
         VALUES ('old-connection', '{"auth":{"stored":true}}', 'stored', 'console', '{"model-a":"family-a"}', 'supported')`,
      `INSERT INTO provider_usage (exchange_id, session_id, attempt_id, model, input_tokens, output_tokens,
           cache_creation_input_tokens, cache_creation_1h_input_tokens, cache_read_input_tokens,
           estimated, cost_usd, priced_by, first_header_ms)
         SELECT 'old-exchange', id, 'attempt', 'model-a', 1, 2, 3, 4, 5, false, 1.25, 'table', 700 FROM sessions LIMIT 1`,
      `INSERT INTO session_event_archives (session_id, from_id, through_id, object_key, version_id, sha256,
           event_count, bytes, last_created_at, last_occurred_at, activity, activity_through)
         SELECT id, 1, 2, 'archive', 'v1', '${hex(32)}', 2, 10, now(), now(), '{"tool_count":9}', 2 FROM sessions LIMIT 1`,
      `INSERT INTO session_links (id, workspace_id, owner_id, installation_id, surface_binding_id, surface_ref,
           channel_id, thread_id, opened_by_ts, agent_id, release_id, visibility, report_mode)
         SELECT gen_random_uuid(), workspace_id, 'owner', gen_random_uuid(), gen_random_uuid(), 'T1:C1:1',
           'C1', '1', '1', id, 'r1', 'summary', 'none' FROM agents LIMIT 1`,
      `INSERT INTO authz_decisions (id, owner_id, workspace_id, surface, action, resource_kind, outcome, reason_code,
           policy_version, request_id, access_axis, session_id, via, granted, rule_mode, access_policy_revision,
           rule_id, rule_position, team_snapshot)
         SELECT gen_random_uuid(), 'owner', id, '{}', 'read', 'session', 'allow', 'ok', 'v1', 'request-1',
           'team', gen_random_uuid(), '{"by":"team"}', '["read"]', 'enforce', 3, gen_random_uuid(), 2, '[]'
         FROM workspaces`,
    ]) {
      await db.query(statement);
    }
  } finally {
    await db.query("SET session_replication_role = DEFAULT");
  }
}

// A release moves the steps from the first folder into the second's page.
const GUIDE_FOLDERS = [
  "apps/docs/content/upgrade.d/94S-4216",
  "apps/docs/content/docs/run-server/self-hosting",
];

/**
 * The three statements the guide gives an operator before this upgrade, word
 * for word: what is tested is what they run.
 */
export function keptValuesSql(guide: (typeof UPGRADE_GUIDES)[number]): {
  count: string;
  takeOut: string;
  findOwn: string;
} {
  const path = GUIDE_FOLDERS.map((folder) =>
    join(import.meta.dir, "../../../..", folder, guide),
  ).find((at) => existsSync(at));
  if (!path) throw new Error(`no ${guide}`);
  const blocks = [
    ...readFileSync(path, "utf8").matchAll(/```sql\n([\s\S]*?)\n```/g),
  ].flatMap(([, sql = ""]) =>
    sql.includes("agent_pull_request_settings") ? [sql] : [],
  );
  const [count, takeOut, findOwn] = blocks;
  if (!count || !takeOut || !findOwn || blocks.length > 3) {
    throw new Error("a count, a way out and a search are expected");
  }
  return { count, takeOut, findOwn };
}

/**
 * What an operator may have built on what goes, in the order the upgrade
 * stops at it, and how the guide's search shows it.
 */
export const OWN_OBJECTS = [
  {
    make: "CREATE TABLE our_pods (pod text REFERENCES workers (pod_id))",
    drop: "DROP TABLE our_pods",
    shown: [
      "constraint our_pods_pod_fkey on table our_pods",
      "column pod_id of table workers",
    ],
  },
  {
    make: "CREATE FUNCTION our_pod(w workers) RETURNS text LANGUAGE sql AS 'SELECT w.pod_id'",
    drop: "DROP FUNCTION our_pod(workers)",
    shown: ["function our_pod(workers)", "type workers"],
  },
  {
    make: "CREATE FUNCTION our_count(w workers[]) RETURNS int LANGUAGE sql AS 'SELECT cardinality(w)'",
    drop: "DROP FUNCTION our_count(workers[])",
    shown: ["function our_count(workers[])", "type workers[]"],
  },
  {
    make: `CREATE FUNCTION our_watch() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';
      CREATE TRIGGER our_note_watch BEFORE UPDATE OF note ON agent_releases
        FOR EACH ROW EXECUTE FUNCTION our_watch()`,
    drop: "DROP FUNCTION our_watch() CASCADE",
    shown: [
      "trigger our_note_watch on table agent_releases",
      "column note of table agent_releases",
    ],
  },
  {
    make: "CREATE VIEW our_notes AS SELECT id, note FROM agent_releases",
    drop: "DROP VIEW our_notes",
    shown: [
      "rule _RETURN on view our_notes",
      "column note of table agent_releases",
    ],
  },
] as const;

/**
 * An operator's own things that do not stop the upgrade, so are not shown: an
 * index and a CHECK go with their column, a function's body is only text, and
 * a view on what stays is not touched.
 */
export const OWN_UNTOUCHED = `
  CREATE INDEX our_note_index ON agent_releases (note) WHERE note IS NOT NULL;
  ALTER TABLE agent_releases ADD CONSTRAINT our_note_check CHECK (length(note) < 1000);
  CREATE FUNCTION our_total() RETURNS bigint LANGUAGE sql AS 'SELECT count(*) FROM workers';
  CREATE VIEW our_agents AS SELECT id, name FROM agents`;
