import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { authorizeSlackInput } from "@werft-ai/chat-slack";
import {
  type AuthorizationDecision,
  clientMessageIdSchema,
  type ReadDmAgentResponse,
  scopesForRole,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { makeFixtureRelease, TEST_MODEL } from "@werft-ai/db/testing/spec-pins";
import {
  callerFor,
  createAuthorizationPolicy,
  createDirectMessageReadService,
  createDirectMessageWriteService,
  createSessionService,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";

// What each of three people gets from the real policy and stores, path by
// path. The letters are, in order, someone inside the agent (its managing
// team), someone its usage lets in, and someone outside both: o allowed, r
// role, p agent_private, n not_found, d dm_off.

const ws = randomUUID();
const TEAM = "T0REACH";
const APP = "A0REACH";
const installationId = randomUUID();
const PEOPLE = ["inside", "usage", "outside"] as const;
type Who = (typeof PEOPLE)[number];

let client: PGlite;
let db: Database;
let agentId: string;
let releaseId: string;
const users = {
  inside: randomUUID(),
  usage: randomUUID(),
  outside: randomUUID(),
};
// Makes the sessions the three neither made nor were named on.
const author = randomUUID();
const bindings = {
  public: randomUUID(),
  private: randomUUID(),
  dm: randomUUID(),
};
const conversationIds = {
  public: randomUUID(),
  private: randomUUID(),
  dm: randomUUID(),
};
const sessionIds = {
  public: randomUUID(),
  private: randomUUID(),
  dm: randomUUID(),
  web: randomUUID(),
  named: randomUUID(),
};
const links = { public: randomUUID(), private: randomUUID() };

// Who is in the private channel now.
let inChannel = true;
const channelMembers = {
  isMember: async () => inChannel,
  membership: async () =>
    inChannel ? ("member" as const) : ("not_member" as const),
  cachedMembership: async () =>
    inChannel ? ("member" as const) : ("not_member" as const),
  answerMembership: async () =>
    inChannel ? ("member" as const) : ("not_member" as const),
};

const policy = (
  guests: false | Partial<Parameters<typeof createAuthorizationPolicy>[0]> = {},
) =>
  createAuthorizationPolicy({
    ...guests,
    identity: schema.createDatabaseIdentityReader(db),
    agents: schema.createDatabaseAgentAuthority(db),
    sessions: schema.createPostgresSessionShareStore(db),
    channelMembers,
    conversations: schema.createPostgresConversationAccess(db, {
      members: { subject: async () => ({}) as never },
      channelMembers,
    }),
    bindings: schema.createPostgresSurfaceBindingStore(db),
  });

const webCaller = (userId: string) =>
  callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: ws,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    randomUUID(),
  );

const LETTERS: Record<string, string> = {
  ok: "o",
  role: "r",
  agent_private: "p",
  not_found: "n",
  dm_off: "d",
};
const letter = (decision: AuthorizationDecision) =>
  decision.outcome === "allow"
    ? "o"
    : (LETTERS[decision.reason_code] ?? decision.reason_code);

async function each(of: (who: Who) => Promise<string>): Promise<string> {
  let letters = "";
  for (const who of PEOPLE) letters += await of(who);
  return letters;
}

/** A service call as a letter: its error's reason, or its code. */
async function outcome(call: Promise<unknown>): Promise<string> {
  try {
    await call;
    return "o";
  } catch (error) {
    if (!(error instanceof SessionServiceError)) throw error;
    const details = error.details as { reason_code?: unknown } | undefined;
    const reason = details?.reason_code;
    if (typeof reason === "string") return LETTERS[reason] ?? reason;
    return error.code === "NOT_FOUND" ? "n" : error.code;
  }
}

const web = (
  who: Who,
  action: "session.submit" | "session.read" | "agent.read",
  resource:
    | { kind: "session"; id: string | null; release_id?: string }
    | { kind: "agent"; id: string },
) => {
  const caller = webCaller(users[who]);
  return policy().authorize({
    subject: caller.subject,
    action,
    resource: {
      owner_scope: ws,
      ...resource,
      ...(resource.kind === "session" && resource.id === null
        ? { agent_id: agentId }
        : {}),
    },
    request_id: caller.requestId,
  });
};

// The input as the Slack channel decides it, through the person's link.
async function slack(
  who: Who,
  channel: { id: string; dm: boolean },
  resource:
    | { kind: "surface_binding"; releaseId: string; channelChange?: true }
    | { kind: "session_link"; id: string },
) {
  const decided = await authorizeSlackInput(
    {
      authorization: policy(),
      agents: {
        resolveSlackEvent: async () => ({
          status: "resolved",
          workspaceId: ws,
          agentId,
          identity: { id: randomUUID(), revision: 1 },
          installationId,
          botUserId: "U0BOT",
        }),
      } as never,
      links: schema.createPostgresLinkedAccountStore(db),
      bindings: schema.createPostgresSurfaceBindingStore(db),
    },
    {
      event: { appId: APP, teamId: TEAM },
      user: { id: `U-${who}`, team_id: TEAM },
      action: "session.submit",
      channel,
      resource,
      requestId: randomUUID(),
      connectUrl: "https://werft.invalid/connect",
    },
  );
  if (decided.status !== "decided") throw new Error(decided.reason);
  return decided;
}

// A thread's follow-up is judged twice: on its link, then as a message to the
// link's session.
async function followUp(
  who: Who,
  channel: { id: string; dm: boolean },
  linkId: string,
  sessionId: string,
) {
  const first = await slack(who, channel, { kind: "session_link", id: linkId });
  if (first.decision.outcome !== "allow") return letter(first.decision);
  return letter(
    await policy().authorize({
      subject: first.subject,
      action: "session.submit",
      resource: { kind: "session", id: sessionId, owner_scope: ws },
      request_id: randomUUID(),
    }),
  );
}

const PUBLIC = { id: "C0OPEN", dm: false };
const PRIVATE = { id: "C0PRIV", dm: false };
const DM = { id: "D0REACH", dm: true };

function sessionService() {
  return createSessionService({
    place: { observe: async () => {} },
    authorization: policy(),
    catalog: { connections: {}, repositories: {} } as never,
    controls: {} as never,
    reader: { getSession: async () => null } as never,
    limits: {
      storageLimitBytes: 1e9,
      sessionCostLimitUsd: 100,
      sessionTokenLimit: null,
    },
    releases: {
      activeReleaseOf: async (_workspace: string, id: string) => id,
      activeReleaseOfAgent: async () => releaseId,
      resolveRelease: async (_workspace: string, id: string) => ({
        id,
        agent_id: agentId,
        approved_at: "2026-01-01T00:00:00.000Z",
        connection_id: "test-connection",
        repository_id: null,
        effective_tools: { tools: [], mcp: [] },
        runtime_config_snapshot: {},
        policy_pins: {},
      }),
      notRunnableReason: async () => null,
      agentGitHubSettings: async () => null,
      repositoryCeiling: async () => null,
    } as never,
    inputs: {
      async acceptInputAtomic(input) {
        return input.agentPrivate
          ? { outcome: "agent_private" }
          : {
              outcome: "accepted",
              response: {
                session_id: randomUUID(),
                turn_id: "1",
                receipt_id: randomUUID(),
                receipt_status: "accepted",
                status: "queued",
              } as never,
            };
      },
      async appendInputAtomic() {
        throw new Error("not a start");
      },
    },
  });
}

function dmService() {
  const { usageOf } = schema.createDatabaseAgentAuthority(db);
  return createDirectMessageWriteService({
    authorization: policy(),
    agents: {
      async get() {
        const [row] = (
          await client.query<{ dm_enabled: boolean }>(
            "SELECT dm_enabled FROM agents WHERE id = $1",
            [agentId],
          )
        ).rows;
        return { agent: { status: "active", ...row } } as never;
      },
    },
    usage: { usageOf },
    conversations: schema.createPostgresConversationStore(db),
    dms: schema.createPostgresDirectMessageReadStore(db),
    inputs: schema.createPostgresConversationInputStore(db),
    files: schema.createPostgresMessageFiles(db),
    drafts: schema.createPostgresWebTaskDrafts(db, null),
    turns: { start: async () => ({ outcome: "duplicate" }) },
    moves: {} as never,
    useAgain: async () => {},
  });
}

const dmReads = (guest = false) =>
  createDirectMessageReadService({
    authorization: policy(
      guest && {
        slackGuests: { enabled: async () => false },
        linkedSlack: {
          kindOf: async () => ({ kind: "guest", external: false }),
        },
      },
    ),
    agents: schema.createPostgresAgentStore(db),
    store: schema.createPostgresDirectMessageReadStore(db),
    talks: schema.createPostgresDmTalkReadStore(db),
    postTexts: { texts: async () => new Map() },
    catalog: { connections: {} },
    runtimeKinds: [],
    channelNames: async () => new Set(),
  });

/** All that one person is told of an agent over their own DM with it. */
async function told(userId: string, id: string, guest = false) {
  const reads = dmReads(guest);
  const caller = webCaller(userId);
  const query = { limit: 50 };
  return {
    agent: await reads.readAgent(caller, id).catch((error: unknown) => {
      if (!(error instanceof SessionServiceError)) throw error;
      const { code, message, retryable, details } = error;
      return { code, message, retryable, details };
    }),
    topics: await reads.listTopics(caller, id, query),
    messages: await reads.listMessages(caller, id, query),
    talk: await reads.readTalk(caller, id, query),
    threads: await reads.listThreads(caller, id, query),
  };
}

const postDm = (who: Who) =>
  outcome(
    dmService().post(webCaller(users[who]), agentId, async () => ({
      topic_id: null,
      client_message_id: clientMessageIdSchema.parse(`web-${randomUUID()}`),
      body: "hello",
    })),
  );

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as Database;
  releaseId = await makeFixtureRelease(db, {
    workspaceId: ws,
    model: TEST_MODEL,
    card: { capabilities: { tools: ["Read"], mcp: null, forbidden: [] } },
  });
  agentId = (
    await client.query<{ agent_id: string }>(
      "SELECT agent_id FROM agent_releases WHERE id = $1",
      [releaseId],
    )
  ).rows[0]?.agent_id as string;

  for (const [who, id] of [...Object.entries(users), ["author", author]]) {
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
      [id, `${id}@example.invalid`],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [ws, id],
    );
    await client.query(
      "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, verified_via, verified_at) VALUES ($1, $2, $3, 'slack', $4, $5, 'slack_oidc', now())",
      [randomUUID(), ws, id, TEAM, `U-${who}`],
    );
  }
  const join = (teamId: string, userId: string) =>
    client.query(
      "INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role) VALUES ($1, $2, $3, $4, 'manager')",
      [randomUUID(), ws, teamId, userId],
    );
  const managingTeam = await fixtureTeam(db, ws);
  const usageTeam = randomUUID();
  await client.query(
    "INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, 'users')",
    [usageTeam, ws],
  );
  await client.query("UPDATE agents SET managing_team_id = $2 WHERE id = $1", [
    agentId,
    managingTeam,
  ]);
  await join(managingTeam, users.inside);
  await join(usageTeam, users.usage);
  await client.query(
    "INSERT INTO agent_usage (agent_id, workspace_id, scope) VALUES ($1, $2, 'private') ON CONFLICT (agent_id) DO UPDATE SET scope = 'private'",
    [agentId, ws],
  );
  await client.query(
    "INSERT INTO agent_usage_targets (agent_id, workspace_id, team_id) VALUES ($1, $2, $3)",
    [agentId, ws, usageTeam],
  );

  await db.insert(schema.slackInstallations).values({
    id: installationId,
    workspaceId: ws,
    appId: APP,
    teamId: TEAM,
  });
  for (const [id, channelId, surfaceKind] of [
    [bindings.public, "C0OPEN", "public_channel"],
    [bindings.private, "C0PRIV", "private_channel"],
    [bindings.dm, null, "dm"],
  ] as const) {
    await db.insert(schema.surfaceBindings).values({
      id,
      workspaceId: ws,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: channelId,
      surfaceKind,
      mode: "on",
      ceilingActions: ["session.read", "session.submit"],
      ceilingDisclosure: "full",
    });
  }
  for (const [id, channelId] of [
    [conversationIds.public, "C0OPEN"],
    [conversationIds.private, "C0PRIV"],
  ] as const) {
    await db.insert(schema.channelContexts).values({
      id: randomUUID(),
      workspaceId: ws,
      teamId: TEAM,
      channelId,
    });
    await db.insert(schema.conversations).values({
      id,
      workspaceId: ws,
      agentId,
      kind: "channel",
      teamId: TEAM,
      channelId,
    });
  }
  await db.insert(schema.conversations).values({
    id: conversationIds.dm,
    workspaceId: ws,
    agentId,
    kind: "dm",
    personUserId: author,
  });

  for (const [id, parent, share] of [
    [sessionIds.public, conversationIds.public, null],
    [sessionIds.private, conversationIds.private, "private_channel"],
    [sessionIds.dm, conversationIds.dm, "private"],
    [sessionIds.web, null, null],
    [sessionIds.named, null, "people"],
  ] as const) {
    await db.insert(schema.sessions).values({
      id,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      createdByUserId: author,
      parentConversationId: parent,
      agentReleaseId: releaseId,
      // A live session needs a spec pin; no decision reads the status.
      status: "stopped",
    });
    if (share === null) continue;
    await db.insert(schema.sessionShares).values({
      sessionId: id,
      ownerId: ws,
      workspaceId: ws,
      scope: share,
    });
  }
  await db.insert(schema.sessionShareTargets).values(
    PEOPLE.map((who) => ({
      id: randomUUID(),
      workspaceId: ws,
      sessionId: sessionIds.named,
      userId: users[who],
    })),
  );
  for (const [id, bindingId, channelId, sessionId] of [
    [links.public, bindings.public, "C0OPEN", sessionIds.public],
    [links.private, bindings.private, "C0PRIV", sessionIds.private],
  ] as const) {
    await db.insert(schema.sessionLinks).values({
      id,
      workspaceId: ws,
      ownerId: ws,
      sessionId,
      installationId,
      surfaceBindingId: bindingId,
      surfaceRef: `${channelId}:1.0`,
      channelId,
      threadId: "1.0",
      openedByTs: "1.0",
      agentId,
      releaseId,
    });
  }
});

