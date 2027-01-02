// Test fixtures only: one workspace with a person of every role, each signed
// in, and what the rows of docs/architecture/role-access.md are about.
import { createHash, randomUUID } from "node:crypto";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  SESSION_SCOPE_VALUES,
  UPLOAD_NAME_HEADER,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import { createPostgresRoutineStore, type Database } from "@werft-ai/db";
import {
  agentIdentities,
  agentReleases,
  agents,
  agentUsage,
  linkedAccounts,
  loginMethods,
  providerConnections,
  sessionShares,
  slackApps,
  slackPeopleKinds,
  turns,
  users,
  webSessions,
  workspaces,
} from "@werft-ai/db/schema";
import { PERMISSION } from "@werft-ai/db/testing/asking-session";
import {
  fixtureTeam,
  joinFixtureTeam,
} from "@werft-ai/db/testing/fixture-team";
import {
  followUpArm,
  followUpArmInput,
  followUpTurn,
} from "@werft-ai/db/testing/follow-ups";
import {
  HIDING_CHANNEL,
  HIDING_TEAM,
  hidingDm,
  hidingTeamTalk,
  hidingThread,
  onSlack,
  openedSession,
} from "@werft-ai/db/testing/hiding";
import { seedLoginProvider } from "@werft-ai/db/testing/login-provider";
import { idOf, joinTeam, newTeam, person } from "@werft-ai/db/testing/people";
import { routineInput } from "@werft-ai/db/testing/routines";
import { TEST_MODEL } from "@werft-ai/db/testing/spec-pins";
import { armedWait } from "@werft-ai/db/testing/waits";
import type { Caller } from "@werft-ai/platform";
import { eq, inArray, sql } from "drizzle-orm";
import { generateWebSessionToken, hashWebSessionToken } from "../api/auth.ts";
import { personThings, sessionThings, workspaceThings } from "./role-things.ts";

/** The credential a request carries; none for someone not signed in. */
export type Credential = Record<string, string>;

/** Everyone's in a world, so that one may say it is them again. */
export const PASSWORD = randomUUID();
const passwordHash = Bun.password.hash(PASSWORD, {
  algorithm: "argon2id",
  memoryCost: 8,
  timeCost: 1,
});

export const PEOPLE = [
  "primary",
  "owner",
  "manager",
  "teamMember",
  "member",
  "guest",
] as const;
export type Person = (typeof PEOPLE)[number];

