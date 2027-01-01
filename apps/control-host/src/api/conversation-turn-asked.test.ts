import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  listConversationTurnsResponseSchema,
  readConversationTurnResponseSchema,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { makeFixtureRelease } from "@werft-ai/db/testing/spec-pins";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  createAuthorizationPolicy,
  SecretKey,
  type SessionStartChannels,
} from "@werft-ai/platform";
import { createFakeSlackWebApi } from "@werft-ai/testkit/fakes/slack";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { testCatalog } from "../testing/catalog.ts";
import { fakeWebSessions } from "../testing/web-session.ts";
import {
  createSlackAudience,
  createSlackAuditThreadReader,
  createSlackBotApi,
  createSlackThreadReader,
} from "../wiring/chat-slack.ts";
import { createApiApp } from "./app.ts";
import {
  consolePostTexts,
  conversationConsoleRoutes,
} from "./conversation-console.ts";

// What the list of an agent's conversation turns tells of the message each
// answered, read as the answer's own bytes: through the console's route with
// the real stores and policy, over a Slack that holds the texts.

const ws = randomUUID();
const TEAM = "T0ASKED";
const PUBLIC = "C0PUBLIC";
const PRIVATE = "G0PRIVATE";
// A binding still calls it public; Slack has made it private since.
const TURNED = "C0TURNED";

/** Made per run, so a match in an answer is this text and nothing else. */
const words = (name: string) => `${name} ${randomUUID()}`;
const ASKED = {
  public: words("public"),
  private: words("private"),
  turned: words("turned"),
  dm: words("dm"),
  guest: words("guest"),
  deleted: words("deleted"),
  hidden: words("hidden"),
};
type Name = keyof typeof ASKED;
const NAMES = Object.keys(ASKED) as Name[];
const THOUGHT = words("thought");
const ANSWER = words("answer");

const dmPerson = randomUUID();
const member = randomUUID();
const outsider = randomUUID();
const turnIds = Object.fromEntries(
  NAMES.map((name) => [name, randomUUID()]),
) as Record<Name, string>;

/** How Slack answers of every channel while it cannot tell of any. */
let away: SessionStartChannels["named"] | null = null;
const AWAY = [
  async () => ({ name: null, is_private: true, unconfirmed: true as const }),
  () => Promise.reject(new Error("Slack is away")),
];

let client: PGlite;
let agentId: string;
let app: ReturnType<typeof createApiApp>;
const sessions = fakeWebSessions(ws);
const cookies = {
  dmPerson: sessions.cookieFor("owner", { userId: dmPerson }),
  member: sessions.cookieFor("owner", { userId: member }),
  outsider: sessions.cookieFor("owner", { userId: outsider }),
};

const membership = (userId: string) =>
  userId === member ? ("member" as const) : ("not_member" as const);
const channelMembers = {
  isMember: async ({ userId }: { userId: string }) => userId === member,
  membership: async ({ userId }: { userId: string }) => membership(userId),
  cachedMembership: async ({ userId }: { userId: string }) =>
    membership(userId),
  answerMembership: async ({ userId }: { userId: string }) =>
    membership(userId),
};

const CHANNEL_OF: Record<Exclude<Name, "dm">, string> = {
  public: PUBLIC,
  private: PRIVATE,
  turned: TURNED,
  guest: PUBLIC,
  deleted: PUBLIC,
  hidden: PUBLIC,
};
const tsOf = (name: Name) => `${1765083600 + NAMES.indexOf(name)}.000100`;

