import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  callTool,
  handoffSessions,
  passOf,
} from "../apps/control-host/src/testing/handoffs.ts";
import { releaseIn } from "../apps/control-host/src/testing/releases.ts";
import {
  type AccessCase,
  ASSISTANT_CONNECTIONS,
  type AskedBy,
  CASES,
  CONNECTIONS_BY_ASKER,
  type Connection,
  type Folder,
  OUTGOING,
  OVERLAPS,
  type Readers,
} from "../apps/docs/src/lib/access-by-place.ts";
import {
  type AuthorizationAction,
  CONFIRMED_HAND_OFF_REQUEST_TOOL,
  GITHUB_LINK_TENANT,
  type SessionId,
  type SessionShareScope,
  scopesForRole,
} from "../packages/contracts/src/index.ts";
import { createPostgresSessionShareStore } from "../packages/db/src/access-control/session-shares.ts";
import { accountsUsedIn } from "../packages/db/src/extensions/mcp/agent-workspace-mcp.ts";
import { createHandoffConfirmationStore } from "../packages/db/src/handoffs/handoff-confirmations.ts";
import {
  createPostgresEgressForwardRead,
  createPostgresSessionToolsStore,
  createPostgresSlackGuestSetting,
  createPostgresWorkspaceMcpEgressStore,
} from "../packages/db/src/index.ts";
import type { Database } from "../packages/db/src/queries.ts";
import * as schema from "../packages/db/src/schema.ts";
import {
  insertEgressBundleEntries,
  placedBundle,
} from "../packages/db/src/sessions/egress-destinations.ts";
import { memoryNow } from "../packages/db/src/sessions/memory-turns.ts";
import { runningMcpTurn } from "../packages/db/src/sessions/session-mcp-audience.ts";
import { slackSessionPlaceParticipation } from "../packages/db/src/surface/session-slack-place.ts";
import { createPostgresThreadPostStore } from "../packages/db/src/surface/thread-posts.ts";
import { managedAllAlong } from "../packages/db/src/testing/fixture-team.ts";
import { idOf, person, teamPerson } from "../packages/db/src/testing/people.ts";
import { databasePolicy } from "../packages/db/src/testing/policy.ts";
import { routineInput } from "../packages/db/src/testing/routines.ts";
import {
  makeFixtureRelease,
  releaseAgent,
  sessionPinColumns,
} from "../packages/db/src/testing/spec-pins.ts";
import { createMcpConnections } from "../packages/platform/src/access-control/index.ts";
import { createAgentPublicWebReadService } from "../packages/platform/src/agents/agent-public-web-read.ts";
import { workspaceMcpToolPermission } from "../packages/platform/src/catalog/mcp-tool-decision.ts";
import { createApiConnectionService } from "../packages/platform/src/extensions/api-connections/service.ts";
import { createAgentGitHubService } from "../packages/platform/src/github/service/agent-github-service.ts";
import { HAND_OFF_TOOL } from "../packages/platform/src/handoffs/handoff-tool-names.ts";
import { THREAD_POST_REQUEST_TOOL } from "../packages/platform/src/index.ts";
import {
  on,
  type Person,
  reason,
  WORKSPACE,
} from "../packages/platform/src/testing/decision-world.ts";
import { createEgressDestinationService } from "../packages/platform/src/workers/egress-destinations-service.ts";
import { createWorkspaceMcpEgress } from "../packages/platform/src/workers/mcp-egress/workspace-mcp-egress.ts";
import { createSessionToolsGate } from "../packages/platform/src/workers/session-tools-gate.ts";
import { approvalInputHash } from "../packages/runtime-core/src/index.ts";
import { testCaller } from "../packages/testkit/src/callers.ts";
import { migratedPGlite } from "../packages/testkit/src/pglite.ts";

// Every cell of the page about what an agent uses where, asked of the product:
// a session is stored as each place leaves it, and the MCP egress, the memory
// of its turn and the policy answer for it. The expected answers are
// access-by-place.ts, which the page prints.

const TEAM = "T1";
const SERVER = { id: randomUUID(), name: "tracker" };
const URL_OF_SERVER = "https://tracker.example.com/mcp";
const TOOL = `mcp__${SERVER.name}__look`;
const startServers = {
  servers: [{ ...SERVER, url: URL_OF_SERVER, tools: [TOOL] }],
};

let client: PGlite;
let db: Database;
let statements = 0;
let releaseId: string;
let agentId: string;
let giver: { releaseId: string; agentId: string };
let installationId: string;
/** The same Slack team's, of the agent that is handed work there. */
let receiverInstallationId: string;
/** `inside` and `added` are on the agent's two teams; the rest are on none. */
let people: Record<
  "inside" | "added" | "owner" | "outside" | "chosen" | "other",
  string
>;
let chosenTeam: string;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, {
    schema,
    logger: {
      logQuery: () => {
        statements += 1;
      },
    },
  }) as unknown as Database;
  releaseId = await releaseIn(db, WORKSPACE);
  agentId = (await releaseAgent(db, releaseId)).agentId;
  const member = async (role: "member" | "owner" = "member") =>
    idOf(await person(db, WORKSPACE, role));
  people = {
    inside: await teamPerson(db, WORKSPACE),
    added: await member(),
    owner: await member("owner"),
    outside: await member(),
    chosen: await member(),
    other: await member(),
  };
  const team = async (name: string, ...members: string[]) => {
    const id = randomUUID();
    await db
      .insert(schema.memberTeams)
      .values({ id, workspaceId: WORKSPACE, name });
    for (const userId of members) {
      await db.insert(schema.memberTeamMembers).values({
        id: randomUUID(),
        workspaceId: WORKSPACE,
        teamId: id,
        userId,
      });
    }
    return id;
  };
  await db.insert(schema.agentAdminTeams).values({
    workspaceId: WORKSPACE,
    agentId,
    teamId: await team("added", people.added),
  });
  chosenTeam = await team("chosen", people.chosen);
  // The agent that hands work on is run by a team inside the other one.
  const givingRelease = await releaseIn(db, WORKSPACE);
  giver = {
    releaseId: givingRelease,
    agentId: (await releaseAgent(db, givingRelease)).agentId,
  };
  await managedAllAlong(db, giver.agentId, await team("giving", people.inside));
  await db.update(schema.agents).set({ memoryAccess: "read_write" });
  await db
    .update(schema.workspaces)
    .set({ settings: { shared_channel_tools: true } as never })
    .where(eq(schema.workspaces.id, WORKSPACE));

  installationId = randomUUID();
  await db.insert(schema.slackInstallations).values({
    id: installationId,
    workspaceId: WORKSPACE,
    appId: "A0DOCS",
    teamId: TEAM,
    status: "verified",
    botUserId: "UBOT",
    verifiedAt: new Date(),
  });
  receiverInstallationId = randomUUID();
  await db.insert(schema.slackInstallations).values({
    id: receiverInstallationId,
    workspaceId: WORKSPACE,
    appId: "A0RECEIVER",
    teamId: TEAM,
    status: "verified",
    botUserId: "URECEIVER",
    verifiedAt: new Date(),
  });
  await db.insert(schema.slackPeopleKinds).values(
    [
      { slackUserId: "U1", kind: "member" as const },
      { slackUserId: "U2", kind: "guest" as const },
    ].map((one) => ({ ...one, installationId, seenAt: new Date() })),
  );
  await db
    .insert(schema.slackPeopleReads)
    .values({ installationId, readAt: new Date() });

  await db.insert(schema.workspaceMcpServers).values({
    ...SERVER,
    workspaceId: WORKSPACE,
    url: URL_OF_SERVER,
    authKind: "oauth",
    oauth: {} as never,
    acceptedAuthKinds: ["bearer", "oauth"],
    toolDefault: "allow_all",
    tools: [{ name: "look", description: null }],
  });
  for (const subject of [
    "workspace",
    `agent:${agentId}`,
    ...Object.values(people).map((id) => `user:${id}`),
  ]) {
    await db.insert(schema.workspaceMcpConnections).values({
      serverId: SERVER.id,
      subject,
      authKind: subject === "workspace" ? null : "bearer",
      state: "active",
      generation: 1,
      connectedAt: new Date(),
      toolList: {
        tools: [{ name: "look", description: null, readOnly: true }],
        skipped: 0,
        unlistable: null,
        incomplete: null,
        generation: 1,
        readAt: new Date().toISOString(),
      },
    });
  }
}, 60_000);
afterAll(() => client.close());

