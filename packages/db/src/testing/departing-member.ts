// Test fixtures only: a member with something of every kind that ends, freezes
// or stays as they are disabled, and a reading of all of it.
import { randomBytes, randomUUID } from "node:crypto";
import type { AgentId, SessionId, UserId } from "@werft-ai/contracts";
import {
  type Caller,
  type SecretBox,
  WORKSPACE_MCP_WORKSPACE,
  type WorkspaceMcpOAuthPin,
  type WorkspaceMcpSubject,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { insertConnectionWait } from "../extensions/index.ts";
import { createPostgresWorkspaceMcpStore } from "../extensions/mcp/workspace-mcp.ts";
import type { Database } from "../queries.ts";
import {
  apiKeys,
  invites,
  linkedAccounts,
  sessionShares,
  sessions,
  webSessions,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { joinFixtureTeam } from "./fixture-team.ts";
import {
  FOLLOW_UP_TEAM,
  followUpThread,
  followUpTurn,
  followUpWorld,
} from "./follow-ups.ts";
import { idOf, person } from "./people.ts";
import { queuedSession } from "./sessions.ts";
import { makeFixtureRelease } from "./spec-pins.ts";
import { armedWait, setWaitBudget } from "./waits.ts";

const HOUR = 60 * 60 * 1000;
const fresh = () => randomBytes(18).toString("base64url");

/** Where the services of `mcpServer` are asked to revoke a token. */
export const REVOKE_URL = "https://auth.example.com/revoke";

export function mcpPin(
  over: Partial<WorkspaceMcpOAuthPin> = {},
): WorkspaceMcpOAuthPin {
  return {
    issuer: "https://auth.example.com",
    authorizationEndpoint: "https://auth.example.com/authorize",
    tokenEndpoint: "https://auth.example.com/token",
    revocationEndpoint: REVOKE_URL,
    registrationEndpoint: "https://auth.example.com/register",
    resource: "https://mcp.example.com/v1/mcp",
    scope: "read:issues",
    issParameterSupported: true,
    tokenEndpointAuthMethods: ["none"],
    client: { registration: "dcr", clientId: "client-1", authMethod: "none" },
    ...over,
  };
}

/** A registered MCP server people sign in to; its id. */
export async function mcpServer(
  db: Database,
  box: SecretBox,
  admin: Caller,
  pin: WorkspaceMcpOAuthPin = mcpPin(),
): Promise<string> {
  const created = await createPostgresWorkspaceMcpStore(db, box).create({
    principal: admin,
    actorUserId: idOf(admin),
    workspaceId: admin.ownerId,
    id: randomUUID(),
    name: `docs-${randomUUID().slice(0, 8)}`,
    url: "https://mcp.example.com/v1/mcp",
    authKind: "oauth",
    network: "public",
    oauth: pin,
    bearerToken: null,
  });
  if (created.outcome !== "created") throw new Error(created.outcome);
  return created.record.id;
}

export const personOf = (caller: Caller): WorkspaceMcpSubject => ({
  kind: "user",
  userId: idOf(caller) as UserId,
});

/** Signs `caller` in to the server for `subject`; the refresh token it got. */
export async function mcpSignIn(
  db: Database,
  box: SecretBox,
  serverId: string,
  caller: Caller,
  subject: WorkspaceMcpSubject = personOf(caller),
): Promise<string> {
  const store = createPostgresWorkspaceMcpStore(db, box);
  const flow = {
    principal: caller,
    actorUserId: idOf(caller),
    subject,
    workspaceId: caller.ownerId,
    serverId,
    flowId: randomUUID(),
  };
  const begun = await store.beginFlow({
    ...flow,
    stateSha256: randomBytes(32),
    expiresAt: new Date(Date.now() + HOUR),
    verifier: fresh(),
    expectedClientId: "client-1",
    registered: null,
  });
  if (begun.outcome !== "started") throw new Error(begun.outcome);
  const refresh = fresh();
  const done = await store.completeFlow({
    ...flow,
    tokens: {
      accessToken: fresh(),
      refreshToken: refresh,
      expiresAt: new Date(Date.now() + HOUR),
      scope: "read:issues",
    },
    now: new Date(),
  });
  if (done.outcome !== "connected") throw new Error(done.outcome);
  return refresh;
}

/**
 * Links a Slack account of the workspace's team to the person, an hour ago
 * unless told: what Slack said before says nothing of them. Its id.
 */
export async function slackLink(
  db: Database,
  who: Caller,
  teamId: string = FOLLOW_UP_TEAM,
  verifiedAt: Date = new Date(Date.now() - HOUR),
): Promise<string> {
  const externalUserId = `U${randomUUID().slice(0, 8).toUpperCase()}`;
  await db.insert(linkedAccounts).values({
    id: randomUUID(),
    workspaceId: who.ownerId,
    userId: idOf(who),
    provider: "slack",
    externalTenant: teamId,
    externalUserId,
    verifiedVia: "slack_oidc",
    verifiedAt,
  });
  return externalUserId;
}

/** `db`, where `first` commits just before the first transaction begins. */
export function meanwhile(
  db: Database,
  first: () => Promise<unknown>,
): Database {
  let before: typeof first | null = first;
  const begun = async () => {
    const run = before;
    before = null;
    await run?.();
  };
  return new Proxy(db, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      if (key !== "transaction") return value.bind(target);
      return (...args: unknown[]) =>
        begun().then(() => Reflect.apply(value, target, args));
    },
  });
}