async function insertTurn(
  name: Name,
  conversationId: string,
  installationId: string,
) {
  const slackChannel = name === "dm" ? null : CHANNEL_OF[name];
  const topicId = randomUUID();
  await client.query(
    `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id,
       conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      topicId,
      ws,
      agentId,
      conversationId,
      slackChannel === null ? "dm" : "channel",
      slackChannel && TEAM,
      slackChannel,
      slackChannel && tsOf(name),
    ],
  );
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
       topic_id, origin, state, requester_kind, requester_id, decision,
       decision_reason, answer_text, slack_installation_id, created_at, ended_at)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'decided', 'slack_user', 'U0MEMBER',
       'reply', $6, $7, $8, now() - make_interval(mins => $9), now())`,
    [
      turnIds[name],
      ws,
      agentId,
      conversationId,
      topicId,
      THOUGHT,
      ANSWER,
      slackChannel && installationId,
      NAMES.indexOf(name),
    ],
  );
  const inputId = randomUUID();
  if (slackChannel === null) {
    const holder = randomUUID();
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind, requester_id,
         input_text)
       VALUES ($1, $2, $3, $4, $5, 'web_input', 'received', 'user', $6, $7)`,
      [holder, ws, agentId, conversationId, topicId, dmPerson, ASKED.dm],
    );
    await client.query(
      `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
         seq, requester_kind, requester_id, client_message_id, slack_mirror,
         conversation_turn_id, body_sha256)
       VALUES ($1, $2, $3, $4, 1, 'user', $5, $6, 'not_target', $7,
         sha256(convert_to($8, 'UTF8')))`,
      [
        inputId,
        ws,
        agentId,
        topicId,
        dmPerson,
        `web-${inputId}`,
        holder,
        ASKED.dm,
      ],
    );
  } else {
    await client.query(
      `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
         seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
         requester_id, turn_id)
       VALUES ($1, $2, $3, $4, 1, $5, $6, $7, 'slack_user', 'U0MEMBER', 1)`,
      [inputId, ws, agentId, topicId, TEAM, slackChannel, tsOf(name)],
    );
  }
  await client.query(
    `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt,
       topic_id, state, take_by, take_ms, outcome, ended_at)
     VALUES ($1, $2, 1, $3, 'ended', now(), 0, '{}'::jsonb, now())`,
    [turnIds[name], inputId, topicId],
  );
  if (name === "hidden") {
    await client.query(
      `INSERT INTO hidden_conversations
         (id, workspace_id, topic_id, state, reason, hider_saw, hidden_at)
       VALUES ($1, $2, $3, 'hidden', 'sensitive', true, now())`,
      [randomUUID(), ws, topicId],
    );
  }
}

beforeAll(async () => {
  client = await migratedPGlite();
  const db = drizzle(client, { schema: tables }) as unknown as Database;
  const releaseId = await makeFixtureRelease(db, { workspaceId: ws });
  const { rows } = await client.query<{ agent_id: string }>(
    "SELECT agent_id FROM agent_releases WHERE id = $1",
    [releaseId],
  );
  agentId = rows[0]?.agent_id as string;
  for (const id of [dmPerson, member, outsider]) {
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
      [id, `${id}@example.invalid`],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
      [ws, id],
    );
  }
  // An input names a turn of the older table, which these rows have none of.
  await client.query("SET session_replication_role = replica");
  const installationId = randomUUID();
  await db.insert(schema.slackInstallations).values({
    id: installationId,
    workspaceId: ws,
    appId: "A0ASKED",
    teamId: TEAM,
  });
  const conversationOf: Record<string, string> = {};
  for (const channelId of [PUBLIC, PRIVATE, TURNED]) {
    conversationOf[channelId] = randomUUID();
    await db.insert(schema.surfaceBindings).values({
      id: randomUUID(),
      workspaceId: ws,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: channelId,
      surfaceKind: channelId === PRIVATE ? "private_channel" : "public_channel",
      membership: "joined",
      mode: "on",
      ceilingActions: ["session.read", "session.submit"],
      ceilingDisclosure: "full",
    });
    await client.query(
      `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
       VALUES ($1, $2, $3, 'channel', $4, $5)`,
      [conversationOf[channelId], ws, agentId, TEAM, channelId],
    );
  }
  const dm = randomUUID();
  await client.query(
    `INSERT INTO conversations (id, workspace_id, agent_id, kind, person_user_id)
     VALUES ($1, $2, $3, 'dm', $4)`,
    [dm, ws, agentId, dmPerson],
  );
  for (const name of NAMES) {
    await insertTurn(
      name,
      name === "dm" ? dm : (conversationOf[CHANNEL_OF[name]] as string),
      installationId,
    );
  }

  const slack = createFakeSlackWebApi({ teamId: TEAM });
  const botCredential = randomUUID();
  slack.apps.set("A0ASKED", {
    appId: "A0ASKED",
    clientId: "1.1",
    clientSecret: randomBytes(12).toString("hex"),
    signingSecret: randomBytes(12).toString("hex"),
    manifest: {},
    botTokens: [botCredential],
  });
  slack.users.set("U0GUEST", { isRestricted: true });
  for (const name of NAMES) {
    if (name === "dm") continue;
    slack.threads.set(`${CHANNEL_OF[name]}/${tsOf(name)}`, [
      // Slack holds no deleted post, but the thread goes on without it.
      ...(name === "deleted"
        ? []
        : [
            {
              ts: tsOf(name),
              user: name === "guest" ? "U0GUEST" : "U0MEMBER",
              text: ASKED[name],
            },
          ]),
    ]);
  }
  const api = createSlackBotApi({
    apiUrl: "http://slack.test/api",
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) =>
      (await slack.handle(new Request(input, init))) ??
      new Response("not found", { status: 404 })) as typeof fetch,
  });
  const logger = new StructuredLogger({ sinks: [new MemoryLogSink()] });
  const readerDeps = {
    slack: api,
    audience: createSlackAudience({
      slack: api,
      bindings: { recordExternalShared: async () => null },
      logger,
    }),
    botToken: async () => botCredential,
    logger,
  };
  app = createApiApp({
    logger,
    keyStore: sessions.keyStore,
    identity: sessions.identity,
    registerRoutes: conversationConsoleRoutes({
      db: db as never,
      logger,
      secretKey: SecretKey.fromHex(randomBytes(32).toString("hex"), "test"),
      authorization: createAuthorizationPolicy({
        identity: schema.createDatabaseIdentityReader(db),
        agents: schema.createDatabaseAgentAuthority(db),
        sessions: schema.createPostgresSessionShareStore(db),
        bindings: schema.createPostgresSurfaceBindingStore(db),
        channelMembers,
        conversations: schema.createPostgresConversationAccess(db, {
          members: { subject: async () => ({}) as never },
          channelMembers,
        }),
        decisions: schema.createPostgresDecisionLog(db),
      }),
      agents: { get: async () => ({ id: agentId }) as never },
      catalog: testCatalog(),
      postTexts: consolePostTexts({
        threads: createSlackThreadReader(readerDeps),
        auditThreads: createSlackAuditThreadReader(readerDeps),
        logger,
      }),
      startChannels: {
        named: async (question) => {
          if (away) return away(question);
          const { channelId, viewerUserId } = question;
          return channelId === PUBLIC
            ? { name: "deploys", is_private: false }
            : {
                name: viewerUserId === member ? "ops" : null,
                is_private: true,
              };
        },
        botName: async () => null,
      },
      stoppedWaits: {} as never,
      endingNotices: {} as never,
      accountNotices: {} as never,
      deletionRecords: {} as never,
      channelMembers: {} as never,
      moves: {} as never,
    }).register,
  });
}, 60_000);

afterAll(async () => {
  await client.close();
});

const get = async (path: string, cookie: string) => {
  const response = await app.request(
    `/v1/agents/${agentId}/conversation-turns${path}`,
    { headers: { Cookie: cookie } },
  );
  expect(response.status).toBe(200);
  return response.text();
};

/** The list's own bytes, and what it says each turn was asked. */
async function listed(who: keyof typeof cookies) {
  const raw = await get("", cookies[who]);
  const { items } = listConversationTurnsResponseSchema.parse(JSON.parse(raw));
  return {
    raw,
    asked: Object.fromEntries(
      items.map((item) => [
        NAMES.find((name) => turnIds[name] === item.id),
        item.asked,
      ]),
    ),
  };
}

const read = (body: string) => ({ body, body_state: null });
const missing = (state: string) => ({ body: null, body_state: state });
/** What everyone in the agent has: the public channel's turns. */
const COMMON = {
  public: read(ASKED.public),
  // A guest's words stay out of the usual screens.
  guest: missing("unavailable"),
  deleted: missing("deleted"),
};

describe("what the list of conversation turns says was asked", () => {
  test("[보안] a private channel's words leave the server for its members alone, and a DM's for its person", async () => {
    const outside = await listed("outsider");
    expect(outside.asked).toEqual({ ...COMMON, turned: missing("withheld") });
    for (const name of ["private", "turned", "dm"] as const) {
      expect(outside.raw).not.toContain(ASKED[name]);
    }
    const inside = await listed("member");
    expect(inside.asked).toEqual({
      ...COMMON,
      private: read(ASKED.private),
      turned: read(ASKED.turned),
    });
    expect(inside.raw).not.toContain(ASKED.dm);
    const own = await listed("dmPerson");
    expect(own.asked).toEqual({
      ...COMMON,
      turned: missing("withheld"),
      dm: read(ASKED.dm),
    });
    expect(own.raw).not.toContain(ASKED.private);
    expect(own.raw).not.toContain(ASKED.turned);
  });

  test("[보안] while Slack can tell of no channel, no channel's words leave the server", async () => {
    try {
      for (away of AWAY) {
        for (const who of ["outsider", "member", "dmPerson"] as const) {
          const { raw } = await listed(who);
          for (const name of NAMES) {
            if (name !== "dm") expect(raw).not.toContain(ASKED[name]);
          }
        }
        const own = await listed("dmPerson");
        expect(own.asked.dm).toEqual(read(ASKED.dm));
        expect(own.asked.public).toEqual(missing("withheld"));
      }
    } finally {
      away = null;
    }
  });

  test("[보안] neither a deleted post, a guest's nor a hidden thread's words are in anyone's list", async () => {
    for (const who of ["outsider", "member", "dmPerson"] as const) {
      const { raw } = await listed(who);
      for (const name of ["guest", "deleted", "hidden"] as const) {
        expect(raw).not.toContain(ASKED[name]);
      }
      expect(raw).not.toContain(turnIds.hidden);
    }
  });

  test("[보안] the model's own words on why, and its answer, are not in the list; a turn's own read has them", async () => {
    for (const who of ["outsider", "member", "dmPerson"] as const) {
      const { raw } = await listed(who);
      expect(raw).not.toContain(THOUGHT);
      expect(raw).not.toContain(ANSWER);
    }
    const opened = readConversationTurnResponseSchema.parse(
      JSON.parse(await get(`/${turnIds.public}`, cookies.outsider)),
    );
    expect(opened.turn.decision_reason).toBe(THOUGHT);
    expect(opened.answer?.body).toBe(ANSWER);
  });

  test("[보안] a turn's own read says no more of what was said than the list does", async () => {
    const told = async (name: Name, who: keyof typeof cookies) => {
      const raw = await get(`/${turnIds[name]}`, cookies[who]);
      readConversationTurnResponseSchema.parse(JSON.parse(raw));
      return [ASKED[name], THOUGHT, ANSWER].filter((said) =>
        raw.includes(said),
      );
    };
    const all = (name: Name) => [ASKED[name], THOUGHT, ANSWER];
    expect(await told("turned", "outsider")).toEqual([]);
    expect(await told("turned", "member")).toEqual(all("turned"));
    try {
      for (away of AWAY) {
        expect(await told("turned", "outsider")).toEqual([]);
        expect(await told("public", "member")).toEqual([]);
        expect(await told("dm", "dmPerson")).toEqual(all("dm"));
      }
    } finally {
      away = null;
    }
  });
});