type Channel = { channelId: string; bindingId: string; conversationId: string };
type Session = {
  id: string;
  attemptId: string;
  /** Who started it; null for one no person did. */
  starter: string | null;
  privateChannel?: string;
};

let channels = 0;
async function channel(
  kind: "public_channel" | "private_channel",
  set: Partial<typeof schema.surfaceBindings.$inferInsert> = {},
  guest = false,
): Promise<Channel> {
  channels += 1;
  const channelId = `C${channels}`;
  const bindingId = randomUUID();
  const conversationId = randomUUID();
  await db.insert(schema.surfaceBindings).values({
    id: bindingId,
    workspaceId: WORKSPACE,
    agentId,
    surface: "slack",
    installationId,
    externalSurfaceId: channelId,
    surfaceKind: kind,
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
    externalSharedAt: new Date(),
    ...set,
  });
  await db.insert(schema.slackChannelMemberCache).values({
    installationId,
    channelId,
    memberIds: guest ? ["U1", "U2"] : ["U1"],
    fetchedAt: new Date(),
  });
  await db.insert(schema.channelContexts).values({
    id: randomUUID(),
    workspaceId: WORKSPACE,
    teamId: TEAM,
    channelId,
  });
  await db.insert(schema.conversations).values({
    id: conversationId,
    workspaceId: WORKSPACE,
    agentId: set.agentId ?? agentId,
    kind: "channel",
    teamId: TEAM,
    channelId,
  });
  return { channelId, bindingId, conversationId };
}

const byPerson = (userId: string) => ({
  requesterKind: "user",
  requesterId: userId,
  requesterAuth: { method: "web_session", web_session_id: randomUUID() },
});
const byMember = (userId: string) => ({
  requesterKind: "user",
  requesterId: userId,
  requesterAuth: {
    method: "slack_link",
    installation_id: randomUUID(),
    linked_account_id: randomUUID(),
    linked_account_revision: 1,
    slack_user_kind: "member",
  },
});

/** A session with its first turn running, seen by `scope`. */
async function session(input: {
  scope: SessionShareScope;
  starter: string | null;
  asked: Partial<typeof schema.turns.$inferInsert>;
  row?: Partial<typeof schema.sessions.$inferInsert>;
}): Promise<Session> {
  const id = randomUUID();
  const attemptId = randomUUID();
  await db.insert(schema.sessions).values({
    id,
    ownerId: WORKSPACE,
    workspaceId: WORKSPACE,
    repoUrl: "https://example.invalid/repo.git",
    branch: "main",
    ...sessionPinColumns(),
    agentReleaseId: releaseId,
    createdByUserId: input.starter,
    workspaceMcpStart: startServers,
    ...input.row,
  });
  await db.insert(schema.sessionShares).values({
    sessionId: id,
    ownerId: WORKSPACE,
    workspaceId: WORKSPACE,
    scope: input.scope,
  });
  await db.insert(schema.turns).values({
    sessionId: id,
    sequence: 1,
    message: "first",
    status: "running",
    attemptId,
    startedAt: new Date(),
    textAuthors: [],
    ...input.asked,
  });
  return { id, attemptId, starter: input.starter };
}

/** The session's next turn, on the run that took the last one or a new one. */
async function nextTurn(
  of: Session,
  sequence: number,
  asked: Partial<typeof schema.turns.$inferInsert>,
  attemptId: string = randomUUID(),
): Promise<Session> {
  await db
    .update(schema.turns)
    .set({ status: "completed" })
    .where(eq(schema.turns.sessionId, of.id));
  await db.insert(schema.turns).values({
    sessionId: of.id,
    sequence,
    message: "next",
    status: "running",
    attemptId,
    startedAt: new Date(),
    textAuthors: [],
    ...asked,
  });
  return { ...of, attemptId };
}

const web = (scope: SessionShareScope, starter: string) =>
  session({ scope, starter, asked: byPerson(starter) });

async function chosen(scope: "people" | "team") {
  const made = await web(scope, people.inside);
  await db.insert(schema.sessionShareTargets).values({
    id: randomUUID(),
    workspaceId: WORKSPACE,
    sessionId: made.id,
    ...(scope === "people"
      ? { userId: people.chosen }
      : { teamId: chosenTeam }),
  });
  return made;
}

const dms = new Map<string, string>();
async function dm(starter: string) {
  const conversationId = dms.get(starter) ?? randomUUID();
  if (!dms.has(starter)) {
    dms.set(starter, conversationId);
    await db.insert(schema.conversations).values({
      id: conversationId,
      workspaceId: WORKSPACE,
      agentId,
      kind: "dm",
      personUserId: starter,
    });
  }
  return session({
    scope: "private",
    starter,
    asked: byPerson(starter),
    row: { parentConversationId: conversationId },
  });
}

/** A session a channel's thread asked for, which answers there. */
async function inThread(
  of: Channel,
  scope: SessionShareScope,
  starter: string | null = people.outside,
  asked: Partial<typeof schema.turns.$inferInsert> = byMember(people.outside),
  by = { agentId, releaseId },
): Promise<Session> {
  const made = await session({
    scope,
    starter,
    asked,
    row: {
      parentConversationId: of.conversationId,
      agentReleaseId: by.releaseId,
    },
  });
  await db.insert(schema.sessionLinks).values({
    id: randomUUID(),
    workspaceId: WORKSPACE,
    ownerId: WORKSPACE,
    sessionId: made.id,
    installationId,
    surfaceBindingId: of.bindingId,
    surfaceRef: `slack:${TEAM}:${of.channelId}:100.1`,
    channelId: of.channelId,
    threadId: "100.1",
    openedByTs: "100.1",
    ...by,
    role: "primary",
    muted: false,
    createdBy: null,
  });
  return scope === "private_channel"
    ? { ...made, privateChannel: of.conversationId }
    : made;
}