/** A web session and a personal API key of the person. */
export async function signedIn(db: Database, who: Caller): Promise<void> {
  await db.insert(webSessions).values({
    id: randomUUID(),
    userId: idOf(who),
    tokenHash: randomBytes(32),
    expiresAt: new Date(Date.now() + HOUR),
  });
  await db.insert(apiKeys).values({
    id: randomUUID(),
    keyHash: randomBytes(32),
    ownerId: who.ownerId,
    workspaceId: who.ownerId,
    kind: "personal",
    scopes: ["sessions:read"],
    createdByUserId: idOf(who),
  });
}

export async function invited(db: Database, by: Caller): Promise<void> {
  await db.insert(invites).values({
    id: randomUUID(),
    workspaceId: by.ownerId,
    email: `${randomUUID()}@example.invalid`,
    role: "member",
    tokenHash: randomBytes(32),
    invitedBy: idOf(by),
    expiresAt: new Date(Date.now() + HOUR),
  });
}

export async function departingMember(db: Database, box: SecretBox) {
  const world = await followUpWorld(db);
  const { workspaceId, agentId } = world;
  const releaseId = await makeFixtureRelease(db, { workspaceId, agentId });
  await setWaitBudget(db, { workspaceId, agentId } as never, 10);
  const admin = await person(db, workspaceId, "owner");
  // An owner, so that they may invite; the agent's one manager too.
  const member = await person(db, workspaceId, "owner");
  const userId = idOf(member);
  await joinFixtureTeam(db, workspaceId, userId);
  await signedIn(db, member);
  await invited(db, member);
  const slackUserId = await slackLink(db, member);
  await db.insert(linkedAccounts).values({
    id: randomUUID(),
    workspaceId,
    userId,
    provider: "github",
    externalTenant: "github.com",
    externalUserId: `${Math.floor(Math.random() * 1e9)}`,
    verifiedVia: "github_oauth",
    verifiedAt: sql`now()`,
  });

  // One server: theirs beside the workspace's and the agent's, which they
  // connected too.
  const serverId = await mcpServer(db, box, admin);
  const theirRefresh = await mcpSignIn(db, box, serverId, member);
  await mcpSignIn(db, box, serverId, member, WORKSPACE_MCP_WORKSPACE);
  await mcpSignIn(db, box, serverId, admin, {
    kind: "agent",
    agentId: agentId as AgentId,
  });

  // A session everyone reads with their input waiting, and a private one.
  const shared = (await queuedSession(db, {
    principal: member,
    agentReleaseId: releaseId,
  })) as SessionId;
  await db
    .update(sessionShares)
    .set({ scope: "workspace" })
    .where(sql`${sessionShares.sessionId} = ${shared}::uuid`);
  const hidden = randomUUID();
  await db.insert(sessions).values({
    id: hidden,
    ownerId: workspaceId,
    workspaceId,
    repoUrl: "https://example.invalid/repo.git",
    branch: "main",
    createdByUserId: userId,
  });
  await db.insert(sessionShares).values({
    sessionId: hidden,
    ownerId: workspaceId,
    workspaceId,
    scope: "private",
  });
  await armedWait(db, {
    workspaceId,
    agentId,
    releaseId,
    asker: member,
    sessionId: shared,
  } as never);
  // Work of theirs in it that stopped for want of the server's account.
  await insertConnectionWait(db, {
    serverId,
    sessionId: shared,
    asked: 1,
    requesterUserId: userId,
    account: "own",
    outside: false,
  });

  // In a thread: a turn that runs for them, and one to come back to them.
  const topicId = await followUpThread(db, world, "1700000000.000100");
  const turnId = await followUpTurn(db, world, topicId);
  await db.execute(sql`
    UPDATE conversation_turns SET requester_kind = 'user', requester_id = ${userId}
    WHERE id = ${turnId}::uuid`);
  await db.execute(sql`
    INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
      conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
      source_ts, due_at, note, state)
    VALUES (gen_random_uuid(), ${workspaceId}::uuid, ${agentId}::uuid,
      ${world.conversationId}::uuid, ${topicId}::uuid, ${turnId}::uuid,
      'user', ${userId}, '1700000000.000100', now() + interval '1 day',
      'look again', 'pending')`);

  // An address they asked the owners to open.
  await db.execute(sql`
    WITH asked AS (
      INSERT INTO egress_allow_requests (id, workspace_id, host, port, state)
      VALUES (gen_random_uuid(), ${workspaceId}::uuid, 'api.example.com', 443,
        'open')
      RETURNING id)
    INSERT INTO egress_allow_request_agents (request_id, workspace_id, agent_id,
      requested_by_user_id, first_denied_at, last_denied_at, recorded_denied_turns)
    SELECT id, ${workspaceId}::uuid, ${agentId}::uuid, ${userId}::uuid,
      now(), now(), 1 FROM asked`);
  return {
    ...world,
    admin,
    member,
    userId,
    slackUserId,
    serverId,
    theirRefresh,
    shared,
    hidden,
  };
}

