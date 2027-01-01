/** The rows model-call-bench.ts reads and writes against. */
import { randomUUID } from "node:crypto";
import type { ModelCallReader } from "@werft-ai/platform";
import { withAdminTeam } from "../../packages/db/src/testing/fixture-agent.ts";
import {
  RELEASE_SPEC_SQL_COLUMNS,
  releaseSpecSqlValues,
} from "../../packages/db/src/testing/spec-pins.ts";

export type SeededCalls = {
  /** By what the person may see. */
  readers: Record<string, ModelCallReader>;
  /** Calls the money's rows hold and nothing has recorded the end of. */
  open: { exchangeId: string; sessionId: string; attemptId: string }[];
  /** While the last day's sessions still ran, so its last hours are as full as any. */
  until: Date;
};

const AGENTS = 40;
const CHANNELS = 200;
const OPEN_CALLS = 2_000;

/**
 * Fills an empty migrated database; run with foreign keys and triggers off.
 * Ten sessions in eleven are the workspace's, the rest shared with named people
 * alone. Every agent has a managing team of its own, so a session is seen by
 * that team and the workspace's owners. A fifth of the calls are of
 * conversations: channels, a quarter of them private, and direct messages.
 */
export async function seedModelCalls(
  query: (text: string, params?: unknown[]) => Promise<unknown>,
  scale: { people: number; calls: number; days: number },
): Promise<SeededCalls> {
  const [workspace, other, installation] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  const [admin, member, stranger, talker] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  const until = new Date();
  await query(
    `INSERT INTO workspaces (id, slug, name) VALUES ($1, 'ws-calls', 'ws'), ($2, 'ws-other', 'other')`,
    [workspace, other],
  );
  await query(
    `INSERT INTO users (id, email, display_name)
     SELECT id, id || '@example.test', 'person' FROM unnest($1::uuid[]) id`,
    [[admin, member, stranger, talker]],
  );
  await query(
    `INSERT INTO memberships (workspace_id, user_id, role)
     VALUES ($1, $2, 'owner'), ($1, $3, 'member'), ($1, $4, 'member'), ($1, $5, 'owner')`,
    [workspace, admin, member, stranger, talker],
  );
  const agents = Array.from({ length: AGENTS }, (_, n) => ({
    id: randomUUID(),
    release: `rel-${randomUUID()}`,
    team: randomUUID(),
    workspace: n < AGENTS - 10 ? workspace : other,
  }));
  for (const [n, agent] of agents.entries()) {
    await query(
      `INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, $3)`,
      [agent.team, agent.workspace, `team-${n}`],
    );
    await query(
      withAdminTeam(`INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status,
        active_release_id, activation_revision)
       VALUES ($1, $2, $3, $4, $4, 'active', $5, 1)`),
      [agent.id, agent.workspace, agent.team, `agent-${n}`, agent.release],
    );
    await query(
      `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
         repository_id, runtime_config_snapshot, effective_tools, policy_pins,
         ${RELEASE_SPEC_SQL_COLUMNS})
       VALUES ($1, $2, $3, $4, 'sample-app', '{}', '{}', '{}', ${releaseSpecSqlValues()})`,
      [
        agent.release,
        agent.id,
        randomUUID(),
        new Bun.CryptoHasher("sha256").update(agent.release).digest("hex"),
      ],
    );
  }
  // What the agents' trigger writes, which is off: who is inside an agent sees
  // its sessions by it.
  await query(
    `INSERT INTO agent_team_periods (agent_id, workspace_id, team_id, started_at)
     SELECT id, workspace_id, managing_team_id, '-infinity' FROM agents`,
  );
  const own = agents[0];
  if (own === undefined) throw new Error("no agent");
  await query(
    `INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role)
     VALUES (gen_random_uuid(), $1, $2, $3, 'manager')`,
    [workspace, own.team, member],
  );
  await query(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
     VALUES ($1, $2, 'A0CALLS', 'T0CALLS')`,
    [installation, workspace],
  );
  await query(
    `CREATE TEMP TABLE seed_agents AS
     SELECT * FROM unnest($1::uuid[], $2::text[], $3::uuid[]) WITH ORDINALITY
       AS a(id, release, workspace_id, n)`,
    [
      agents.map((agent) => agent.id),
      agents.map((agent) => agent.release),
      agents.map((agent) => agent.workspace),
    ],
  );
  const inWorkspace = AGENTS - 10;
  await query(
    `CREATE TEMP TABLE seed_conversations AS
     SELECT row_number() OVER () AS n, gen_random_uuid() AS id, g, a.id AS agent_id,
       CASE WHEN g <= ${CHANNELS} THEN 'channel' ELSE 'dm' END AS kind
     FROM generate_series(1, ${CHANNELS * 2}) g
     JOIN seed_agents a ON a.n = 1 + g % ${inWorkspace}`,
  );
  await query(
    `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id, person_user_id)
     SELECT id, $1::uuid, agent_id, kind,
       CASE WHEN kind = 'channel' THEN 'T0CALLS' END,
       CASE WHEN kind = 'channel' THEN 'C' || lpad(g::text, 7, '0') END,
       CASE WHEN g > ${CHANNELS + inWorkspace} THEN gen_random_uuid()
         WHEN kind = 'dm' THEN $2::uuid END
     FROM seed_conversations`,
    [workspace, talker],
  );
  const privateChannels = (
    (await query(
      `SELECT id FROM seed_conversations WHERE kind = 'channel' AND g % 4 = 0`,
    )) as { rows: { id: string }[] }
  ).rows.map(({ id }) => id);
  await query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id,
       external_surface_id, surface_kind, mode, listen, ceiling_actions, ceiling_disclosure, status)
     SELECT gen_random_uuid(), $1::uuid, agent_id, 'slack', $2::uuid, 'C' || lpad(g::text, 7, '0'),
       CASE WHEN g % 4 = 0 THEN 'private_channel' ELSE 'public_channel' END,
       'on', 'free', '{}', 'full', 'ready'
     FROM seed_conversations WHERE kind = 'channel'`,
    [workspace, installation],
  );
  // A session a person a day, and a third as many in the other workspace.
  const perDay = scale.people + Math.ceil(scale.people / 3);
  const sessions = perDay * scale.days;
  await query(
    `CREATE TEMP TABLE seed_sessions AS
     SELECT g AS n, gen_random_uuid() AS id, gen_random_uuid()::text AS attempt_id,
       a.id AS agent_id, a.release, a.workspace_id, a.n AS agent_n,
       $1::timestamptz - (${sessions} - g) * interval '1 day' / ${perDay} - interval '8 hours' AS began
     FROM generate_series(1, ${sessions}) g
     JOIN seed_agents a ON a.n = CASE WHEN g % 4 = 0 THEN ${inWorkspace} + 1 + g / 4 % 10
       ELSE 1 + g % ${inWorkspace} END`,
    [until.toISOString()],
  );
  await query(`CREATE UNIQUE INDEX ON seed_sessions (n)`);
  await query(
    `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, repo_url, branch,
       created_by_user_id, created_at, title)
     SELECT id, workspace_id::text, workspace_id, release, 'https://github.com/acme/app.git', 'main',
       CASE WHEN n % ${perDay} = 1 THEN $1::uuid ELSE gen_random_uuid() END, began,
       CASE WHEN n % 50 = 2 THEN 'Weekly report ' ELSE 'Session ' END || n
     FROM seed_sessions`,
    [member],
  );
  await query(
    `INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
     SELECT id, workspace_id::text, workspace_id, 'people' FROM seed_sessions WHERE n % 11 = 0`,
  );
  await query(
    `INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation,
       auth_revision, state, lease_expires_at)
     SELECT attempt_id, id, 'exec-' || attempt_id, 1, 1, 1, 'running', $1::timestamptz
     FROM seed_sessions`,
    [until.toISOString()],
  );
  await query("ANALYZE seed_sessions");
  // In the order they ended, as calls are recorded. Each session's calls are
  // spread over eight hours.
  const calls = sessions * scale.calls;
  const endedAs = `(CASE WHEN r < 0.93 THEN 'succeeded' WHEN r < 0.955 THEN 'busy'
    WHEN r < 0.97 THEN 'error' WHEN r < 0.975 THEN 'unreached' WHEN r < 0.985 THEN 'broken'
    WHEN r < 0.99 THEN 'stopped' WHEN r < 0.995 THEN 'cut' ELSE 'unreported' END)`;
  await query(
    `INSERT INTO model_calls (exchange_id, kind, workspace_id, agent_id, connection_id,
       session_id, conversation_id, requester_user_id, attempt_id, turn_sequence, model, ended_as, http_status,
       provider_request_id, provider_message_id, input_tokens, output_tokens,
       cache_creation_input_tokens, cache_read_input_tokens,
       first_header_ms, duration_ms, ended_at, recorded_at)
     SELECT gen_random_uuid()::text, CASE WHEN talk THEN 'm2' ELSE 'session' END,
       m.workspace_id, CASE WHEN talk THEN c.agent_id ELSE m.agent_id END,
       'connection-' || m.agent_n % 5,
       CASE WHEN NOT talk THEN m.id END, CASE WHEN talk THEN c.id END,
       CASE WHEN NOT talk THEN NULL WHEN m.n % ${perDay} = 3 THEN $2::uuid ELSE gen_random_uuid() END,
       CASE WHEN NOT talk THEN m.attempt_id END,
       CASE WHEN NOT talk THEN 1 + call / 10 END,
       -- One call in ten is a smaller model's, as a subagent's is.
       'model-' || (m.agent_n + CASE WHEN call % 10 = 9 THEN 1 ELSE 0 END) % 4, ended_as,
       CASE ended_as WHEN 'busy' THEN 529 WHEN 'error' THEN 500 WHEN 'unreached' THEN NULL
         WHEN 'unreported' THEN NULL ELSE 200 END,
       CASE WHEN ended_as NOT IN ('unreached', 'unreported')
         THEN 'req_' || replace(gen_random_uuid()::text, '-', '') END,
       CASE WHEN answered
         THEN 'msg_' || replace(gen_random_uuid()::text, '-', '') END,
       CASE WHEN answered THEN 900 END, CASE WHEN answered THEN (800 * r2)::integer END,
       CASE WHEN answered THEN 1500 END, CASE WHEN answered THEN (80000 * r2)::integer END,
       CASE WHEN ended_as NOT IN ('unreached', 'unreported')
         THEN (300 + exp(6 + 2 * r2))::integer END,
       CASE WHEN ended_as <> 'unreported' THEN (3000 + exp(7 + 4 * r2))::integer END,
       ended_at, ended_at
     FROM (
       SELECT s.*, call, s.workspace_id = $1::uuid AND (s.n + call) % 5 = 0 AS talk,
         s.began + (call + random()) * interval '8 hours' / ${scale.calls} AS ended_at,
         ${endedAs} AS ended_as, r2
       FROM (SELECT n, call, random() AS r, random() AS r2
         FROM generate_series(1, ${sessions}) n, generate_series(0, ${scale.calls - 1}) call) g
       JOIN seed_sessions s USING (n)
     ) m
     CROSS JOIN LATERAL (
       SELECT ended_as IN ('succeeded', 'broken', 'stopped', 'cut') AS answered) a
     LEFT JOIN seed_conversations c ON talk AND c.n = 1 + (m.n * 7 + call) % ${CHANNELS * 2}
     ORDER BY ended_at`,
    [workspace, member],
  );
  await query(
    `INSERT INTO provider_usage (exchange_id, session_id, attempt_id, model, input_tokens,
       output_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens,
       cache_read_input_tokens, cost_usd, priced_by, estimated)
     SELECT exchange_id, session_id, attempt_id, model, 900, 400, 100, 0, 40000, 0.02, 'table', false
     FROM model_calls WHERE session_id IS NOT NULL AND ended_as = 'succeeded'`,
  );
  await query(
    `INSERT INTO provider_exchanges (exchange_id, session_id, attempt_id, reserve, opened_at, lease_expires_at)
     SELECT gen_random_uuid()::text, id, attempt_id, '{"model": "model-1"}', now(), now() + interval '1 hour'
     FROM seed_sessions WHERE workspace_id = $1 ORDER BY n DESC LIMIT ${OPEN_CALLS}`,
    [workspace],
  );
  const rows = (await query(
    `SELECT exchange_id AS "exchangeId", session_id AS "sessionId", attempt_id AS "attemptId"
     FROM provider_exchanges`,
  )) as { rows: SeededCalls["open"] };
  log(`${calls} calls of ${sessions} sessions`);
  const usable = agents
    .filter((agent) => agent.workspace === workspace)
    .map((agent) => agent.id);
  // An owner reads every agent's usage, a member that of those they manage.
  const reader = (
    userId: string,
    usableIds: string[],
    agentIds: string[] | null,
  ): ModelCallReader => ({
    workspaceId: workspace,
    viewer: { userId, apiKeyId: null, agentIds: usableIds },
    agentIds,
    hiddenAgentIds: [],
  });
  return {
    readers: {
      오너: reader(admin, usable, null),
      // In every private channel, and with a DM of each agent: a fifth of all
      // conversations' calls, which most of the workspace does not see.
      "비공개 대화가 많은 오너": {
        ...reader(talker, usable, null),
        viewer: {
          userId: talker,
          apiKeyId: null,
          agentIds: usable,
          privateChannels,
        },
      },
      "한 에이전트를 맡은 멤버": reader(member, [own.id], [own.id]),
      // A session a day, and what conversations asked for them.
      "자기 것만 보는 멤버": { ...reader(member, usable, []), own: true },
      // More than any screen asks: every call read, and every one hidden.
      "모두 가려지는 사람": reader(stranger, [], null),
    },
    open: rows.rows,
    until: new Date(until.getTime() - 4 * 3_600_000),
  };
}

const log = (line: string) => console.error("[model-call-seed]", line);
