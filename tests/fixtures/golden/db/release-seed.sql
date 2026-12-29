-- The rows make-release-dump.ts adds to a database the release migrated, as
-- that release's schema takes them: one workspace with a person, an agent
-- and its release, and sessions in the states later migrations rewrite
-- (every session_status), each with turns, events, a
-- receipt, a queued message and a checkpoint. The people hold each role a
-- workspace and a team give, on a team that has the agent, one that was added
-- to it and one that holds agents no team was named for. Foreign keys and
-- triggers are off while it runs. Ids and secrets are made here, at run time.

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

-- The first is the primary owner; the second signs in while passwords are
-- closed to everyone else.
CREATE TEMP TABLE seed_people AS
SELECT i.person AS id, 'admin' AS role, NULL AS team, NULL AS team_role
FROM seed_ids i
UNION ALL
SELECT gen_random_uuid(), p.role, p.team, p.team_role
FROM (VALUES ('admin', NULL, NULL), ('member', NULL, NULL),
  ('member', 'managing', 'lead'), ('member', 'managing', 'member'),
  ('member', 'added', 'member'), ('member', 'holding', 'lead'),
  ('member', 'holding', 'member')) AS p (role, team, team_role);

INSERT INTO users (id, email, display_name, password_hash)
SELECT id, id || '@example.invalid', concat_ws(' ', role, team, team_role),
  'argon2id$placeholder'
FROM seed_people WHERE id <> (SELECT person FROM seed_ids);
UPDATE users SET password_hash = 'argon2id$placeholder'
WHERE id = (SELECT person FROM seed_ids);

INSERT INTO memberships (workspace_id, user_id, role)
SELECT i.workspace, p.id, p.role FROM seed_people p, seed_ids i;

UPDATE workspaces SET primary_owner_user_id = (SELECT person FROM seed_ids)
WHERE id = (SELECT workspace FROM seed_ids);

UPDATE login_settings SET password_login = 'emergency_only',
  emergency_admin_user_id = (
    SELECT id FROM seed_people
    WHERE role = 'admin' AND id <> (SELECT person FROM seed_ids));

CREATE TEMP TABLE seed_teams AS
SELECT i.team AS id, 'managing' AS name, false AS holding FROM seed_ids i
UNION ALL
SELECT gen_random_uuid(), t.name, t.holding
FROM (VALUES ('added', false), ('holding', true)) AS t (name, holding);

INSERT INTO member_teams (id, workspace_id, name, holds_unassigned)
SELECT t.id, i.workspace, t.name, t.holding
FROM seed_teams t, seed_ids i WHERE t.id <> i.team;

INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role)
SELECT gen_random_uuid(), i.workspace, t.id, p.id, p.team_role
FROM seed_people p JOIN seed_teams t ON t.name = p.team, seed_ids i;

INSERT INTO agent_admin_teams (workspace_id, agent_id, team_id)
SELECT i.workspace, i.agent, t.id
FROM seed_teams t, seed_ids i WHERE t.id <> i.team;

INSERT INTO agent_admins (workspace_id, agent_id, user_id)
SELECT i.workspace, i.agent, i.person FROM seed_ids i;

INSERT INTO agents (id, workspace_id, slug, name, managing_team_id)
SELECT gen_random_uuid(), i.workspace, 'held-agent', 'Held agent', t.id
FROM seed_teams t, seed_ids i WHERE t.holding;

INSERT INTO invites (id, workspace_id, email, role, token_hash, invited_by,
  expires_at)
SELECT gen_random_uuid(), i.workspace, r.role || '-invited@example.invalid',
  r.role, sha256(gen_random_uuid()::text::bytea), i.person,
  now() + interval '7 days'
FROM (VALUES ('admin'), ('member')) AS r (role), seed_ids i;

INSERT INTO setup_links (token_hash, expires_at, epoch, email)
SELECT sha256(gen_random_uuid()::text::bytea), now() + interval '1 hour', 0,
  'setup@example.invalid';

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

DROP TABLE seed_teams;
DROP TABLE seed_people;
DROP TABLE seed_sessions;
DROP TABLE seed_ids;