export type DepartingMember = Awaited<ReturnType<typeof departingMember>>;

/** How many of each are live, and what of the person's stands. */
export async function standingOf(
  db: Database,
  who: { workspaceId: string; userId: string },
) {
  const ws = sql`${who.workspaceId}::uuid`;
  const id = sql`${who.userId}::uuid`;
  const [row] = rowsOf<Record<string, number | string | null>>(
    await db.execute(sql`SELECT
      (SELECT count(*)::int FROM web_sessions WHERE user_id = ${id}
        AND revoked_at IS NULL) AS web_sessions,
      (SELECT count(*)::int FROM api_keys WHERE created_by_user_id = ${id}
        AND revoked_at IS NULL) AS personal_keys,
      (SELECT count(*)::int FROM linked_accounts WHERE user_id = ${id}
        AND status <> 'revoked') AS linked_accounts,
      (SELECT count(*)::int FROM invites WHERE invited_by = ${id}
        AND revoked_at IS NULL) AS invites,
      (SELECT string_agg(DISTINCT split_part(c.subject, ':', 1), ','
          ORDER BY split_part(c.subject, ':', 1))
        FROM workspace_mcp_connections c
        JOIN workspace_mcp_servers s ON s.id = c.server_id
        WHERE s.workspace_id = ${ws} AND c.state = 'active') AS mcp_connections,
      (SELECT string_agg(t.status, ',') FROM turns t
        WHERE t.requester_id = ${who.userId}) AS session_turns,
      (SELECT string_agg(state, ',') FROM conversation_turns
        WHERE workspace_id = ${ws}) AS conversation_turns,
      (SELECT string_agg(state, ',') FROM agent_waits
        WHERE workspace_id = ${ws}) AS waits,
      (SELECT string_agg(state, ',') FROM mcp_connection_waits
        WHERE requester_user_id = ${id}) AS connection_waits,
      (SELECT string_agg(state, ',') FROM conversation_follow_ups
        WHERE workspace_id = ${ws}) AS follow_ups,
      (SELECT count(*)::int FROM egress_allow_request_agents a
        JOIN egress_allow_requests r ON r.id = a.request_id
        WHERE a.requested_by_user_id = ${id} AND r.state = 'open')
        AS address_requests,
      (SELECT count(*)::int FROM sessions WHERE workspace_id = ${ws}
        AND takeover_required_at IS NOT NULL) AS frozen_sessions,
      (SELECT role FROM memberships WHERE workspace_id = ${ws}
        AND user_id = ${id}) AS role,
      (SELECT count(*)::int FROM member_team_members WHERE user_id = ${id}
        AND removed_at IS NULL) AS teams`),
  );
  if (!row) throw new Error("no standing");
  return row;
}