const inPublic = async (
  set: Parameters<typeof channel>[1],
  guest = false,
  asked?: Parameters<typeof inThread>[3],
) =>
  inThread(
    await channel("public_channel", set, guest),
    "workspace",
    people.outside,
    asked,
  );
const inPrivate = async (agentAccount: boolean) =>
  inThread(
    await channel("private_channel", { agentAccount }),
    "private_channel",
  );

async function routine(
  kind: "public_channel" | "private_channel",
  agentAccount: boolean,
) {
  const at = await channel(kind, { agentAccount });
  const id = randomUUID();
  const { nextRunAt: _, ...input } = routineInput(
    { workspaceId: WORKSPACE, agentId, installationId, sessionId: "" },
    { id, channelId: at.channelId, createdByUserId: people.inside },
  );
  await db.insert(schema.routines).values({ ...input, state: "on" });
  const made = await inThread(
    at,
    kind === "private_channel" ? "private_channel" : "workspace",
    null,
    { requesterKind: "routine", requesterId: id, requesterAuth: null },
  );
  await db.insert(schema.routineRuns).values({
    id: randomUUID(),
    routineId: id,
    scheduledAt: new Date(),
    state: "open",
    sessionId: made.id,
    turnSequence: 1,
  });
  return made;
}

/** Work the other agent's session hands on with its tool, as it is opened. */
async function handedFrom(source: Session): Promise<Session> {
  const channelMembers = async () => "member" as const;
  const sessions = handoffSessions(db, {
    authorization: databasePolicy(db, {
      channelMembers: {
        isMember: async () => true,
        membership: channelMembers,
        cachedMembership: channelMembers,
        answerMembership: channelMembers,
      },
    }),
  });
  const { text, isError } = await callTool(
    db,
    { sessions },
    source.id as SessionId,
    HAND_OFF_TOOL,
    { agent_id: agentId, title: "Look", request: "Look at it." },
  );
  if (isError) throw new Error(text);
  await passOf(db, sessions).runOnce();
  const [made] = await db
    .select({ id: schema.sessions.id })
    .from(schema.sessions)
    .where(eq(schema.sessions.handedFromSessionId, source.id));
  if (made === undefined) throw new Error("the work was not opened");
  await db
    .update(schema.sessions)
    .set({ workspaceMcpStart: startServers })
    .where(eq(schema.sessions.id, made.id));
  const attemptId = randomUUID();
  await db
    .update(schema.turns)
    .set({ status: "running", attemptId, startedAt: new Date() })
    .where(eq(schema.turns.sessionId, made.id));
  return { ...made, attemptId, starter: source.starter };
}

const handedOnWeb = async (scope: SessionShareScope, starter: string) =>
  handedFrom(
    await session({
      scope,
      starter,
      asked: byPerson(starter),
      row: { agentReleaseId: giver.releaseId },
    }),
  );

/** From a channel the other agent is in; `account` is this one's switch there. */
async function handedInChannel(
  kind: "public_channel" | "private_channel",
  account: boolean | "not in it",
  starter = people.outside,
  guest = false,
) {
  // The other agent's own switch says the opposite: it is not the one asked.
  const at = await channel(
    kind,
    { agentId: giver.agentId, agentAccount: account !== true },
    guest,
  );
  if (account !== "not in it") {
    await db.insert(schema.surfaceBindings).values({
      id: randomUUID(),
      workspaceId: WORKSPACE,
      agentId,
      surface: "slack",
      installationId: receiverInstallationId,
      externalSurfaceId: at.channelId,
      surfaceKind: kind,
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
      externalSharedAt: new Date(),
      agentAccount: account,
    });
  }
  const isPrivate = kind === "private_channel";
  const source = await inThread(
    at,
    isPrivate ? "private_channel" : "workspace",
    starter,
    // The turn is a person's who linked their Slack account, or signed in.
    byPerson(starter),
    giver,
  );
  const made = await handedFrom(source);
  return isPrivate ? { ...made, privateChannel: at.conversationId } : made;
}

async function byKey(maker: string, kind: "personal" | "agent") {
  const id = randomUUID();
  await db.insert(schema.apiKeys).values({
    id,
    keyHash: Buffer.from(id),
    ownerId: WORKSPACE,
    workspaceId: WORKSPACE,
    kind,
    createdByUserId: maker,
    ...(kind === "agent" ? { agentId } : {}),
  });
  return session({
    scope: "workspace",
    starter: kind === "personal" ? maker : null,
    asked: { requesterKind: "api_key", requesterId: id },
    row: { createdByApiKeyId: id },
  });
}

/** Each row's sessions: more than one where the page says they are the same. */
const SCENES: Record<string, Record<string, () => Promise<Session>>> = {
  "mine.inside": {
    "a session only they see": () => web("private", people.inside),
    "a DM": () => dm(people.inside),
    "of the added team": () => web("private", people.added),
    "a workspace owner's": () => web("private", people.owner),
  },
  "mine.outside": {
    "a session only they see": () => web("private", people.outside),
    "a DM": () => dm(people.outside),
  },
  "team.inside": { "on the web": () => web("workspace", people.inside) },
  "team.outside": { "on the web": () => web("workspace", people.outside) },
  "chosen.any": {
    people: () => chosen("people"),
    "a team": () => chosen("team"),
  },
  "public_channel.account_on": {
    "its own switch": () => inPublic({ agentAccount: true }),
  },
  "public_channel.account_off": { "never set": () => inPublic({}) },
  "private_channel.account_on": {
    "its own switch": () => inPrivate(true),
    "a routine's": () => routine("private_channel", true),
  },
  "private_channel.account_off": {
    "its own switch": () => inPrivate(false),
    "a routine's": () => routine("private_channel", false),
  },
  "outsiders.guest": {
    "the agent's account on": () => inPublic({ agentAccount: true }, true),
  },
  "outsiders.tools_off": {
    "the agent's account on": () =>
      inPublic({ externalShared: true, agentAccount: true }),
  },
  "outsiders.tools_on": {
    "the agent's account on": () =>
      inPublic({
        externalShared: true,
        sharedTools: true,
        agentAccount: true,
      }),
  },
  "routine.account_on": { public: () => routine("public_channel", true) },
  "routine.account_off": { public: () => routine("public_channel", false) },
  "handed.inside": {
    "from a session only they see": () => handedOnWeb("private", people.inside),
    "from a team's session": () => handedOnWeb("workspace", people.inside),
  },
  "handed.outside": {
    "from a session only they see": () =>
      handedOnWeb("private", people.outside),
    "from a team's session": () => handedOnWeb("workspace", people.outside),
  },
  "handed.account_on": {
    "from a public channel": () => handedInChannel("public_channel", true),
    "from a private channel": () => handedInChannel("private_channel", true),
    "asked by someone inside": () =>
      handedInChannel("public_channel", true, people.inside),
  },
  "handed.account_off": {
    "from a public channel": () => handedInChannel("public_channel", false),
    "from a private channel": () => handedInChannel("private_channel", false),
    "from a public channel a guest is in, though its account is on": () =>
      handedInChannel("public_channel", true, people.inside, true),
    "from a private channel a guest is in, though its account is on": () =>
      handedInChannel("private_channel", true, people.inside, true),
    "from a public channel it is not in": () =>
      handedInChannel("public_channel", "not in it", people.inside),
    "from a private channel it is not in": () =>
      handedInChannel("private_channel", "not in it", people.inside),
  },
  "api_key.personal_inside": {
    key: () => byKey(people.inside, "personal"),
  },
  "api_key.agent_inside": { key: () => byKey(people.inside, "agent") },
  "api_key.agent_outside": { key: () => byKey(people.outside, "agent") },
  "api_key.personal_outside": {
    key: () => byKey(people.outside, "personal"),
  },
};

