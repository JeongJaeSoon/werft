import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  conversationAuditReadResponseSchema,
  readConversationTurnResponseSchema,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import * as dbTables from "@werft-ai/db/schema";
import { makeFixtureRelease } from "@werft-ai/db/testing/spec-pins";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import { createAuthorizationPolicy, SecretKey } from "@werft-ai/platform";
import {
  createFakeSlackWebApi,
  type FakeSlackThreadPost,
} from "@werft-ai/testkit/fakes/slack";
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

// The primary owner's audit read of what guests, people of other companies
// and people of a shared channel wrote, through the console's routes with the
// real stores and policy, over a Slack that holds the texts.

const ws = randomUUID();
const TEAM = "T0AUDIT";
const INSIDE = "C0INSIDE";
const SHARED = "C0SHARED";
const THREAD = "1765083600.000100";
const PEOPLE = {
  U0MEMBER: "member",
  U0GUEST: "guest",
  U0ELSEWHERE: "external",
  U0UNTOLD: "unconfirmed",
} as const;
// Made per run, so a match in a dump is this text and nothing else.
const written = Object.fromEntries(
  Object.keys(PEOPLE).map((user) => [user, `${user} ${randomUUID()}`]),
);
const REASON = {
  justification_category: "security_incident",
  justification: "Checking a leaked token",
  justification_reference: "SEC-12",
};
const owner = randomUUID();
const otherAdmin = randomUUID();
const conversations = { [INSIDE]: randomUUID(), [SHARED]: randomUUID() };
const topicIds: Record<string, string> = {
  [INSIDE]: randomUUID(),
  [SHARED]: randomUUID(),
};
const turnIds: Record<string, string[]> = { [INSIDE]: [], [SHARED]: [] };

let client: PGlite;
let agentId: string;
let app: ReturnType<typeof createApiApp>;
const sessions = fakeWebSessions(ws);
const ownerCookie = sessions.cookieFor("owner", { userId: owner });
const adminCookie = sessions.cookieFor("owner", { userId: otherAdmin });
const logs = new MemoryLogSink();
const postTs = (index: number) => `${1765083600 + index}.000100`;

const auditRead = (
  channelId: string,
  body: Record<string, unknown> = REASON,
  cookie = ownerCookie,
) =>
  app.request(
    `/v1/conversations/${(conversations as Record<string, string>)[channelId]}/audit-read`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
        Cookie: cookie,
      },
      body: JSON.stringify({ topic_id: topicIds[channelId], ...body }),
    },
  );