afterAll(async () => {
  await client.close();
});

describe("who reaches an agent, path by path", () => {
  test("web × start: the policy's reason, and what the API answers", async () => {
    expect(
      await each(async (who) =>
        letter(
          await web(who, "session.submit", {
            kind: "session",
            id: null,
            release_id: releaseId,
          }),
        ),
      ),
    ).toBe("oop");
    expect(
      await each((who) =>
        outcome(
          sessionService().createSession(webCaller(users[who]), {
            idempotencyKey: randomUUID(),
            body: { agent_release_id: releaseId, message: "hello" },
          }),
        ),
      ),
    ).toBe("oon");
  });

  test.each([
    ["public_channel", PUBLIC, "oop"],
    ["private_channel", PRIVATE, "oop"],
    ["dm", DM, "oop"],
  ])("%s × start from Slack", async (_place, channel, letters) => {
    expect(
      await each(async (who) =>
        letter(
          (await slack(who, channel, { kind: "surface_binding", releaseId }))
            .decision,
        ),
      ),
    ).toBe(letters);
  });

  test.each([
    ["public_channel", conversationIds.public, true, "oop"],
    ["private_channel, a member", conversationIds.private, true, "oon"],
    ["private_channel, not a member", conversationIds.private, false, "nnn"],
  ])(
    "%s × start from a conversation (task.spawn)",
    async (_place, id, member, letters) => {
      inChannel = member;
      const spawned = await each(async (who) => {
        const caller = webCaller(users[who]);
        return letter(
          await policy().authorize({
            subject: caller.subject,
            action: "task.spawn",
            resource: { kind: "conversation", id, owner_scope: ws },
            request_id: caller.requestId,
          }),
        );
      });
      inChannel = true;
      expect(spawned).toBe(letters);
    },
  );

  test("public_channel × continue: another's session, from its Slack thread", async () => {
    expect(
      await each((who) =>
        followUp(who, PUBLIC, links.public, sessionIds.public),
      ),
    ).toBe("oop");
  });

  test("private_channel × continue: from its Slack thread", async () => {
    expect(
      await each((who) =>
        followUp(who, PRIVATE, links.private, sessionIds.private),
      ),
    ).toBe("oop");
  });

  test("web × continue: a session the person was named on", async () => {
    expect(
      await each(async (who) =>
        letter(
          await web(who, "session.submit", {
            kind: "session",
            id: sessionIds.named,
          }),
        ),
      ),
    ).toBe("oop");
  });

  test.each([
    ["public_channel", sessionIds.public, true, "oon"],
    ["private_channel, a member", sessionIds.private, true, "oon"],
    ["private_channel, not a member", sessionIds.private, false, "nnn"],
    ["dm, another person's", sessionIds.dm, true, "nnn"],
    ["web", sessionIds.web, true, "onn"],
    ["web, named on it", sessionIds.named, true, "ooo"],
  ])("%s × view_session", async (_place, id, member, letters) => {
    inChannel = member;
    const seen = await each(async (who) =>
      letter(await web(who, "session.read", { kind: "session", id })),
    );
    inChannel = true;
    expect(seen).toBe(letters);
  });

  // Whoever goes on with a session may stop its running turn; the rest of its
  // control stays with those inside the agent, but for a private channel's
  // members and the people a share names, as before.
  test.each([
    ["public_channel", sessionIds.public, true, "oon", "orn"],
    ["private_channel, a member", sessionIds.private, true, "oon", "oon"],
    ["private_channel, not a member", sessionIds.private, false, "nnn", "nnn"],
    ["dm, another person's", sessionIds.dm, true, "nnn", "nnn"],
    ["web", sessionIds.web, true, "onn", "onn"],
    ["web, named on it", sessionIds.named, true, "ooo", "ooo"],
  ])(
    "%s × interrupt and control",
    async (_place, id, member, interrupt, control) => {
      inChannel = member;
      const may = (
        action: "session.control" | "session.submit",
        as: { session_act?: "interrupt" | "control"; github_write?: true } = {},
      ) =>
        each(async (who) => {
          const caller = webCaller(users[who]);
          return letter(
            await policy().authorize({
              subject: caller.subject,
              action,
              resource: { kind: "session", id, owner_scope: ws, ...as },
              request_id: caller.requestId,
            }),
          );
        });
      const interrupts = await may("session.control", {
        session_act: "interrupt",
      });
      // An act no one named is not an interrupt.
      const controls = await may("session.control");
      // Submits that are no message: a recovery decided, a write to GitHub.
      // Someone the agent is private to is told that instead.
      const submits = [
        await may("session.submit", { session_act: "control" }),
        await may("session.submit", { github_write: true }),
      ];
      inChannel = true;
      expect([interrupts, controls]).toEqual([interrupt, control]);
      const submit = control.replace(/o$/, "p");
      expect(submits).toEqual([submit, submit]);
    },
  );

  test.each([
    ["public_channel", PUBLIC],
    ["private_channel", PRIVATE],
  ])("%s × a routine or the listening there", async (_place, channel) => {
    expect(
      await each(async (who) =>
        letter(
          (
            await slack(who, channel, {
              kind: "surface_binding",
              releaseId,
              channelChange: true,
            })
          ).decision,
        ),
      ),
    ).toBe("orp");
  });

  test("web × list_manage and list_callable", async () => {
    expect(
      await each(async (who) =>
        letter(await web(who, "agent.read", { kind: "agent", id: agentId })),
      ),
    ).toBe("onn");
    const store = schema.createPostgresAgentStore(db);
    const callable = () =>
      each(async (who) => {
        const listed = await store.listUsable(
          ws,
          { userId: users[who], keyAgentId: null },
          { after: null, size: 10 },
        );
        return listed.some((row) => row.agent.id === agentId) ? "o" : "n";
      });
    expect(await callable()).toBe("oon");
    await client.query(
      "UPDATE agents SET status = 'archived', deleted_at = now(), deleted_by = $2 WHERE id = $1",
      [agentId, users.inside],
    );
    expect(await callable()).toBe("nnn");
    await client.query(
      "UPDATE agents SET status = 'active', deleted_at = NULL, deleted_by = NULL WHERE id = $1",
      [agentId],
    );
  });

  test("who each person is to it, private or open, published or not", async () => {
    const { usageOf } = schema.createDatabaseAgentAuthority(db);
    const relations = () =>
      Promise.all(
        PEOPLE.map(async (who) => {
          const read = await usageOf(ws, agentId, {
            userId: users[who],
            role: "member",
            keyAgentId: null,
          });
          return read.relation;
        }),
      );
    const setScope = (scope: "private" | "workspace") =>
      client.query("UPDATE agent_usage SET scope = $2 WHERE agent_id = $1", [
        agentId,
        scope,
      ]);
    expect(await relations()).toEqual(["manager", "member", null]);
    await setScope("workspace");
    expect(await relations()).toEqual(["manager", "member", "member"]);
    // Before publication only its owners are inside, and no one else uses it.
    await client.query(
      "UPDATE agents SET active_release_id = NULL, activation_revision = -1 WHERE id = $1",
      [agentId],
    );
    expect(await relations()).toEqual(["manager", null, null]);
    await client.query(
      "UPDATE agents SET active_release_id = $2, activation_revision = 0 WHERE id = $1",
      [agentId, releaseId],
    );
    await setScope("private");
  });

  test("dm × read: the agent over the person's own DM, for whoever may use it, and as one never there to anyone else", async () => {
    await client.query(
      "INSERT INTO agent_admins (workspace_id, agent_id, user_id) VALUES ($1, $2, $3)",
      [ws, agentId, author],
    );
    const manager = await told(author, agentId);
    await client.query("DELETE FROM agent_admins WHERE agent_id = $1", [
      agentId,
    ]);
    const inside = await told(users.inside, agentId);
    const usage = await told(users.usage, agentId);
    expect(inside.agent).toMatchObject({ id: agentId, activation: "active" });
    expect(inside.topics.dm_enabled).toBe(true);
    expect(usage).toEqual(inside);
    expect(manager.agent).toEqual(inside.agent);

    const missing = await told(users.outside, randomUUID());
    expect(missing.agent).toMatchObject({ code: "NOT_FOUND" });
    expect(missing.topics.dm_enabled).toBe(false);
    expect(await told(users.outside, agentId)).toEqual(missing);
    // A guest while the workspace lets none in, whatever their team may use.
    expect(await told(users.usage, agentId, true)).toEqual(missing);

    // Use that ends, and a publication taken back, count from the next read.
    await client.query("DELETE FROM agent_usage_targets WHERE agent_id = $1", [
      agentId,
    ]);
    expect(await told(users.usage, agentId)).toEqual(missing);
    expect(await told(users.inside, agentId)).toEqual(inside);
    await client.query(
      "INSERT INTO agent_usage_targets (agent_id, workspace_id, team_id) SELECT $1, $2, id FROM member_teams WHERE workspace_id = $2 AND name = 'users'",
      [agentId, ws],
    );
    await client.query(
      "UPDATE agents SET active_release_id = NULL, activation_revision = -1 WHERE id = $1",
      [agentId],
    );
    expect(await told(users.usage, agentId)).toEqual(missing);
    await client.query(
      "UPDATE agents SET active_release_id = $2, activation_revision = 0 WHERE id = $1",
      [agentId, releaseId],
    );
    expect(await told(users.usage, agentId)).toEqual(inside);
  });

  test("dm × read: every team whose people see its sessions, to one outside them too", async () => {
    const agent = async () =>
      (await told(users.usage, agentId)).agent as ReadDmAgentResponse;
    const { rows } = await client.query<{ team_id: string; name: string }>(
      "SELECT a.team_id, t.name FROM agent_admin_teams a JOIN member_teams t ON t.id = a.team_id WHERE a.agent_id = $1",
      [agentId],
    );
    const added = rows[0] as (typeof rows)[number];
    const { audience_teams, managing_team_name } = await agent();
    expect(audience_teams).toEqual([managing_team_name as string, added.name]);
    await client.query("DELETE FROM agent_admin_teams WHERE agent_id = $1", [
      agentId,
    ]);
    expect((await agent()).audience_teams).toEqual([
      managing_team_name as string,
    ]);
    await client.query(
      "INSERT INTO agent_admin_teams (workspace_id, agent_id, team_id) VALUES ($1, $2, $3)",
      [ws, agentId, added.team_id],
    );
  });

  test("dm × read: that the agent was stopped and when, not by whom or why", async () => {
    await client.query(
      "UPDATE agents SET status = 'paused', emergency_stopped_at = now(), emergency_stopped_by = $2, emergency_stop_reason = 'why' WHERE id = $1",
      [agentId, users.inside],
    );
    const { agent } = await told(users.usage, agentId);
    expect(agent).toMatchObject({
      status: "paused",
      emergency_stop: { stopped_at: expect.any(String) },
    });
    expect(
      Object.keys((agent as ReadDmAgentResponse).emergency_stop ?? {}),
    ).toHaveLength(1);
    await client.query(
      "UPDATE agents SET status = 'active', emergency_stopped_at = NULL, emergency_stopped_by = NULL, emergency_stop_reason = NULL WHERE id = $1",
      [agentId],
    );
  });

  test("dm × continue: the person's own web DM, on and off", async () => {
    expect(await each(postDm)).toBe("oon");
    await client.query("UPDATE agents SET dm_enabled = false WHERE id = $1", [
      agentId,
    ]);
    expect(await each(postDm)).toBe("ddn");
    await client.query("UPDATE agents SET dm_enabled = true WHERE id = $1", [
      agentId,
    ]);
  });
});