const tools = createSessionToolsGate({
  placeOf: (of) => createPostgresSessionToolsStore(db).placeOf(of),
  observePlace: { observe: async () => {} } as never,
});

/** Whose connection a call of the session goes out on; a refusal's reason. */
async function goesOutOn({ id, attemptId }: Session) {
  let used = null as Connection | null;
  const refusals: string[] = [];
  const store = createPostgresWorkspaceMcpEgressStore(db);
  const connections = createMcpConnections({
    facts: store,
    tools,
    agentAccount: {
      guestsIn: async (_workspace, _agent, channelId) =>
        (await slackSessionPlaceParticipation.readByMembersOnly(db, {
          installationId,
          channelId,
        }))
          ? "absent"
          : "present",
      pause: async () => {},
    },
    credentialFor: async (_workspace, _server, subject) => {
      used = subject.kind === "user" ? "mine" : subject.kind;
      return { kind: "none" };
    },
  });
  const decision = await createWorkspaceMcpEgress({
    store: {
      ...store,
      recordRefusal: async (record) => {
        refusals.push(String(record.result.reason));
        return record.id;
      },
      recordCall: async () => "recorded",
    },
    connections,
  })({ sessionId: id, attemptId }, {
    server: SERVER.name,
    registeredUpstream: true,
    toolInput: true,
    rpc: { method: "tools/call", tool: TOOL.split("__")[2] ?? "" },
  } as never);
  if (decision?.kind === "granted") return { used, refused: null };
  return { used: null, refused: refusals[0] ?? "no server" };
}

const setConnections = (
  state: "active" | "none" | "needs_reauth",
  subject?: string,
) =>
  db
    .update(schema.workspaceMcpConnections)
    .set({ state, reauthReason: state === "needs_reauth" ? "expired" : null })
    .where(
      subject === undefined
        ? undefined
        : eq(schema.workspaceMcpConnections.subject, subject),
    );
const subjectOf = (connection: Connection, { starter }: Session) =>
  connection === "mine"
    ? `user:${starter}`
    : connection === "agent"
      ? `agent:${agentId}`
      : "workspace";

/** The connections in the order used, each taken away once it was. */
async function connectionsOf(of: Session): Promise<Connection[]> {
  const order: Connection[] = [];
  try {
    for (;;) {
      const { used } = await goesOutOn(of);
      if (used === null) return order;
      order.push(used);
      await setConnections("none", subjectOf(used, of));
    }
  } finally {
    await setConnections("active");
  }
}

const FOLDERS = {
  everyone: "everyone",
  team: "team",
  person: "me",
  channel: "channel",
  shared_channel: "outsiders",
} as const satisfies Record<string, Folder>;

async function memoryOf({ id }: Session) {
  const [row] = await db
    .select({ session: schema.sessions, turn: schema.turns })
    .from(schema.turns)
    .innerJoin(schema.sessions, eq(schema.sessions.id, schema.turns.sessionId))
    .where(and(eq(schema.turns.sessionId, id), eq(schema.turns.sequence, 1)));
  if (row === undefined) throw new Error("no turn");
  const { read, write } = await memoryNow(
    db,
    { ...row, prepended: [], quoted: null },
    slackSessionPlaceParticipation,
  );
  return {
    reads: read.map(({ key }) => FOLDERS[key.kind]),
    writes: write === null ? null : FOLDERS[write.key.kind],
  };
}

/** Whether `userId` sees the session, using these agents and in its channel or not. */
async function sees(
  { id, privateChannel }: Session,
  userId: string,
  { uses = [agentId, giver.agentId], inChannel = true } = {},
) {
  const store = createPostgresSessionShareStore(db);
  const found = await reason("outside", "session.read", on("session", id), {
    sessions: {
      ...store,
      // The policy asks as its own cast's member; the store is told who it is.
      visibleTo: (owner, session, viewer) =>
        store.visibleTo(owner, session, {
          ...viewer,
          userId,
          privateChannels:
            inChannel && privateChannel !== undefined ? [privateChannel] : [],
        }),
    },
    agents: { usableAgents: async () => uses },
    channelMembers: { isMember: async () => inChannel },
  });
  return found === "ok";
}

const INSIDE = ["inside", "added", "owner"] as const;
type Who = keyof typeof people;
/** Who each word of the page names, besides the one who started it. */
const NAMED: Record<Exclude<Readers, "both_agents">, readonly Who[]> = {
  me: [],
  starter_and_inside: INSIDE,
  inside: INSIDE,
  starter_and_chosen: ["chosen"],
  agent_users: ["inside", "added", "owner", "outside", "chosen", "other"],
  channel_members: ["inside", "added", "owner", "outside", "chosen", "other"],
};

async function readersOf(of: Session): Promise<Who[]> {
  const found: Who[] = [];
  for (const [who, id] of Object.entries(people) as [Who, string][]) {
    if (await sees(of, id)) found.push(who);
  }
  return found;
}

const everyCase = CASES.flatMap(({ id, ...answer }) =>
  Object.keys(SCENES[id] ?? { "no scene": null }).map(
    (scene): [string, string, AccessCase] => [id, scene, answer],
  ),
);

test("every case of the page is asked, and no other", () => {
  expect(Object.keys(SCENES).sort()).toEqual(CASES.map(({ id }) => id).sort());
});