async function signIn(db: Database, person: Caller): Promise<Credential> {
  const token = generateWebSessionToken();
  const loginMethodId = randomUUID();
  await db
    .insert(loginMethods)
    .values({ id: loginMethodId, userId: idOf(person), kind: "password" });
  await db.insert(webSessions).values({
    id: randomUUID(),
    userId: idOf(person),
    loginMethodId,
    tokenHash: hashWebSessionToken(token),
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  return {
    Cookie: `${WEB_SESSION_COOKIE_NAME}=${token}`,
    [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
  };
}

/** `own` is whose own things there are, for the rows about them. */
export async function roleWorld(db: Database, own: Person, api: string) {
  const send = async <T>(
    by: Credential,
    path: string,
    body: object,
    method = "POST",
  ) => {
    const made = await fetch(`${api}/v1${path}`, {
      method,
      headers: {
        ...by,
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify(body),
    });
    if (!made.ok) {
      throw new Error(`${path}: ${made.status} ${await made.text()}`);
    }
    return (await made.json()) as T;
  };

  const workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `w-${workspaceId}`, name: "roles" });
  const join = (role: "owner" | "member") => person(db, workspaceId, role);
  const people = {
    primary: await join("owner"),
    owner: await join("owner"),
    manager: await join("member"),
    teamMember: await join("member"),
    member: await join("member"),
    guest: await join("member"),
    /** Of the managing team, and in none of the table's columns. */
    starter: await join("member"),
    /** Whom the rows about another member act on. */
    other: await join("member"),
  };
  await db
    .update(users)
    .set({ passwordHash: await passwordHash })
    .where(inArray(users.id, Object.values(people).map(idOf)));
  await db
    .update(workspaces)
    .set({ primaryOwnerUserId: idOf(people.primary) })
    .where(eq(workspaces.id, workspaceId));
  const teamId = await fixtureTeam(db, workspaceId);
  await joinFixtureTeam(db, workspaceId, idOf(people.manager));
  await joinFixtureTeam(db, workspaceId, idOf(people.teamMember), "member");
  await joinFixtureTeam(db, workspaceId, idOf(people.starter), "member");
  // Another team, of the agent manager's too.
  const otherTeamId = await newTeam(db, people.owner);
  await joinTeam(db, people.owner, otherTeamId, people.owner, "manager");
  await joinTeam(db, people.owner, otherTeamId, people.manager, "manager");

  const signedIn = {
    primary: await signIn(db, people.primary),
    owner: await signIn(db, people.owner),
    manager: await signIn(db, people.manager),
    teamMember: await signIn(db, people.teamMember),
    member: await signIn(db, people.member),
    guest: await signIn(db, people.guest),
    starter: await signIn(db, people.starter),
    other: await signIn(db, people.other),
  };
  const connectionId = `c-${workspaceId}`;
  // Making one through the API looks its host up.
  await db.insert(providerConnections).values({
    id: connectionId,
    definition: {
      kind: "anthropic",
      endpoint: "https://api.anthropic.invalid",
      auth: { kind: "api_key", stored: `connection:${connectionId}` },
    },
    credentialSource: "stored",
    origin: "import",
    models: [TEST_MODEL],
  });
  await send(
    signedIn.primary,
    `/installation/settings/connections/${connectionId}/credential`,
    { value: randomUUID() },
  );
  const newAgent = async (by: Credential, team: string, name: string) => {
    const { agent } = await send<{ agent: { id: string } }>(by, "/agents", {
      slug: `a-${randomUUID().slice(0, 8)}`,
      name,
      managing_team_id: team,
      card: { model: TEST_MODEL, capabilities: { mcp: null } },
      connection_id: connectionId,
    });
    return agent.id;
  };
  // Whoever makes an agent administers it, so none of the owners does.
  const agentId = await newAgent(signedIn.manager, teamId, "an agent");
  await db
    .insert(agentUsage)
    .values({ agentId, workspaceId, scope: "workspace" })
    .onConflictDoUpdate({
      target: agentUsage.agentId,
      set: { scope: "workspace" },
    });
  const worldOf = async (agentId: string) => {
    const [active] = await db
      .select({ releaseId: agents.activeReleaseId })
      .from(agents)
      .where(eq(agents.id, agentId));
    if (!active?.releaseId) throw new Error("the agent runs nothing");
    return {
      workspaceId,
      agentId,
      releaseId: active.releaseId,
      ...(await onSlack(db, workspaceId, agentId, "public_channel")),
      member: people.starter,
      admin: people.owner,
      primaryOwner: people.primary,
    };
  };
  const world = await worldOf(agentId);
  // Of the team that is none of the team member's, the member's or the guest's.
  const unseen = {
    name: `an agent unseen ${randomUUID().slice(0, 8)}`,
    agentId: "",
  };
  unseen.agentId = await newAgent(signedIn.owner, otherTeamId, unseen.name);
  await db
    .insert(agentUsage)
    .values({ agentId: unseen.agentId, workspaceId, scope: "private" })
    .onConflictDoUpdate({
      target: agentUsage.agentId,
      set: { scope: "private" },
    });
  const unseenWorld = await worldOf(unseen.agentId);
  const key = (body: object, by = signedIn.primary) =>
    send<{ secret: string; key: { id: string } }>(by, "/api-keys", {
      scopes: SESSION_SCOPE_VALUES,
      ...body,
    });
  const bearer = ({ secret }: { secret: string }) => ({
    Authorization: `Bearer ${secret}`,
  });
  const holding = async (scope: string) =>
    bearer(await key({ kind: "personal", scopes: [scope] }));
  const agentKey = await key({ kind: "agent", agent_id: agentId });
  await db.execute(sql`
    UPDATE surface_bindings SET ceiling_actions = ARRAY['session.read',
      'session.submit', 'session.control', 'session.approve']
    WHERE id = ${world.bindingId}::uuid`);
  // One private channel everyone is in, and one the starter alone is in.
  const PRIVATE = { in: "C0PRIVIN", out: "C0PRIVOUT" };
  const identityId = randomUUID();
  await db.insert(agentIdentities).values({
    id: identityId,
    workspaceId,
    agentId,
    provider: "slack_bot",
    installationId: world.installationId,
    externalPrincipalId: `B${world.installationId.slice(0, 8).toUpperCase()}`,
    credentialRef: `slack_app:${world.installationId}/slack_bot_token`,
    status: "active",
  });
  const onTeam = new Map<Caller, string>();
  for (const one of Object.values(people)) {
    const slackUserId = `U${randomUUID().slice(0, 8).toUpperCase()}`;
    onTeam.set(one, slackUserId);
    await db.insert(linkedAccounts).values({
      id: randomUUID(),
      workspaceId,
      userId: idOf(one),
      provider: "slack",
      externalTenant: HIDING_TEAM,
      externalUserId: slackUserId,
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    });
    await db.insert(slackPeopleKinds).values({
      installationId: world.installationId,
      slackUserId,
      kind: "member",
      seenAt: new Date(),
    });
  }
  for (const [channelId, members] of [
    [HIDING_CHANNEL, []],
    [PRIVATE.in, [...onTeam.values()]],
    [PRIVATE.out, [onTeam.get(people.starter) ?? ""]],
  ] as const) {
    await db.execute(sql`
      INSERT INTO slack_channel_member_cache (installation_id, channel_id,
        member_ids, fetched_at)
      VALUES (${world.installationId}::uuid, ${channelId},
        ${`{${members.join(",")}}`}::text[], now() + interval '1 day')`);
    if (channelId === HIDING_CHANNEL) continue;
    await db.execute(sql`
      INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
        installation_id, external_surface_id, surface_kind, mode, listen,
        ceiling_actions, ceiling_disclosure, status)
      SELECT gen_random_uuid(), workspace_id, agent_id, surface,
        installation_id, ${channelId}, 'private_channel', mode, listen,
        ceiling_actions, ceiling_disclosure, status
      FROM surface_bindings WHERE id = ${world.bindingId}::uuid`);
  }
  const privately = async (channelId: string) => {
    const { sessionId } = await hidingThread(
      db,
      world,
      "1700000000.000200",
      people.starter,
      channelId,
    );
    await db.insert(sessionShares).values({
      sessionId,
      ownerId: workspaceId,
      workspaceId,
      scope: "private_channel",
    });
    return sessionId;
  };

  const thread = await hidingThread(db, world, "1700000000.000100");
  await db.execute(sql`
    UPDATE conversation_turns
    SET slack_installation_id = ${world.installationId}::uuid,
      sources = ${JSON.stringify({
        direct: [
          {
            team_id: HIDING_TEAM,
            channel_id: HIDING_CHANNEL,
            ts: "1700000000.000100",
          },
        ],
        inherited: [],
      })}::jsonb
    WHERE id = ${thread.turnId}::uuid`);
  const dm = await hidingDm(db, world);
  const team = await openedSession(db, world, people.starter, null);
  // Each has a turn whose worker was lost, for one to go on from.
  const cutOff = {
    team: await openedSession(db, world, people.starter, null),
    alone: (await hidingDm(db, world)).sessionId,
  };
  await db
    .update(turns)
    .set({
      status: "failed",
      terminalReason: "worker_gone",
      endedAt: new Date(),
    })
    .where(inArray(turns.sessionId, [cutOff.team, cutOff.alone]));
  const byKey = await send<{ session_id: string }>(
    bearer(agentKey),
    "/sessions",
    { agent_id: agentId, message: "a message" },
  );
  const frozen = await openedSession(db, world, people.starter, null);
  await db.execute(sql`
    UPDATE sessions SET takeover_required_at = now()
    WHERE id = ${frozen}::uuid`);
  await send(
    signedIn.manager,
    `/agents/${agentId}/dm/settings`,
    { dm_enabled: true },
    "PUT",
  );
  const routines = createPostgresRoutineStore(db);
  const routineOf = async (by: Caller) => {
    const made = await routines.create(
      routineInput(
        { ...world, sessionId: team },
        {
          createdByUserId: idOf(by),
          channelId: HIDING_CHANNEL,
          nextRunAt: Date.now() + 86_400_000,
        },
      ),
    );
    return made.id;
  };

  const proposalId = randomUUID();
  await db.execute(sql`
    INSERT INTO task_proposals (id, workspace_id, agent_id, conversation_id,
      topic_id, turn_id, source_ts, draft, state, expires_at)
    VALUES (${proposalId}::uuid, ${workspaceId}::uuid, ${agentId}::uuid,
      ${thread.conversationId}::uuid, ${thread.topicId}::uuid,
      ${thread.turnId}::uuid, '1700000000.000100', ${JSON.stringify({
        goal: "fix it",
        doneWhen: "it is green",
        repository: null,
        offer: "Fix it",
      })}::jsonb, 'open', now() + interval '1 day')`);
  const followUps = { ...world, conversationId: thread.conversationId };
  const armed = await followUpArm(
    db,
    followUpArmInput(
      followUps,
      await followUpTurn(db, followUps, thread.topicId as never),
    ),
  );
  if (armed.outcome !== "armed") throw new Error(armed.outcome);

  /** A question of the session's first turn, which no worker holds open. */
  const ask = async (sessionId: string) => {
    const requestId = `req_${randomUUID()}`;
    await db.execute(sql`
      INSERT INTO pending_requests (request_id, session_id, turn_id,
        attempt_id, kind, payload, input_hash, expires_at, parked_at, tool)
      SELECT ${requestId}, ${sessionId}::uuid, id, 'attempt', 'permission',
        ${JSON.stringify(PERMISSION)}::jsonb, 'hash',
        now() + interval '1 hour', now(), 'Bash'
      FROM turns WHERE session_id = ${sessionId}::uuid AND sequence = 1`);
    return requestId;
  };
  const memoryFile = async (path: string) => {
    const id = randomUUID();
    const body = "what was learned\n";
    await db.execute(sql`
      INSERT INTO memory_folders (workspace_id, agent_id, kind, key)
      VALUES (${workspaceId}::uuid, ${agentId}::uuid, 'everyone', 'everyone')
      ON CONFLICT DO NOTHING`);
    await db.execute(sql`
      INSERT INTO memory_documents (id, workspace_id, scope, agent_id,
        folder_id, path, state)
      SELECT ${id}::uuid, workspace_id, 'folder', agent_id, id, ${path},
        'quarantined'
      FROM memory_folders
      WHERE agent_id = ${agentId}::uuid AND key = 'everyone'`);
    await db.execute(sql`
      INSERT INTO memory_revisions (document_id, revision, title, body,
        body_sha256, scan_status, author_user_id)
      VALUES (${id}::uuid, 1, ${path}, ${body},
        ${createHash("sha256").update(body).digest("hex")}, 'clean',
        ${idOf(people.manager)}::uuid)`);
    await db.execute(sql`
      UPDATE memory_documents SET current_revision = 1, state = 'active'
      WHERE id = ${id}::uuid`);
    return id;
  };
  const memoryFileId = await memoryFile("notes.md");
  const unplaced = await memoryFile("unplaced.md");
  await db.execute(sql`
    UPDATE memory_documents SET scope = 'agent', folder_id = NULL
    WHERE id = ${unplaced}::uuid`);
  await send(
    signedIn.manager,
    `/agents/${agentId}/memory/files/${memoryFileId}`,
    { revision: 1, body: "what was learned since\n" },
    "PUT",
  );
  await db.execute(sql`
    INSERT INTO memory_revisions (document_id, revision, title, body,
      body_sha256, scan_status, author_user_id)
    SELECT document_id, 3, title, body, body_sha256, 'quarantined',
      author_user_id
    FROM memory_revisions
    WHERE document_id = ${memoryFileId}::uuid AND revision = 2`);

  const ownDm = await hidingDm(db, world, people[own]);
  const ownTeamTalk = await hidingTeamTalk(db, {
    ...world,
    member: people[own],
  });
  const skill = async (name: string) => {
    const made = await send<{ version: { id: string } }>(
      // Whoever registers one does not review it.
      own === "primary" ? signedIn.owner : signedIn.primary,
      "/workspace/skills",
      {
        name,
        files: [
          {
            path: "SKILL.md",
            content_base64: btoa(
              `---\nname: ${name}\ndescription: what it does\n---\nDo it.\n`,
            ),
          },
        ],
      },
    );
    return made.version.id;
  };
  const talkOf = () => hidingTeamTalk(db, world, { thread: true });
  const hide = async (path: string, body: object) =>
    send<{ id: string }>(signedIn.primary, path, {
      conversation: (await talkOf()).topicId,
      ...body,
    });
  await send(signedIn.primary, "/assistant", {
    connection_id: connectionId,
    model: TEST_MODEL,
    usage: { scope: "workspace", teams: [] },
    monthly_budget_usd: 1,
  });
  const provider = await seedLoginProvider(db, {
    issuer: `https://${workspaceId}.example.invalid`,
  });
  const everyone = PEOPLE.map((one) => idOf(people[one]));
  const viewOnly = await openedSession(db, world, people.starter, null);
  await send(signedIn.starter, `/sessions/${viewOnly}/share`, {
    scope: "people",
    user_ids: everyone,
    view_only_user_ids: everyone,
  });
  const sessions = {
    team,
    channel: thread.sessionId,
    alone: dm.sessionId,
    byKey: byKey.session_id,
    frozen,
    viewOnly,
    privateIn: await privately(PRIVATE.in),
    privateOut: await privately(PRIVATE.out),
  };
  const requests: { [of in keyof typeof sessions]?: string } = {
    team: await ask(team),
    channel: await ask(sessions.channel),
    alone: await ask(sessions.alone),
    viewOnly: await ask(viewOnly),
    privateIn: await ask(sessions.privateIn),
    privateOut: await ask(sessions.privateOut),
  };
  const things = async (sessionId: string) => {
    const uploaded = await fetch(`${api}/v1/files`, {
      method: "POST",
      headers: { ...signedIn.starter, [UPLOAD_NAME_HEADER]: "a.txt" },
      body: "a",
    });
    const { id } = (await uploaded.json()) as { id: string };
    await send(signedIn.starter, `/sessions/${sessionId}/messages`, {
      message: "read it",
      file_ids: [id],
    });
    return {
      ...(await sessionThings(db, world, sessionId, idOf(people.starter))),
      "files/file_id": id,
    };
  };
  const made = {
    team: await things(team),
    channel: await things(thread.sessionId),
    alone: await things(dm.sessionId),
    byKey: {},
    frozen: {},
    viewOnly: await things(viewOnly),
    privateIn: await things(sessions.privateIn),
    privateOut: await things(sessions.privateOut),
  };
  await sessionThings(
    db,
    unseenWorld,
    await openedSession(db, unseenWorld, people.owner, null),
    idOf(people.owner),
  );
  await hidingThread(db, unseenWorld, "1700000000.000300", people.owner);
  const [app] = await db
    .select({ id: slackApps.id })
    .from(slackApps)
    .where(eq(slackApps.agentId, agentId));
  const [active] = await db
    .select({ versionId: agentReleases.versionId })
    .from(agentReleases)
    .where(eq(agentReleases.id, world.releaseId));
  if (!active) throw new Error("the agent runs nothing");
  const ids: Record<string, unknown> = {
    ...(await workspaceThings(db, world, {
      owner: idOf(people.primary),
      own: idOf(people[own]),
      photoOf: idOf(people.other),
    })),
    ...(await personThings(db, world, idOf(people[own]), ownDm, ownTeamTalk)),
    "login-providers/id": provider.id,
    "apps/app_id": app?.id,
    "versions/id": await skill("a-skill"),
    "identities/identity_id": identityId,
    "auto-mode-allow-rules/rule_id": (
      await send<{ rule: { id: string } }>(
        signedIn.primary,
        `/agents/${agentId}/auto-mode-allow-rules`,
        { text: "Reading is fine" },
      )
    ).rule.id,
    "api-connections/connection_id": (
      await send<{ id: string }>(
        signedIn.manager,
        `/agents/${agentId}/api-connections`,
        {
          name: "OF_THE_AGENT",
          hosts: [{ host: "api.example.com" }],
          fields: [
            { field_no: 1, env_name: "OF_THE_AGENT", placement: "bearer" },
          ],
        },
      )
    ).id,
    versionId: active.versionId,
    "providers/id": provider.id,
    "login-methods/provider_id": provider.id,
    "unplaced/document_id": unplaced,
    "hidden-conversations/id": (
      await hide("/workspace/hidden-conversations", {})
    ).id,
    deletion: (
      await hide("/workspace/conversation-deletions", { reason: "other" })
    ).id,
    ownRoutine: (
      await send<{ routine: { id: string } }>(
        signedIn[own],
        "/assistant/routines",
        {
          id: randomUUID(),
          name: "a routine",
          instructions: "look",
          schedule: { kind: "daily", time: "09:00" },
          time_zone: "Asia/Seoul",
        },
      )
    ).routine.id,
  };
  // A guest only now: the routine is one they made as a member.
  await db
    .update(slackPeopleKinds)
    .set({ kind: "guest" })
    .where(eq(slackPeopleKinds.slackUserId, onTeam.get(people.guest) ?? ""));

  return {
    ...world,
    connectionId,
    teamId,
    otherTeamId,
    people,
    credentials: {
      ...signedIn,
      anonymous: {} as Credential,
      personalKey: bearer(await key({ kind: "personal" })),
      agentKey: bearer(agentKey),
      read: await holding("sessions:read"),
      write: await holding("sessions:write"),
      control: await holding("sessions:control"),
      approve: await holding("sessions:approve"),
      recover: await holding("sessions:recover"),
    },
    unseen,
    sessions,
    cutOff,
    requests,
    wait: await armedWait(db, {
      ...world,
      asker: people.starter,
      sessionId: team,
    } as never),
    thread,
    dm,
    /** Each of two acts ends a conversation for whoever comes next. */
    talks: {
      hidden: await hidingTeamTalk(db, world),
      deleted: await hidingTeamTalk(db, world),
    },
    ownTeamTalk,
    routines: {
      starter: await routineOf(people.starter),
      teamMember: await routineOf(people.teamMember),
    },
    proposalId,
    followUp: armed.followUp.id,
    memoryFile: memoryFileId,
    /** What a link carries, which is all its bearer needs. */
    links: {
      reset: (
        await send<{ token: string }>(
          signedIn.primary,
          `/workspaces/${workspaceId}/members/${idOf(people.starter)}/password-reset`,
          { current_password: PASSWORD },
        )
      ).token,
      invite: (
        await send<{ invite_token: string }>(signedIn.primary, "/invites", {
          email: `${randomUUID()}@example.invalid`,
          role: "member",
        })
      ).invite_token,
    },
    keys: {
      own: (
        await key(
          { kind: "personal", scopes: ["sessions:read"] },
          signedIn[own],
        )
      ).key.id,
      agent: (await key({ kind: "agent", agent_id: agentId })).key.id,
      other: (
        await key(
          { kind: "personal", scopes: ["sessions:read"] },
          signedIn.other,
        )
      ).key.id,
    },
    /** Everyone's own one-to-one conversation with the agent. */
    dms: {
      [own]: ownDm,
    },
    made,
    ids,
  };
}

export type RoleWorld = Awaited<ReturnType<typeof roleWorld>>;
