-- The rows make-release-dump.ts adds to a database the release migrated, as
-- that release's schema takes them: one workspace with a person, an agent
-- and its release, and sessions in the states later migrations rewrite
-- (every session_status), each with turns, events, a
-- receipt, a queued message and a checkpoint. Foreign keys and triggers are
-- off while it runs. Ids and secrets are made here, at run time.

CREATE TEMP TABLE seed_ids AS
SELECT gen_random_uuid() AS workspace,
       gen_random_uuid() AS person,
       gen_random_uuid() AS agent,
       gen_random_uuid() AS team,
       gen_random_uuid() AS version,
       'release-' || gen_random_uuid()::text AS release;

INSERT INTO workspaces (id, slug, name)
SELECT workspace, 'seeded', 'Seeded workspace' FROM seed_ids;

INSERT INTO users (id, email, display_name)
SELECT person, 'person@example.invalid', 'Seeded person' FROM seed_ids;

INSERT INTO member_teams (id, workspace_id, name)
SELECT team, workspace, 'Seeded team' FROM seed_ids;

INSERT INTO agents (id, workspace_id, slug, name, managing_team_id)
SELECT agent, workspace, 'seeded-agent', 'Seeded agent', team FROM seed_ids;

INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
  runtime_config_snapshot, effective_tools, runtime_spec, spec_source,
  spec_source_digest, spec_digest, connection_id)
SELECT release, agent, version, repeat('a', 64), '{}'::jsonb, '[]'::jsonb,
  '{}'::jsonb, '{}'::jsonb, repeat('b', 64), repeat('c', 64), 'seeded-connection'
FROM seed_ids;

INSERT INTO api_keys (id, key_hash, owner_id, kind, created_by_user_id,
  workspace_id)
SELECT gen_random_uuid(), sha256(gen_random_uuid()::text::bytea),
  person::text, 'personal', person, workspace
FROM seed_ids;

CREATE TEMP TABLE seed_sessions AS
SELECT gen_random_uuid() AS id, status
FROM unnest(ARRAY['queued', 'running', 'needs_input', 'idle', 'failed',
  'stopped']::session_status[]) AS status;

INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, status,
  repo_url, branch)
SELECT s.id, i.person::text, i.workspace, i.release, s.status,
  'https://example.invalid/app.git', 'session/' || s.id
FROM seed_sessions s, seed_ids i;

INSERT INTO turns (session_id, message, status, sequence)
SELECT s.id, 'seeded turn ' || n,
  CASE WHEN n = 1 THEN 'completed' ELSE 'queued' END, n
FROM seed_sessions s, generate_series(1, 2) AS n;

INSERT INTO events (session_id, type, payload)
SELECT s.id, 'session.created', jsonb_build_object('status', s.status)
FROM seed_sessions s;

INSERT INTO receipts (id, owner_id, operation, target_ref)
SELECT gen_random_uuid(), i.person::text, 'create_session',
  jsonb_build_object('session_id', s.id)
FROM seed_sessions s, seed_ids i;

INSERT INTO queue_messages (session_id, kind, payload)
SELECT s.id, 'input', jsonb_build_object('message', 'seeded input')
FROM seed_sessions s WHERE s.status = 'queued';

INSERT INTO checkpoints (session_id, revision, manifest_ref, manifest_sha256)
SELECT s.id, 0, 'manifests/' || s.id || '/0.json', repeat('d', 64)
FROM seed_sessions s WHERE s.status IN ('idle', 'stopped');

DROP TABLE seed_sessions;
DROP TABLE seed_ids;