test.each(everyCase)(
  "%s: %s",
  async (id, scene, expected) => {
    const made = await SCENES[id]?.[scene]?.();
    if (made === undefined) throw new Error("no such scene");
    expect({
      connections: await connectionsOf(made),
      ...(await memoryOf(made)),
    }).toEqual({
      connections: [...expected.connections],
      reads: [...expected.reads],
      writes: expected.writes,
    });

    const readers = await readersOf(made);
    const starter = (Object.keys(people) as Who[]).filter(
      (who) => people[who] === made.starter,
    );
    if (expected.readers === "both_agents") {
      // Whoever reads what it was handed on from, using the agent that does it.
      expect(readers).toEqual(expect.arrayContaining(starter));
      for (const who of readers) {
        expect(await sees(made, people[who], { uses: [giver.agentId] })).toBe(
          false,
        );
      }
      const [row] = await db
        .select({ from: schema.sessions.handedFromSessionId })
        .from(schema.sessions)
        .where(eq(schema.sessions.id, made.id));
      expect(await readersOf({ ...made, id: row?.from ?? "" })).toEqual(
        readers,
      );
      return;
    }
    const named = NAMED[expected.readers];
    expect(readers).toEqual(
      (Object.keys(people) as Who[]).filter(
        (who) => named.includes(who) || starter.includes(who),
      ),
    );
    const both = { uses: [], inChannel: false };
    const door =
      expected.readers === "agent_users"
        ? { ...both, inChannel: true }
        : expected.readers === "channel_members"
          ? { inChannel: false }
          : null;
    // The door of a channel holds whoever started it there too.
    if (door !== null) {
      for (const who of readers) {
        expect(await sees(made, people[who], door)).toBe(false);
      }
    }
  },
  30_000,
);

/** The sessions of `CONNECTIONS_BY_ASKER`, each asked for by its starter. */
const ASKED_PLACES: Record<string, () => Promise<Session>> = {
  "mine.inside": () => web("private", people.inside),
  "mine.outside": () => web("private", people.outside),
  "dm.inside": () => dm(people.inside),
  "team.inside": () => web("workspace", people.inside),
  "team.outside": () => web("workspace", people.outside),
  "chosen.people": () => chosen("people"),
  "public_channel.account_on": () => inPublic({ agentAccount: true }),
  "public_channel.account_off": () => inPublic({ agentAccount: false }),
  "public_channel.account_paused": () =>
    inPublic({ agentAccount: true, agentAccountGuestPausedAt: new Date() }),
  "public_channel.guest": () => inPublic({ agentAccount: true }, true),
  "private_channel.account_on": () => inPrivate(true),
  "shared_channel.tools_on": () =>
    inPublic({ externalShared: true, sharedTools: true, agentAccount: true }),
  "shared_channel.tools_off": () =>
    inPublic({ externalShared: true, agentAccount: true }),
};

async function keyOf(maker: string) {
  const id = randomUUID();
  await db.insert(schema.apiKeys).values({
    id,
    keyHash: Buffer.from(id),
    ownerId: WORKSPACE,
    workspaceId: WORKSPACE,
    kind: "personal",
    createdByUserId: maker,
  });
  return { requesterKind: "api_key", requesterId: id, requesterAuth: null };
}

let comments = 0;
/** A comment on GitHub by `writer`, or by someone who linked no account. */
async function commentOf({ id, starter }: Session, writer: string | null) {
  comments += 1;
  const mentionId = randomUUID();
  await db.insert(schema.githubMentions).values({
    id: mentionId,
    workspaceId: WORKSPACE,
    githubRepositoryId: 77,
    repositoryId: "sample-app",
    number: 7,
    source: "comment",
    commentId: comments,
    authorId: comments,
    authorLogin: "mina",
    state: "working",
    agentId,
    sessionId: id,
    turnSequence: 1,
  });
  if (writer !== null) {
    await db
      .delete(schema.linkedAccounts)
      .where(
        and(
          eq(schema.linkedAccounts.userId, writer),
          eq(schema.linkedAccounts.provider, "github"),
        ),
      );
    await db.insert(schema.linkedAccounts).values({
      id: randomUUID(),
      workspaceId: WORKSPACE,
      userId: writer,
      provider: "github",
      externalTenant: GITHUB_LINK_TENANT,
      externalUserId: String(comments),
      verifiedVia: "github_oauth",
      verifiedAt: new Date(),
    });
  }
  return {
    requesterKind: "agent",
    requesterId: agentId,
    requesterAuth: {
      method: "github_mention",
      mention_id: mentionId,
      root: {
        requester_kind: "user",
        requester_id: starter,
        requester_auth: byPerson(starter ?? "").requesterAuth,
        mention_id: mentionId,
        via: [],
      },
    },
  };
}

const writtenBy = (id: string) => ({
  textAuthors: [{ kind: "user", id }] as never,
});

/** What the running turn holds of whose request it is, or the turn after it. */
const ASKED: Record<AskedBy, (of: Session) => Promise<Session>> = (() => {
  const as =
    (
      turn: (
        of: Session,
      ) =>
        | Partial<typeof schema.turns.$inferInsert>
        | Promise<Partial<typeof schema.turns.$inferInsert>>,
    ) =>
    async (of: Session) => {
      await db
        .update(schema.turns)
        .set(await turn(of))
        .where(eq(schema.turns.sessionId, of.id));
      return of;
    };
  return {
    starter: async (of) => of,
    inside: as(() => byPerson(people.added)),
    outside: as(() => byPerson(people.other)),
    words_inside: as(() => writtenBy(people.added)),
    words_outside: as(() => writtenBy(people.other)),
    guest: as(() => ({
      ...byMember(people.other),
      requesterAuth: {
        ...byMember(people.other).requesterAuth,
        slack_user_kind: "guest",
      },
    })),
    key_inside: as(() => keyOf(people.inside)),
    key_outside: as(() => keyOf(people.other)),
    routine: as(() => ({
      requesterKind: "routine",
      requesterId: randomUUID(),
      requesterAuth: null,
    })),
    comment_inside: as((of) => commentOf(of, people.inside)),
    comment_outside: as((of) => commentOf(of, people.other)),
    comment_unknown: as((of) => commentOf(of, null)),
    agent_itself: (of) =>
      nextTurn(
        of,
        2,
        { requesterKind: "agent", requesterId: agentId, requesterAuth: null },
        of.attemptId,
      ),
  };
})();

/** Whose accounts the running turn's tools are listed by, in order. */
async function listedFor({ id, attemptId }: Session): Promise<Connection[]> {
  const [row] = await db
    .select()
    .from(schema.sessions)
    .where(eq(schema.sessions.id, id));
  if (row === undefined) throw new Error("no session");
  const used = await accountsUsedIn(
    db,
    releaseId,
    runningMcpTurn(db, slackSessionPlaceParticipation, row, attemptId),
  );
  return (used.get(SERVER.id) ?? []).map((account) =>
    account === "own" ? "mine" : account,
  );
}

test.each(
  Object.entries(CONNECTIONS_BY_ASKER).flatMap(([place, askers]) =>
    (Object.entries(askers) as [AskedBy, readonly Connection[]][]).map(
      ([asker, expected]) => [place, asker, expected] as const,
    ),
  ),
)(
  "%s, asked by %s",
  async (place, asker, expected) => {
    const made = await ASKED_PLACES[place]?.();
    if (made === undefined) throw new Error("no such place");
    const asked = await ASKED[asker](made);
    expect(await connectionsOf(asked)).toEqual([...expected]);
    // The tools a turn is listed are those of the same accounts. It asks Slack
    // nothing, and lists them where the call itself is then refused.
    if (expected.length > 0 && place !== "public_channel.guest") {
      expect(await listedFor(asked)).toEqual([...expected]);
    }
  },
  30_000,
);

