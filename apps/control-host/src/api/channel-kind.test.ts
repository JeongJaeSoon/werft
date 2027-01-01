import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { type ConversationTurnId, scopesForRole } from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { makeFixtureRelease } from "@werft-ai/db/testing/spec-pins";
import {
  callerFor,
  createAuthorizationPolicy,
  createConversationFollowUpService,
  createConversationTurnListService,
  createTaskProposalListService,
  SecretKey,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createSlackBotApi } from "../wiring/chat-slack.ts";
import { hearingPrivateChannels } from "../wiring/private-channel-heard.ts";

// The real policy and stores over one channel two agents' apps are bound to,
// read path by path as the channel's kind changes.

const ws = randomUUID();
const TEAM = "T0KIND";
const CHANNEL = "C0KIND";
const THREAD = "1764000000.000100";
const conversationId = randomUUID();
const sessionId = randomUUID();
const replied = randomUUID() as ConversationTurnId;
const proposed = randomUUID() as ConversationTurnId;
const users = {
  admin: randomUUID(),
  agentAdmin: randomUUID(),
  teammate: randomUUID(),
};
type Who = keyof typeof users;
const PEOPLE = Object.keys(users) as Who[];
const installs = { first: randomUUID(), second: randomUUID() };
const firstBinding = randomUUID();

let client: PGlite;
let db: Database;
let agentId: string;
let secondAgentId: string;
let inChannel = false;

const membership = () =>
  inChannel ? ("member" as const) : ("not_member" as const);
const channelMembers = {
  isMember: async () => inChannel,
  membership: async () => membership(),
  cachedMembership: async () => membership(),
  answerMembership: async () => membership(),
};