/** Every row of every table, by table. */
async function everyRow() {
  const { rows: tables } = await client.query<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     ORDER BY table_name`,
  );
  const dump: Record<string, string> = {};
  for (const { name } of tables) {
    const { rows } = await client.query<{ row: string }>(
      `SELECT to_jsonb(t)::text AS row FROM "${name}" t ORDER BY 1`,
    );
    dump[name] = rows.map(({ row }) => row).join("\n");
  }
  return dump;
}

const decisions = async () =>
  (
    await client.query<{ outcome: string; reason: string | null }>(
      `SELECT outcome, justification AS reason FROM authz_decisions
       WHERE action = 'session.audit_read' ORDER BY at, id`,
    )
  ).rows;

beforeAll(async () => {
  client = await migratedPGlite();
  const db = drizzle(client, { schema: dbTables }) as unknown as Database;
  const releaseId = await makeFixtureRelease(db, { workspaceId: ws });
  const { rows } = await client.query<{ agent_id: string }>(
    "SELECT agent_id FROM agent_releases WHERE id = $1",
    [releaseId],
  );
  agentId = rows[0]?.agent_id as string;
  for (const id of [owner, otherAdmin]) {
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
      [id, `${id}@example.invalid`],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
      [ws, id],
    );
  }
  await client.query(
    "UPDATE workspaces SET primary_owner_user_id = $2 WHERE id = $1",
    [ws, owner],
  );
  const installationId = randomUUID();
  await db.insert(schema.slackInstallations).values({
    id: installationId,
    workspaceId: ws,
    appId: "A0AUDIT",
    teamId: TEAM,
  });
  for (const [channelId, conversationId] of Object.entries(conversations)) {
    await db.insert(schema.surfaceBindings).values({
      id: randomUUID(),
      workspaceId: ws,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: channelId,
      surfaceKind: "public_channel",
      membership: "joined",
      mode: "on",
      ceilingActions: ["session.read", "session.submit"],
      ceilingDisclosure: "full",
    });
    await db.insert(schema.channelContexts).values({
      id: randomUUID(),
      workspaceId: ws,
      teamId: TEAM,
      channelId,
    });
    await db.insert(schema.conversations).values({
      id: conversationId,
      workspaceId: ws,
      agentId,
      kind: "channel",
      teamId: TEAM,
      channelId,
    });
    const topicId = topicIds[channelId];
    await client.query(
      `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id,
         conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts)
       VALUES ($1, $2, $3, $4, 'channel', $5, $6, $7)`,
      [topicId, ws, agentId, conversationId, TEAM, channelId, THREAD],
    );
    for (const [index, user] of Object.keys(PEOPLE).entries()) {
      const id = randomUUID();
      turnIds[channelId]?.push(id);
      // Its input row is gone, as sharing the channel removes them.
      await client.query(
        `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
           topic_id, origin, state, requester_kind, requester_id, decision,
           answer_text, slack_installation_id, sources, created_at, ended_at)
         VALUES ($1, $2, $3, $4, $5, 'm2', 'decided', 'slack_user', $6,
           'reply', 'the answer', $7, $8, now() - make_interval(mins => $9), now())`,
        [
          id,
          ws,
          agentId,
          conversationId,
          topicId,
          user,
          installationId,
          JSON.stringify({
            direct: [{ channel_id: channelId, ts: postTs(index) }],
          }),
          index,
        ],
      );
      if (channelId === INSIDE) {
        const inputId = randomUUID();
        await client.query(
          `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
             seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
             requester_id, body, buffer_expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'slack_user', $9, 'held',
             now() + interval '1 day')`,
          [
            inputId,
            ws,
            agentId,
            topicId,
            index + 1,
            TEAM,
            channelId,
            postTs(index),
            user,
          ],
        );
        await client.query(
          `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt,
             topic_id, state, take_by, take_ms, outcome, ended_at)
           VALUES ($1, $2, 1, $3, 'ended', now(), 0, '{}'::jsonb, now())`,
          [id, inputId, topicId],
        );
      }
    }
  }

  const slack = createFakeSlackWebApi({ teamId: TEAM });
  const botToken = `xoxb-${randomBytes(12).toString("hex")}`;
  slack.apps.set("A0AUDIT", {
    appId: "A0AUDIT",
    clientId: "1.1",
    clientSecret: randomBytes(12).toString("hex"),
    signingSecret: randomBytes(12).toString("hex"),
    manifest: {},
    botTokens: [botToken],
  });
  slack.users.set("U0GUEST", { isRestricted: true });
  slack.users.set("U0ELSEWHERE", { teamId: "T0OTHER", isStranger: true });
  slack.users.set("U0UNTOLD", { unread: "user_not_found" });
  slack.channels.set(SHARED, { isExtShared: true });
  const posts: FakeSlackThreadPost[] = Object.entries(written).map(
    ([user, text], index) => ({ ts: postTs(index), user, text }),
  );
  slack.threads.set(`${INSIDE}/${THREAD}`, posts);
  slack.threads.set(`${SHARED}/${THREAD}`, posts);
  const api = createSlackBotApi({
    apiUrl: "http://slack.test/api",
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) =>
      (await slack.handle(new Request(input, init))) ??
      new Response("not found", { status: 404 })) as typeof fetch,
  });
  const logger = new StructuredLogger({ sinks: [logs] });
  const readerDeps = {
    slack: api,
    audience: createSlackAudience({
      slack: api,
      bindings: { recordExternalShared: async () => null },
      logger,
    }),
    botToken: async () => botToken,
    logger,
  };
  const authorization = createAuthorizationPolicy({
    identity: schema.createDatabaseIdentityReader(db),
    agents: schema.createDatabaseAgentAuthority(db),
    sessions: schema.createPostgresSessionShareStore(db),
    bindings: schema.createPostgresSurfaceBindingStore(db),
    conversations: schema.createPostgresConversationAccess(db, {
      members: { subject: async () => ({}) as never },
      channelMembers: { isMember: async () => true },
    }),
    decisions: schema.createPostgresDecisionLog(db),
  });
  app = createApiApp({
    logger,
    keyStore: sessions.keyStore,
    identity: sessions.identity,
    registerRoutes: conversationConsoleRoutes({
      db: db as never,
      logger,
      secretKey: SecretKey.fromHex(randomBytes(32).toString("hex"), "test"),
      authorization,
      agents: { get: async () => ({ id: agentId }) as never },
      catalog: testCatalog(),
      postTexts: consolePostTexts({
        threads: createSlackThreadReader(readerDeps),
        auditThreads: createSlackAuditThreadReader(readerDeps),
        logger,
      }),
      startChannels: {
        named: async () => ({ name: "deploys", is_private: false }),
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

/** The texts an audit read of the channel's conversation shows, by writer. */
async function shown(channelId: string) {
  const response = await auditRead(channelId);
  expect(response.status).toBe(200);
  const { items } = conversationAuditReadResponseSchema.parse(
    await response.json(),
  );
  return items.map((item) => {
    const said = item.messages[0] ?? item.slack_only;
    return [said?.body, said?.author_kind];
  });
}
const everyone = Object.entries(PEOPLE).map(([user, kind]) => [
  written[user],
  kind,
]);

/** What the usual screen shows of the same turns' messages. */
const usual = (channelId: string) =>
  Promise.all(
    (turnIds[channelId] ?? []).map(async (id) => {
      const response = await app.request(
        `/v1/agents/${agentId}/conversation-turns/${id}`,
        { headers: { Cookie: ownerCookie } },
      );
      expect(response.status).toBe(200);
      const read = readConversationTurnResponseSchema.parse(
        await response.json(),
      );
      return read.messages[0]
        ? [read.messages[0].body, read.messages[0].body_state]
        : read.slack_only;
    }),
  );

describe("what people outside the company wrote", () => {
  test("an audit read shows it all with who wrote it: a guest, someone of another company, and one Slack will not tell", async () => {
    expect(await shown(INSIDE)).toEqual(everyone);
  });

  test("an audit read shows all of a channel another company shares", async () => {
    expect(await shown(SHARED)).toEqual(everyone);
  });

  test("the usual screen of the same turns leaves it out, before and after an audit read", async () => {
    const before = await usual(INSIDE);
    expect(before).toEqual([
      [written.U0MEMBER ?? "", null],
      [null, "unavailable"],
      [null, "unavailable"],
      [null, "unavailable"],
    ]);
    await shown(INSIDE);
    await shown(SHARED);
    expect(await usual(INSIDE)).toEqual(before);
    // A shared channel's: the link alone.
    for (const said of await usual(SHARED)) {
      expect(Object.keys(said ?? {})).toEqual(["slack"]);
    }
  });

  test("only the primary owner reads it, with all three parts of the reason, and each try is recorded", async () => {
    const before = (await decisions()).length;
    for (const left of Object.keys(REASON)) {
      const refused = await auditRead(INSIDE, { ...REASON, [left]: undefined });
      expect(refused.status).toBe(403);
      expect(await refused.text()).not.toContain(written.U0GUEST ?? "");
    }
    expect((await auditRead(INSIDE, REASON, adminCookie)).status).toBe(403);
    expect((await auditRead(INSIDE)).status).toBe(200);
    expect(
      (await decisions()).slice(before).map(({ outcome }) => outcome),
    ).toEqual(["deny", "deny", "deny", "deny", "allow"]);
  });

  test("the read keeps none of it: nothing but its own record changes in the database, which a turn's input is made from, and no log holds it", async () => {
    const before = await everyRow();
    expect(await shown(INSIDE)).toEqual(everyone);
    expect(await shown(SHARED)).toEqual(everyone);
    const after = await everyRow();
    expect(
      Object.keys(after).filter((table) => after[table] !== before[table]),
    ).toEqual(["authz_decisions"]);
    const kept = JSON.stringify([after, logs]);
    for (const text of Object.values(written)) {
      expect(kept.includes(text)).toBe(false);
    }
  });
});