/** The statements one call takes, until its credential is asked for. */
const STATEMENTS: Record<string, number> = {
  "mine.inside": 34,
  "mine.outside": 34,
  "dm.inside": 36,
  "team.inside": 29,
  "team.outside": 29,
  "chosen.people": 25,
  "public_channel.account_on": 30,
  "public_channel.account_off": 28,
  "public_channel.account_paused": 28,
  "public_channel.guest": 30,
  "private_channel.account_on": 30,
  "shared_channel.tools_on": 28,
  "shared_channel.tools_off": 28,
};

test("a call reads the database as often as written down, which only goes down", async () => {
  const counted: Record<string, number> = {};
  for (const [place, made] of Object.entries(ASKED_PLACES)) {
    const of = await made();
    statements = 0;
    await goesOutOn(of);
    counted[place] = statements;
  }
  expect(counted).toEqual(STATEMENTS);
}, 30_000);

test("the agent's account is not used once someone outside spoke, though someone inside started it", async () => {
  for (const scope of ["private", "workspace"] as const) {
    const made = await web(scope, people.inside);
    await db
      .update(schema.turns)
      .set(byPerson(people.outside))
      .where(eq(schema.turns.sessionId, made.id));
    expect(await connectionsOf(made)).toEqual(["workspace"]);
    const again = byPerson(people.inside);
    const sameRun = await nextTurn(made, 2, again, made.attemptId);
    expect(await connectionsOf(sameRun)).toEqual(["workspace"]);
    const newRun = await nextTurn(made, 3, again);
    expect((await connectionsOf(newRun)).slice(-2)).toEqual([
      "agent",
      "workspace",
    ]);
  }
});

test("what changes while a turn runs holds from its next call on: a guest who joins, an allow taken back, a person who left, a server turned off", async () => {
  const at = await channel("public_channel", { agentAccount: true });
  const inChannel = await inThread(at, "workspace");
  expect((await goesOutOn(inChannel)).used).toBe("agent");
  await db
    .update(schema.slackChannelMemberCache)
    .set({ memberIds: ["U1", "U2"] })
    .where(eq(schema.slackChannelMemberCache.channelId, at.channelId));
  expect((await goesOutOn(inChannel)).used).toBe("workspace");

  // Opened from the channel's thread, for its person alone.
  const own = await web("private", people.added);
  const threadTs = "200.1";
  await db.insert(schema.threadPersonalSessions).values({
    sessionId: own.id,
    workspaceId: WORKSPACE,
    agentId,
    installationId,
    channelId: at.channelId,
    threadTs,
    requesterUserId: people.added,
    postMode: "allow",
  });
  const choose = (chosen: "allow" | "decline", turnSequence: number) =>
    db.insert(schema.mcpAccountAsks).values({
      id: randomUUID(),
      workspaceId: WORKSPACE,
      agentId,
      serverId: SERVER.id,
      sessionId: inChannel.id,
      turnSequence,
      requesterUserId: people.added,
      requesterSlackUserId: "UADDED",
      slackTeamId: TEAM,
      slackChannelId: at.channelId,
      slackThreadTs: threadTs,
      offered: ["allow", "decline"],
      state: "chosen",
      chosen,
      remember: false,
      openedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      chosenAt: new Date(Date.now() + turnSequence * 1_000),
    });
  expect((await goesOutOn(own)).used).toBe("agent");
  await choose("allow", 1);
  expect((await goesOutOn(own)).used).toBe("mine");
  await choose("decline", 2);
  expect((await goesOutOn(own)).used).toBe("agent");

  const mine = await web("private", people.added);
  expect((await goesOutOn(mine)).used).toBe("mine");
  const left = (disabledAt: Date | null) =>
    db
      .update(schema.memberships)
      .set({ disabledAt })
      .where(eq(schema.memberships.userId, people.added));
  await left(new Date());
  expect((await goesOutOn(mine)).used).toBe("workspace");
  await left(null);
  expect((await goesOutOn(mine)).used).toBe("mine");

  await db
    .insert(schema.agentWorkspaceMcpServersOff)
    .values({ agentId, workspaceId: WORKSPACE, serverId: SERVER.id });
  expect(await goesOutOn(mine)).toEqual({
    used: null,
    refused: "workspace_server_unavailable",
  });
  await db.delete(schema.agentWorkspaceMcpServersOff);
  expect((await goesOutOn(mine)).used).toBe("mine");
});

test("no guest and no one of another organization calls an agent in Slack, even where the workspace let guests before", async () => {
  await db
    .update(schema.workspaces)
    .set({
      settings: {
        shared_channel_tools: true,
        slack_guest_enabled: true,
      } as never,
    })
    .where(eq(schema.workspaces.id, WORKSPACE));
  const [linked] = await db
    .insert(schema.linkedAccounts)
    .values({
      id: randomUUID(),
      workspaceId: WORKSPACE,
      userId: people.outside,
      provider: "slack",
      externalTenant: TEAM,
      externalUserId: "UASKS",
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    })
    .returning();
  const calls = async (kind: "member" | "guest" | "external") => {
    const { reason_code } = await databasePolicy(db, {
      slackGuests: createPostgresSlackGuestSetting(db),
    }).authorize({
      subject: {
        principal: {
          kind: "installation",
          id: installationId,
          owner_id: WORKSPACE,
          workspace_id: WORKSPACE,
          scopes: [...scopesForRole("member")],
        },
        actor_user_id: people.outside,
        linked_account: { id: linked?.id, revision: linked?.revision },
        surface: {
          kind: "slack",
          slack_user_kind: kind,
          agent_id: agentId,
          ceiling: { actions: ["session.submit"], disclosure: "full" },
        },
      },
      action: "session.submit",
      resource: {
        kind: "session",
        id: null,
        agent_id: agentId,
        release_id: releaseId,
        owner_scope: WORKSPACE,
      },
      request_id: randomUUID(),
    } as never);
    return reason_code;
  };
  expect(await calls("member")).toBe("ok");
  expect(await calls("guest")).toBe("guest_disabled");
  expect(await calls("external")).toBe("external_user");
});

test("what a guest or someone of another organization wrote, in what a member asks, keeps every connection from that run and from what the agent carries on by itself, until a member asks again", async () => {
  for (const standing of ["guest", "external"] as const) {
    const made = await inPublic(
      { externalShared: true, sharedTools: true },
      false,
      {
        ...byMember(people.outside),
        textAuthors: [
          { kind: "slack_user", id: "U2", team_id: TEAM, standing },
        ] as never,
      },
    );
    expect(await connectionsOf(made)).toEqual([]);
    const member = byMember(people.outside);
    const sameRun = await nextTurn(made, 2, member, made.attemptId);
    expect(await connectionsOf(sameRun)).toEqual([]);
    const byItself = await nextTurn(made, 3, {
      requesterKind: "agent",
      requesterId: agentId,
      requesterAuth: null,
    });
    expect(await connectionsOf(byItself)).toEqual([]);
    const askedAgain = await nextTurn(made, 4, member);
    expect(await connectionsOf(askedAgain)).toEqual(["workspace"]);
  }
});

