// A workspace the size of an installation in daily use: 12 agents with their
// settings histories, DMs, public and private channels, every share scope,
// handed work, agents that changed teams, and requests answered and waiting.
import { randomUUID } from "node:crypto";
import { WEB_SESSION_COOKIE_NAME } from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as t from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { cameToItsTeam } from "@werft-ai/db/testing/fixture-team";
import {
  makeFixtureRelease,
  sessionPinColumns,
} from "@werft-ai/db/testing/spec-pins";
import { sql } from "drizzle-orm";
import {
  generateWebSessionToken,
  hashWebSessionToken,
} from "../src/api/auth.ts";

export type People = Record<"admin" | "keeper" | "member" | "outsider", string>;

export async function seed(
  db: Database,
  count: number,
  agentCount = 12,
): Promise<People> {
  const ws = randomUUID();
  await db.insert(t.workspaces).values({ id: ws, slug: "measure", name: "M" });
  const users = Array.from({ length: 24 }, () => randomUUID());
  const [admin, keeper, member, outsider] = users as [
    string,
    string,
    string,
    string,
  ];
  await db.insert(t.users).values(
    users.map((id, i) => ({
      id,
      email: `p${i}@example.test`,
      displayName: `P${i}`,
    })),
  );
  await db.insert(t.memberships).values(
    users.map((userId, i) => ({
      workspaceId: ws,
      userId,
      role: (i === 0 ? "admin" : "member") as "admin" | "member",
    })),
  );
  const teams = Array.from({ length: 5 }, () => randomUUID());
  await db
    .insert(t.memberTeams)
    .values(teams.map((id, i) => ({ id, workspaceId: ws, name: `Team ${i}` })));
  // The keeper is in team 0, the member in team 1, the outsider in none.
  await db.insert(t.memberTeamMembers).values(
    users.flatMap((userId, i) =>
      i === 3
        ? []
        : [
            {
              id: randomUUID(),
              workspaceId: ws,
              userId,
              teamId: teams[i === 1 ? 0 : i === 2 ? 1 : i % 5]!,
            },
          ],
    ),
  );
  const channels = Array.from({ length: 10 }, (_, i) => `C0MEASURE${i}`);
  await db.insert(t.channelContexts).values(
    channels.map((channelId) => ({
      id: randomUUID(),
      workspaceId: ws,
      teamId: "T0MEASURE",
      channelId,
    })),
  );
  for (let i = 0; i < agentCount; i++) {
    const agentId = randomUUID();
    await fixtureAgent(
      db,
      {
        id: agentId,
        workspaceId: ws,
        slug: `agent-${i}`,
        name: `Agent ${i}`,
        status: "active",
        managingTeamId: teams[i % 5]!,
      },
      { userId: i < 4 ? keeper : users[4 + (i % 20)]! },
    );
    const release = await makeFixtureRelease(db, { workspaceId: ws, agentId });
    if (i % 4 === 3)
      await cameToItsTeam(db, agentId, new Date(Date.now() - 12 * 86_400_000));
    if (i % 3 === 2) {
      await db
        .insert(t.agentUsage)
        .values({ agentId, workspaceId: ws, scope: "private" })
        .onConflictDoUpdate({
          target: t.agentUsage.agentId,
          set: { scope: "private" },
        });
      await db.insert(t.agentUsageTargets).values({
        id: randomUUID(),
        workspaceId: ws,
        agentId,
        teamId: teams[(i + 1) % 5]!,
      } as never);
    }
    // Each agent is a Slack app of its own.
    const installation = randomUUID();
    await db.insert(t.slackInstallations).values({
      id: installation,
      workspaceId: ws,
      appId: `A0MEASURE${i}`,
      teamId: "T0MEASURE",
    });
    await db.insert(t.surfaceBindings).values(
      channels.map((externalSurfaceId, c) => ({
        id: randomUUID(),
        workspaceId: ws,
        agentId,
        surface: "slack" as const,
        installationId: installation,
        externalSurfaceId,
        surfaceKind: (c < 7 ? "public_channel" : "private_channel") as never,
        mode: "on" as const,
        membership: "joined" as never,
        ceilingActions: [],
        ceilingDisclosure: "summary" as const,
      })),
    );
    await db.insert(t.conversations).values([
      ...channels.map((channelId) => ({
        id: randomUUID(),
        workspaceId: ws,
        agentId,
        kind: "channel" as const,
        teamId: "T0MEASURE",
        channelId,
      })),
      ...users.slice(0, 12).map((personUserId) => ({
        id: randomUUID(),
        workspaceId: ws,
        agentId,
        kind: "dm" as const,
        personUserId,
      })),
    ]);
    // 25 earlier settings of the agent.
    await db.execute(sql`
      INSERT INTO agent_releases
      SELECT (jsonb_populate_record(NULL::agent_releases, to_jsonb(r) || jsonb_build_object(
        'id', 'sha256:' || encode(sha256(convert_to(r.id || g, 'UTF8')), 'hex'),
        'created_at', now() - g * interval '1 day'))).*
      FROM agent_releases r, generate_series(1, 25) g WHERE r.id = ${release}`);
  }

  const template = randomUUID();
  const [first] = await db
    .select({ id: t.agentReleases.id })
    .from(t.agentReleases)
    .limit(1);
  await db.insert(t.sessions).values({
    id: template,
    ownerId: ws,
    workspaceId: ws,
    repoUrl: "https://example.invalid/app.git",
    branch: "main",
    createdByUserId: admin,
    status: "idle",
    title: "a session",
    agentReleaseId: first!.id,
    channel: "web",
    ...sessionPinColumns(),
  });
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT setseed(0.42)`);
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.execute(sql`CREATE TEMP TABLE people ON COMMIT DROP AS
      SELECT u.id, row_number() OVER (ORDER BY u.email) - 1 AS n FROM users u`);
    await tx.execute(sql`CREATE TEMP TABLE rels ON COMMIT DROP AS
      SELECT r.id, r.agent_id, row_number() OVER (ORDER BY r.agent_id, r.id) - 1 AS n FROM agent_releases r`);
    await tx.execute(sql`CREATE TEMP TABLE places ON COMMIT DROP AS
      SELECT c.id, c.agent_id, c.kind, c.person_user_id, b.surface_kind,
        row_number() OVER (PARTITION BY c.agent_id, c.kind ORDER BY c.id) - 1 AS n
      FROM conversations c LEFT JOIN surface_bindings b
        ON b.agent_id = c.agent_id AND b.external_surface_id = c.channel_id`);
    // Four in ten in a DM, four in a channel, two on the web.
    await tx.execute(sql`CREATE TEMP TABLE made ON COMMIT DROP AS
      SELECT gen_random_uuid() AS id, g, r.id AS release_id, r.agent_id, p.id AS place,
        p.surface_kind, coalesce(p.person_user_id, who.id) AS by_user,
        now() - random() * interval '45 days' AS at
      FROM (SELECT g, floor(random() * ${agentCount * 26})::int AS rn,
          floor(random() * 24)::int AS un, floor(random() * 120)::int AS pn,
          random() AS kind FROM generate_series(1, ${count}) g) x
      JOIN rels r ON r.n = x.rn
      JOIN people who ON who.n = x.un
      LEFT JOIN places p ON p.agent_id = r.agent_id
        AND p.kind = CASE WHEN x.kind < 0.4 THEN 'dm' WHEN x.kind < 0.8 THEN 'channel' END
        AND p.n = x.pn % CASE WHEN x.kind < 0.4 THEN 12 ELSE 10 END`);
    await tx.execute(sql`
      INSERT INTO sessions
      SELECT (jsonb_populate_record(NULL::sessions, to_jsonb(s) || jsonb_build_object(
        'id', m.id, 'title', 'session ' || m.g, 'agent_release_id', m.release_id,
        'parent_conversation_id', m.place, 'created_by_user_id', m.by_user,
        'channel', CASE WHEN m.place IS NULL THEN 'web' ELSE 'slack' END,
        'status', CASE WHEN m.g % 70 = 0 THEN 'running' WHEN m.g % 60 = 0 THEN 'idle' WHEN m.g % 11 = 0 THEN 'failed' ELSE 'idle' END,
        'admission_state', CASE WHEN m.g % 60 = 0 AND m.g % 70 <> 0 THEN 'paused' WHEN m.g % 7 = 0 AND m.g % 70 <> 0 THEN 'closed' ELSE 'active' END,
        'pause_reason', CASE WHEN m.g % 60 = 0 AND m.g % 70 <> 0 THEN 'awaiting_input' END,
        'cost_usd', round((random() * 3)::numeric, 6), 'provider_tokens', 1000,
        'created_at', m.at, 'updated_at', m.at))).*
      FROM made m, sessions s WHERE s.id = ${template}`);
    // Every twelfth was handed on by the session before it.
    await tx.execute(sql`
      UPDATE sessions s SET handed_from_session_id = f.id, handed_by_agent_id = f.agent_id,
        handed_share_scope = 'workspace'
      FROM made m JOIN made f ON f.g = m.g - 1 WHERE s.id = m.id AND m.g % 12 = 0`);
    await tx.execute(sql`
      INSERT INTO session_shares (session_id, owner_id, workspace_id, scope, updated_at, revision)
      SELECT m.id, ${ws}, ${ws}::uuid,
        CASE WHEN m.g % 12 = 0 THEN 'private' WHEN m.surface_kind = 'private_channel' THEN 'private_channel'
          WHEN m.g % 5 = 0 THEN 'people' WHEN m.g % 5 = 1 THEN 'team'
          WHEN m.g % 5 = 2 THEN 'workspace' ELSE 'private' END,
        m.at + interval '1 hour', 1
      FROM made m
      WHERE m.g % 12 = 0 OR m.surface_kind = 'private_channel' OR m.g % 4 = 0`);
    await tx.execute(sql`
      INSERT INTO session_share_targets (id, workspace_id, session_id, user_id, team_id)
      SELECT gen_random_uuid(), sh.workspace_id, sh.session_id,
        CASE WHEN sh.scope = 'people' THEN p.id END,
        CASE WHEN sh.scope = 'team' THEN tm.id END
      FROM session_shares sh JOIN made m ON m.id = sh.session_id
      CROSS JOIN generate_series(0, 1) k
      JOIN people p ON p.n = (m.g / 20 + k) % 24
      JOIN (SELECT id, row_number() OVER (ORDER BY name) - 1 AS n FROM member_teams WHERE name LIKE 'Team %') tm
        ON tm.n = (m.g / 20 + k) % 5
      WHERE sh.scope IN ('people', 'team')`);
    await tx.execute(sql`
      INSERT INTO turns (session_id, sequence, message, status, started_at, ended_at, attempt_id, created_at, actor_id, channel)
      SELECT m.id, k, 'go', CASE WHEN m.g % 70 = 0 AND k = 5 THEN 'running' ELSE 'completed' END,
        m.at + k * interval '1 hour',
        CASE WHEN m.g % 70 = 0 AND k = 5 THEN NULL ELSE m.at + k * interval '1 hour' + interval '5 minutes' END,
        'attempt-' || m.g, m.at + k * interval '1 hour', m.by_user,
        CASE WHEN m.place IS NULL THEN 'web' ELSE 'slack' END
      FROM made m, generate_series(1, 5) k`);
    await tx.execute(sql`
      INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at)
      SELECT 'attempt-' || m.g, m.id, 'execution-' || m.g, 0, 0, 0,
        CASE WHEN m.g % 70 = 0 THEN 'running' ELSE 'exited' END,
        CASE WHEN m.g % 70 = 0 THEN now() + interval '30 days' ELSE m.at END
      FROM made m`);
    await tx.execute(sql`
      INSERT INTO provider_usage (exchange_id, session_id, attempt_id, model, input_tokens, output_tokens,
        cache_creation_input_tokens, cache_creation_1h_input_tokens, cache_read_input_tokens,
        estimated, cost_usd, priced_by, recorded_at)
      SELECT 'exchange-' || m.g || '-' || k, m.id, 'attempt-' || m.g, 'claude-sonnet-5', 100, 100, 0, 0, 0,
        false, 0.01, 'table', m.at + k * interval '1 hour'
      FROM made m, generate_series(1, 8) k`);
    // A third of the sessions asked something; those paused on it wait still.
    await tx.execute(sql`
      INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id, kind, payload, input_hash,
        expires_at, resolved_at, created_at, park_at, parked_at)
      SELECT 'request-' || m.g, m.id, tu.id, 'attempt-' || m.g, 'permission', '{}'::jsonb, 'h',
        CASE WHEN s.pause_reason IS NOT NULL OR m.g % 70 = 0 THEN now() + interval '20 days' ELSE tu.created_at + interval '1 hour' END,
        CASE WHEN s.pause_reason IS NOT NULL OR m.g % 70 = 0 THEN NULL ELSE tu.created_at + interval '1 minute' END,
        tu.created_at,
        CASE WHEN s.pause_reason IS NOT NULL THEN tu.created_at + interval '1 minute' END,
        CASE WHEN s.pause_reason IS NOT NULL THEN tu.created_at + interval '1 minute' END
      FROM made m JOIN sessions s ON s.id = m.id
      JOIN turns tu ON tu.session_id = m.id AND tu.sequence = 5
      WHERE (m.g % 3 = 0 AND m.g % 70 <> 0) OR m.g % 140 = 0`);
    await tx.execute(sql`DELETE FROM sessions WHERE id = ${template}`);
  });

  const cookies = {} as People;
  for (const [who, userId] of Object.entries({
    admin,
    keeper,
    member,
    outsider,
  })) {
    const token = generateWebSessionToken();
    await db.insert(t.webSessions).values({
      id: randomUUID(),
      userId,
      tokenHash: hashWebSessionToken(token),
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    cookies[who as keyof People] = `${WEB_SESSION_COOKIE_NAME}=${token}`;
  }
  return cookies;
}