const policy = () =>
  createAuthorizationPolicy({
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

const caller = (who: Who) => {
  const role = who === "admin" ? "owner" : "member";
  return callerFor(
    {
      kind: "user",
      id: users[who],
      workspace_id: ws,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    randomUUID(),
  );
};

const agents = { get: async () => ({}) as never };

const decides = async (
  who: Who,
  action: "conversation.view" | "session.read",
  resource: { kind: "conversation" | "session"; id: string },
) => {
  const asked = caller(who);
  const decision = await policy().authorize({
    subject: asked.subject,
    action,
    resource: { ...resource, owner_scope: ws },
    request_id: asked.requestId,
  });
  return decision.outcome === "allow";
};

const turns = () =>
  createConversationTurnListService({
    authorization: policy(),
    agents,
    store: schema.createPostgresConversationTurnListStore(db),
    postTexts: { texts: async () => new Map() },
    auditPostTexts: { texts: async () => new Map() },
    // Slack hides nothing of it here: what the bindings say is looked at.
    channels: async (_caller, places) =>
      places.map(() => ({ name: "deploys", is_private: false })),
  });

/** Whether the path shows `who` what was said in the channel. */
const PATHS: Record<string, (who: Who) => Promise<boolean>> = {
  "the view decision": (who) =>
    decides(who, "conversation.view", {
      kind: "conversation",
      id: conversationId,
    }),
  "a session": (who) =>
    decides(who, "session.read", { kind: "session", id: sessionId }),
  "the turn list": async (who) =>
    says(
      replied,
      await turns().listConversationTurns(caller(who), agentId, { limit: 10 }),
    ),
  "a turn's answer": async (who) => {
    const read = await turns()
      .readConversationTurn(caller(who), agentId, replied)
      .catch((error: unknown) => {
        if (error instanceof SessionServiceError && error.code === "NOT_FOUND")
          return null;
        throw error;
      });
    return read !== null && JSON.stringify(read).includes("said this");
  },
  "the follow-ups": async (who) =>
    says(
      "said later",
      await createConversationFollowUpService({
        authorization: policy(),
        agents,
        store: schema.createPostgresFollowUpStore(db),
      }).list(caller(who), agentId, { limit: 10 }),
    ),
  "the task proposals": async (who) =>
    says(
      "said to do",
      await createTaskProposalListService({
        authorization: policy(),
        proposals: schema.createPostgresTaskProposalStore(db),
        channelNames: async () => new Set(),
      }).list(caller(who), { limit: 10 }),
    ),
  "the name of a channel a turn read": async (who) => {
    const viewer = await policy().conversationViewerOf?.(
      caller(who).subject,
      ws,
      [agentId],
    );
    if (viewer === undefined) throw new Error("the policy tells no viewer");
    const read = await schema
      .createPostgresConversationTurnListStore(db)
      .channelReads(replied, viewer);
    return JSON.stringify(read.items).includes("name-as-read");
  },
};

/** Whether the list says it; one that does not tells of nothing left out. */
function says(
  words: string,
  list: {
    items: unknown[];
    next_cursor: string | null;
    people?: unknown[] | undefined;
  },
) {
  if (JSON.stringify(list).includes(words)) return true;
  const { items, next_cursor, people = [], ...counts } = list;
  expect([items, next_cursor, people]).toEqual([[], null, []]);
  expect(Object.values(counts).filter((count) => count !== 0)).toEqual([]);
  return false;
}

async function shownTo(path: string) {
  const shown: Who[] = [];
  for (const who of PEOPLE) {
    if (await PATHS[path]?.(who)) shown.push(who);
  }
  return shown;
}

async function publishedAgent() {
  const releaseId = await makeFixtureRelease(db, { workspaceId: ws });
  const { rows } = await client.query<{ agent_id: string }>(
    "SELECT agent_id FROM agent_releases WHERE id = $1",
    [releaseId],
  );
  return { releaseId, agentId: rows[0]?.agent_id as string };
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as Database;
  const first = await publishedAgent();
  agentId = first.agentId;
  secondAgentId = (await publishedAgent()).agentId;
  for (const who of PEOPLE) {
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
      [users[who], `${users[who]}@example.invalid`],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)",
      [ws, users[who], who === "admin" ? "owner" : "member"],
    );
  }
  await joinFixtureTeam(db, ws, users.teammate);
  await db
    .insert(schema.agentAdmins)
    .values({ workspaceId: ws, agentId, userId: users.agentAdmin });
  for (const [id, installationId, agent, appId] of [
    [firstBinding, installs.first, agentId, "A0FIRST"],
    [randomUUID(), installs.second, secondAgentId, "A0SECOND"],
  ] as const) {
    await db.insert(schema.slackInstallations).values({
      id: installationId,
      workspaceId: ws,
      appId,
      teamId: TEAM,
    });
    await db.insert(schema.surfaceBindings).values({
      id,
      workspaceId: ws,
      agentId: agent,
      surface: "slack",
      installationId,
      externalSurfaceId: CHANNEL,
      surfaceKind: "public_channel",
      membership: "joined",
      mode: "on",
      ceilingActions: ["session.read", "session.submit"],
      ceilingDisclosure: "full",
    });
  }
  await db.insert(schema.channelContexts).values({
    id: randomUUID(),
    workspaceId: ws,
    teamId: TEAM,
    channelId: CHANNEL,
  });
  await db.insert(schema.conversations).values({
    id: conversationId,
    workspaceId: ws,
    agentId,
    kind: "channel",
    teamId: TEAM,
    channelId: CHANNEL,
  });
  const topicId = randomUUID();
  await client.query(
    `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id,
       conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts)
     VALUES ($1, $2, $3, $4, 'channel', $5, $6, $7)`,
    [topicId, ws, agentId, conversationId, TEAM, CHANNEL, THREAD],
  );
  for (const [id, decision] of [
    [replied, "reply"],
    [proposed, "propose_task"],
  ]) {
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
         topic_id, origin, state, requester_kind, requester_id, decision,
         answer_text, decision_reason, ended_at)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'decided', 'slack_user', 'U0ASKER',
         $6, 'said this', 'said why', now())`,
      [id, ws, agentId, conversationId, topicId, decision],
    );
  }
  await client.query(
    `INSERT INTO conversation_turn_channel_reads
       (turn_id, team_id, channel_id, channel_name, method, posts)
     VALUES ($1, $2, $3, 'name-as-read', 'search', 1)`,
    [replied, TEAM, CHANNEL],
  );
  await client.query(
    `INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
       conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
       source_ts, due_at, note, state)
     VALUES ($1, $2, $3, $4, $5, $6, 'slack_user', 'U0ASKER', $7,
       now() + interval '1 hour', 'said later', 'pending')`,
    [randomUUID(), ws, agentId, conversationId, topicId, replied, THREAD],
  );
  await client.query(
    `INSERT INTO task_proposals (id, workspace_id, agent_id, conversation_id,
       topic_id, turn_id, source_ts, draft, state, opened_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'open', now(),
       now() + interval '1 day')`,
    [
      randomUUID(),
      ws,
      agentId,
      conversationId,
      topicId,
      proposed,
      THREAD,
      JSON.stringify({
        goal: "said to do",
        doneWhen: "it is done",
        repository: null,
      }),
    ],
  );
  await db.insert(schema.sessions).values({
    id: sessionId,
    ownerId: ws,
    workspaceId: ws,
    repoUrl: "https://example.invalid/repo.git",
    branch: "main",
    parentConversationId: conversationId,
    agentReleaseId: first.releaseId,
    // A live session needs a spec pin; no decision reads the status.
    status: "stopped",
  });
}, 60_000);

afterAll(async () => {
  await client.close();
});

const bindings = () => schema.createPostgresSurfaceBindingStore(db);

describe("a public channel", () => {
  test.each(Object.keys(PATHS))("%s shows it", async (path) => {
    expect(await shownTo(path)).toEqual([...PEOPLE]);
  });
});

const closedToOutsiders = (paths = Object.keys(PATHS)) => {
  test.each(paths)("%s is its members' alone", async (path) => {
    inChannel = false;
    expect(await shownTo(path)).toEqual([]);
    inChannel = true;
    expect(await shownTo(path)).toEqual([...PEOPLE]);
  });
};

describe("a channel made private", () => {
  beforeAll(async () => {
    await bindings().botLeft(installs.first, CHANNEL, 1);
    const changed = await bindings().channelKindChanged(
      {
        workspaceId: ws,
        agentId: secondAgentId,
        installationId: installs.second,
        teamId: TEAM,
        channelId: CHANNEL,
      },
      async () => "private_channel",
    );
    expect(changed?.binding).toBe("now_private");
  });
  closedToOutsiders();
});

describe("a private channel after an app's delete", () => {
  beforeAll(async () => {
    const closed = await db.transaction((tx) =>
      schema.closeSlackApp(tx, {
        workspaceId: ws,
        slackAppId: randomUUID(),
        appId: "A0SECOND",
        agentId: secondAgentId,
        closedBy: null,
      }),
    );
    expect(closed.bindings).toBe(1);
  });
  closedToOutsiders();
});

describe("a channel an app joins as public again", () => {
  beforeAll(async () => {
    inChannel = false;
    await bindings().observeLifecycle(installs.first, CHANNEL, 2);
    expect(
      await bindings().recordJoin(
        installs.first,
        CHANNEL,
        firstBinding,
        2,
        "public_channel",
      ),
    ).toBe(true);
  });
  test.each(Object.keys(PATHS))("%s shows it", async (path) => {
    expect(await shownTo(path)).toEqual([...PEOPLE]);
  });
});

describe("a channel Slack answers is private, whatever it was asked for", () => {
  beforeAll(async () => {
    inChannel = false;
    const slack = hearingPrivateChannels({
      db,
      secretKey: SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST"),
      apiUrl: "https://slack.invalid/api",
      logger: { info: () => {}, warn: () => {} },
      fetch: (async () =>
        Response.json({
          ok: true,
          channel: { id: CHANNEL, name: "deploys", is_private: true },
        })) as unknown as typeof fetch,
      // PGlite has one connection, and the move that asks this holds it.
      kindOf: async () => ({ unconfirmed: "channel_unreadable" }),
    });
    // A turn's own look at the channel, no reader's.
    await createSlackBotApi(slack).channelAbout("bot", CHANNEL);
  });
  closedToOutsiders();
});

describe("a private channel where no session ever began", () => {
  beforeAll(async () => {
    await db.delete(schema.sessions);
    await db
      .update(schema.surfaceBindings)
      .set({ surfaceKind: "private_channel" });
  });
  closedToOutsiders(Object.keys(PATHS).filter((path) => path !== "a session"));
});