test("a private channel or group DM with someone from outside in it reads and writes that channel's folder for outside alone", async () => {
  for (const [set, guest] of [
    [{}, true],
    [{ externalShared: true }, false],
  ] as const) {
    // A group DM is bound as a private channel is.
    const made = await inThread(
      await channel("private_channel", set, guest),
      "private_channel",
    );
    expect(await memoryOf(made)).toEqual({
      reads: ["outsiders"],
      writes: "outsiders",
    });
  }
});

test("a connection to be signed in to again: the next is used in place of a person's own, and the call stops on another", async () => {
  const made = await web("private", people.inside);
  const answers: Record<string, string> = {};
  for (const [connection, missing] of [
    ["mine", []],
    ["agent", ["mine"]],
    ["workspace", ["mine", "agent"]],
  ] as const) {
    for (const one of missing) {
      await setConnections("none", subjectOf(one, made));
    }
    await setConnections("needs_reauth", subjectOf(connection, made));
    const { used, refused } = await goesOutOn(made);
    answers[connection] =
      used !== null
        ? "next"
        : refused === "oauth_needs_reauth"
          ? "stops"
          : `${refused}`;
    await setConnections("active");
  }
  await setConnections("none", subjectOf("mine", made));
  expect((await goesOutOn(made)).used).toBe(
    OVERLAPS.not_connected === "next" ? "agent" : null,
  );
  await setConnections("active");
  expect(answers).toEqual({
    mine: OVERLAPS.own_needs_sign_in,
    agent: OVERLAPS.agent_needs_sign_in,
    workspace: OVERLAPS.workspace_needs_sign_in,
  });
});

test("the assistant uses its person's own account, and the company's only where a server takes none", async () => {
  const release = await makeFixtureRelease(db, {
    workspaceId: WORKSPACE,
    assistant: true,
  });
  const { requesterKind, requesterId, requesterAuth } = byPerson(people.inside);
  const root = {
    requester_kind: requesterKind,
    requester_id: requesterId,
    requester_auth: requesterAuth,
    via: [],
  };
  const asked = {
    "in person": byPerson(people.inside),
    "by a routine of theirs": {
      requesterKind: "agent",
      requesterId: null,
      requesterAuth: {
        method: "person_routine",
        routine_id: randomUUID(),
        root,
      },
    },
  };
  const setAuthKind = (authKind: "oauth" | "none") =>
    db
      .update(schema.workspaceMcpServers)
      .set({ authKind, acceptedAuthKinds: null })
      .where(eq(schema.workspaceMcpServers.id, SERVER.id));
  const used: Record<string, unknown> = {};
  for (const [how, by] of Object.entries(asked)) {
    const made = await session({
      scope: "private",
      starter: people.inside,
      asked: by as never,
      row: { agentReleaseId: release },
    });
    const takes_account = await connectionsOf(made);
    await setAuthKind("none");
    used[how] = { takes_account, takes_none: await connectionsOf(made) };
    await setAuthKind("oauth");
  }
  expect(used).toEqual({
    "in person": ASSISTANT_CONNECTIONS,
    "by a routine of theirs": ASSISTANT_CONNECTIONS,
  });
});

test("a tool is blocked by the first of its rules that says anything", () => {
  const by = {
    agent: "agent",
    not_turned_on: "not_turned_on",
    admin: "owner",
    server_default: "server_default",
  };
  const blocker = (
    choice: "allow" | "block" | undefined,
    agent: string[],
    off: string[] = [],
  ) => {
    const rules = {
      toolDefault: "read_only",
      readOnly: [],
      choices: choice === undefined ? {} : { write: choice },
      off,
    };
    const { blocker: found } = workspaceMcpToolPermission(rules, "write", {
      blocked: agent,
      asks: [],
    });
    return found === null ? null : by[found as keyof typeof by];
  };
  const [first, second, third, last] = OVERLAPS.tool;
  expect(blocker("allow", ["write"], ["write"])).toBe(first);
  expect(blocker("allow", [], ["write"])).toBe(second);
  expect(blocker("block", [])).toBe(third);
  expect(blocker("allow", [])).toBeNull();
  expect(blocker(undefined, [])).toBe(last);
});

test("an answer that goes to several places reads what all may, and writes nothing", async () => {
  // The person's own session, whose posts go to a channel's thread.
  const made = await web("private", people.inside);
  const { channelId } = await channel("private_channel", {
    agentAccount: true,
  });
  expect(await memoryOf(made)).toEqual({
    reads: ["everyone", "team", "me"],
    writes: "me",
  });
  await db.insert(schema.threadPersonalSessions).values({
    sessionId: made.id,
    workspaceId: WORKSPACE,
    agentId,
    installationId,
    channelId,
    threadTs: "100.1",
    requesterUserId: people.inside,
    postMode: "review",
  } as never);
  expect(OVERLAPS.several_places.reads).toBe("common");
  expect(await memoryOf(made)).toEqual({
    reads: ["everyone"],
    writes: OVERLAPS.several_places.writes,
  });
});

/** The session's attempt as a worker holds it, and its egress trace ID. */
async function held({ id, attemptId }: Session) {
  const executionId = `exec-${id}`;
  const later = new Date(Date.now() + 3_600_000);
  await db.insert(schema.executions).values({
    id: executionId,
    sessionId: id,
    backend: "local_docker",
    generation: 1,
    desiredState: "running",
    observedState: "running",
  });
  await db.insert(schema.attempts).values({
    id: attemptId,
    sessionId: id,
    executionId,
    leaseEpoch: 0,
    executionGeneration: 0,
    authRevision: 0,
    state: "running",
    leaseExpiresAt: later,
  });
  const tokenHash = Buffer.from(attemptId);
  await db.insert(schema.workerCredentials).values({
    tokenHash,
    attemptId,
    purpose: "egress_report",
    binding: "10.0.0.1",
    expiresAt: later,
  });
  return tokenHash;
}

/** `userId` allows one call of `tool` with this input. */
async function allows(
  { id, attemptId }: Session,
  userId: string,
  tool: string,
  input: Record<string, string>,
) {
  const requestId = randomUUID();
  const [turn] = await db
    .select({ id: schema.turns.id })
    .from(schema.turns)
    .where(eq(schema.turns.sessionId, id));
  const now = new Date();
  await db.insert(schema.pendingRequests).values({
    requestId,
    sessionId: id,
    turnId: turn?.id ?? 0,
    attemptId,
    kind: "permission",
    toolUseId: requestId,
    tool,
    payload: { kind: "permission", tool, input },
    inputHash: approvalInputHash(tool, input),
    expiresAt: new Date(now.getTime() + 3_600_000),
    resolvedAt: now,
    answeredAt: now,
    answer: { decision: "allow" },
    allowSubject: {
      principal: {
        kind: "user",
        id: userId,
        workspace_id: WORKSPACE,
        role: "member",
        scopes: [],
      },
      surface: { kind: "web" },
    },
  });
  return requestId;
}

test("what the person's own account found is posted to a thread once they allow that very text, each time", async () => {
  await db.insert(schema.slackApps).values({
    id: randomUUID(),
    workspaceId: WORKSPACE,
    kind: "agent",
    agentId,
    state: "creating",
    appId: "A0DOCS",
    redirectUrl: "https://example.test",
  });
  await db.insert(schema.linkedAccounts).values({
    id: randomUUID(),
    workspaceId: WORKSPACE,
    userId: people.inside,
    provider: "slack",
    externalTenant: TEAM,
    externalUserId: "U1",
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
  const { channelId } = await channel("public_channel");
  const made = await web("private", people.inside);
  await held(made);
  await db.insert(schema.threadPersonalSessions).values({
    sessionId: made.id,
    workspaceId: WORKSPACE,
    agentId,
    installationId,
    channelId,
    threadTs: "100.1",
    requesterUserId: people.inside,
    postMode: "allow",
  } as never);
  const post = (text: string) =>
    createPostgresThreadPostStore(db).post({
      sessionId: made.id,
      attemptId: made.attemptId,
      requestId: `req_${randomUUID()}`,
      text,
    });
  expect(OUTGOING.own_account_answer.happens).toBe("asked_each_time");
  for (const text of ["The first.", "The second."]) {
    expect(await post(text)).toBe("unapproved");
    await allows(made, people.other, THREAD_POST_REQUEST_TOOL, { text });
    expect(await post(text)).toBe("unapproved");
    await allows(made, people.inside, THREAD_POST_REQUEST_TOOL, { text });
    expect(await post(text)).toBe("posted");
  }
});

test("a session that used the person's own account asks them once for each agent it hands work to", async () => {
  const made = await web("private", people.inside);
  const awaiting = (to: string) =>
    createHandoffConfirmationStore(db, (_held, error) => {
      throw error;
    }).awaiting(made.id, { agentId: to });
  expect(await awaiting(giver.agentId)).toEqual([]);
  await db.insert(schema.receipts).values({
    id: randomUUID(),
    ownerId: WORKSPACE,
    operation: "call_mcp",
    status: "accepted",
    targetRef: { session_id: made.id },
    result: { connection_owner: "user", connection_user_id: people.inside },
  } as never);
  expect(OUTGOING.own_account_handoff.happens).toBe("asked_once_per_agent");
  expect(await awaiting(giver.agentId)).toEqual([people.inside]);
  const requestId = await allows(
    made,
    people.inside,
    CONFIRMED_HAND_OFF_REQUEST_TOOL,
    { agent_id: giver.agentId, title: "Look", request: "Look at it." },
  );
  await db
    .insert(schema.approvalSpends)
    .values({ requestId, sessionId: made.id });
  expect(await awaiting(giver.agentId)).toEqual([]);
  expect(await awaiting(randomUUID())).toEqual([people.inside]);
});

test("an allowed address goes, another is blocked, and public web read only reads it", async () => {
  const tokenHash = await held(await web("private", people.inside));
  await insertEgressBundleEntries(db, [
    {
      id: randomUUID(),
      bundleId: await placedBundle(db, WORKSPACE, null),
      workspaceId: WORKSPACE,
      host: "allowed.example.com",
      port: 443,
      network: "public",
    },
  ]);
  const goes = async (host: string) => {
    const found = await createPostgresEgressForwardRead(db).find({
      tokenHash,
      host,
      port: 443,
      entryRules: true,
    });
    if (found.outcome !== "listed") return "blocked";
    const methods = found.rules?.flatMap((rule) => rule.methods ?? []);
    if (methods === undefined) return "goes";
    return methods.join() === "GET,HEAD,OPTIONS" ? "read_only" : methods;
  };
  expect(await goes("allowed.example.com")).toBe(
    OUTGOING.allowed_address.happens,
  );
  expect(await goes("other.example.com")).toBe(OUTGOING.other_address.happens);
  await db.update(schema.agents).set({ publicWebRead: true });
  expect(await goes("other.example.com")).toBe(
    OUTGOING.public_web_read.happens,
  );
  await db.update(schema.agents).set({ publicWebRead: false });
});

test("who changes each: whom the policy lets do what its service asks about", async () => {
  /** Who may do what `call` asks the policy for first. */
  const changers = async (call: (authorization: never) => Promise<unknown>) => {
    const asked: [AuthorizationAction, "workspace" | "agent"][] = [];
    const authorize = async (request: {
      action: AuthorizationAction;
      resource: { kind: "workspace" | "agent" };
    }) => {
      asked.push([request.action, request.resource.kind]);
      return { outcome: "deny", reason_code: "scope_missing" };
    };
    await call({ authorize } as never).catch(() => {});
    const [action, kind] = asked[0] ?? [];
    if (action === undefined || kind === undefined) throw new Error("no ask");
    const may: Person[] = [];
    for (const who of ["admin", "agent_admin", "team_member"] as const) {
      if ((await reason(who, action, on(kind))) === "ok") may.push(who);
    }
    return may;
  };
  const caller = testCaller(WORKSPACE);
  const said: Record<"owner" | "owner_or_manager", Person[]> = {
    owner: ["admin"],
    owner_or_manager: ["admin", "agent_admin"],
  };
  const none = {} as never;
  const address = await changers((authorization) =>
    createEgressDestinationService({
      authorization,
      store: none,
      network: none,
      redirectHosts: none,
      resolve: none,
    }).add(caller, { host: "a.example.com" } as never),
  );
  expect(address).toEqual(said[OUTGOING.allowed_address.changedBy]);
  expect(address).toEqual(said[OUTGOING.other_address.changedBy]);
  expect(
    await changers((authorization) =>
      createAgentPublicWebReadService({
        authorization,
        store: none,
      }).putAgentPublicWebRead(caller, agentId, none),
    ),
  ).toEqual(said[OUTGOING.public_web_read.changedBy]);
  expect(
    await changers((authorization) =>
      createAgentGitHubService({
        authorization,
        agents: none,
        store: none,
        catalog: none,
        githubSettings: none,
      }).putEnabled(caller, agentId, true),
    ),
  ).toEqual(said[OUTGOING.github.changedBy]);
  const secret = (of: string | null) =>
    changers((authorization) =>
      createApiConnectionService({ authorization, store: none }).create(
        caller,
        of,
        none,
      ),
    );
  expect(await secret(agentId)).toEqual(said[OUTGOING.secret.changedBy]);
  expect(await secret(null)).toEqual(said.owner);
});
