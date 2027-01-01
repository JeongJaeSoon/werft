import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHmac, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { openSlackEventsGate } from "@werft-ai/chat-slack/testing/slack";
import {
  DEFAULT_SURFACE_CEILING,
  parseSessionId,
  SLACK_INTERACTION_ACTIONS,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { settleSession } from "@werft-ai/db/testing/sessions";
import { sessionPinColumns } from "@werft-ai/db/testing/spec-pins";
import { testBox } from "@werft-ai/db/testing/web-address-key";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  createInterruptService,
  createSessionStop,
  SecretKey,
  viewNoteSeals,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { slackSessionServices } from "../slack/session-services.ts";
import {
  type ProposalPressStage,
  proposalPressStage,
} from "../testing/proposal-press.ts";
import { consoleCallerOf } from "./chat-slack.ts";
import {
  type SlackInteractionsStageDeps,
  wireSlackInteractions,
} from "./slack-api.ts";
import { slackHome } from "./slack-home.ts";
import { wireInbox } from "./waits.ts";

/**
 * The Home tab's reads and moves over a real store and the policy both roles
 * assemble: whose work a person is shown, and what a button moves for them.
 */

const CHANNEL = "C0PRESS";
const CONSOLE = "https://console.example";
const logger = new StructuredLogger({ sinks: [] });
let client: PGlite;
let db: Database;
let stage: ProposalPressStage;
type Person = Awaited<ReturnType<ProposalPressStage["member"]>>;
let me: Person;
let other: Person;
let gone: Person;
let admin: Person;

const secretKey = SecretKey.fromHex(
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"),
  "TEST_KEY",
);
type Services = ReturnType<typeof slackSessionServices>;
const servicesOver = (
  slack: () => Promise<Response> = () =>
    Promise.reject(new Error("Slack does not answer")),
) =>
  slackSessionServices({
    db,
    pool: { connect: () => Promise.reject(new Error("no pool")) },
    environment: {},
    logger,
    secretKey,
    fetch: Object.assign(slack, { preconnect: () => {} }),
    catalog: { repositories: {}, connections: {} } as never,
  });
const homeWith = (
  followUps?: "record" | "on",
  github = false,
  services: Services = servicesOver(),
  /** What Slack says a channel is called; null for one it does not tell of. */
  channelName: string | null = null,
  consoleOrigin: string | null = CONSOLE,
) =>
  slackHome({
    db,
    authorization: services.authorization,
    sessions: services.sessions,
    channelMembers: services.channelMembers,
    startChannels: {
      named: async () => ({ name: channelName, is_private: false }),
      botName: async () => null,
    },
    githubOAuth: { client: async () => (github ? ({} as never) : null) },
    consoleOrigin,
    logger,
    ...(followUps === undefined ? {} : { followUps }),
  });

const at = (person: Person) => ({
  workspaceId: stage.workspaceId,
  agentId: stage.agentId,
  slackAppId: stage.slackAppId,
  appId: stage.appId,
  teamId: "T0PRESS",
  slackUserId: person.slackUserId,
});
const confirmed = ({ userId }: Person) => ({
  kind: "confirmed" as const,
  userId,
  role: userId === admin.userId ? ("owner" as const) : ("member" as const),
});
const workOf = (person: Person, home = homeWith()) =>
  home.work(confirmed(person), at(person));

let clock = Date.UTC(2026, 11, 20);

/**
 * A session `asker` opened in a thread of the channel, on one open turn:
 * running, or parked on what it `asks`, whose card is up in the thread.
 */
async function work(
  asker: Person,
  title: string,
  asks?: Record<string, unknown>,
  channelId = CHANNEL,
) {
  clock += 60_000;
  const id = parseSessionId(randomUUID());
  const linkId = randomUUID();
  const threadTs = `${clock / 1000}.000100`;
  const requestId = `req_${randomUUID()}`;
  await client.exec("SET session_replication_role = replica");
  const [binding] = await db
    .select({ id: schema.surfaceBindings.id })
    .from(schema.surfaceBindings)
    .where(
      and(
        eq(schema.surfaceBindings.agentId, stage.agentId),
        eq(schema.surfaceBindings.externalSurfaceId, CHANNEL),
      ),
    );
  await db.insert(schema.sessions).values({
    id,
    ownerId: stage.workspaceId,
    workspaceId: stage.workspaceId,
    repoUrl: "https://example.invalid/repo.git",
    branch: "main",
    ...sessionPinColumns(),
    parentConversationId: stage.conversationId,
    agentReleaseId: stage.releaseId,
    createdByUserId: asker.userId,
    channel: "slack",
    title,
    createdAt: new Date(clock - 3_600_000),
    ...(asks === undefined
      ? {}
      : {
          admissionState: "paused" as const,
          pauseReason: "awaiting_input" as const,
          status: "idle" as const,
        }),
  });
  await db.insert(schema.attempts).values({
    id: `att-${id}`,
    sessionId: id,
    executionId: `exec-${id}`,
    leaseEpoch: 0,
    executionGeneration: 0,
    authRevision: 0,
    state: asks === undefined ? "running" : "exited",
    leaseExpiresAt: new Date(Date.now() + 3_600_000),
  });
  const [turn] = await db
    .insert(schema.turns)
    .values({
      sessionId: id,
      sequence: 1,
      message: title,
      status: asks === undefined ? "running" : "interrupted",
      attemptId: `att-${id}`,
      channel: "slack",
      requesterKind: "user",
      requesterId: asker.userId,
      startedAt: new Date(clock),
    })
    .returning({ id: schema.turns.id });
  await db.insert(schema.sessionLinks).values({
    id: linkId,
    workspaceId: stage.workspaceId,
    ownerId: stage.workspaceId,
    sessionId: id,
    installationId: stage.installationId,
    surfaceBindingId: binding?.id as string,
    surfaceRef: `slack:T0PRESS:${channelId}:${threadTs}`,
    channelId,
    threadId: threadTs,
    openedByTs: threadTs,
    agentId: stage.agentId,
    releaseId: stage.releaseId,
    role: "primary",
    muted: false,
    createdBy: null,
  });
  if (asks !== undefined) {
    await db.insert(schema.pendingRequests).values({
      requestId,
      sessionId: id,
      turnId: turn?.id as number,
      attemptId: `att-${id}`,
      kind: String(asks.kind),
      payload: asks,
      inputHash: "a".repeat(64),
      createdAt: new Date(clock),
      expiresAt: new Date(Date.now() + 86_400_000),
      parkAt: new Date(clock),
      parkedAt: new Date(clock),
    });
    await db.execute(sql`
      INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
        installation_id, kind, channel_id, thread_ts, body, dedupe_key,
        session_id, session_link_id, status, slack_ts)
      VALUES (${randomUUID()}::uuid, ${stage.workspaceId}::uuid,
        ${stage.agentId}::uuid, ${stage.slackAppId}::uuid,
        ${stage.installationId}::uuid, 'input_notice', ${channelId}, ${threadTs},
        '{}'::jsonb, ${`prompt:${linkId}:${requestId}`}, ${id}::uuid,
        ${linkId}::uuid, 'sent', ${`${clock / 1000}.000200`})`);
  }
  await settleSession(db, id);
  await client.exec("SET session_replication_role = DEFAULT");
  return { id, linkId, requestId, threadTs, startedAt: new Date(clock) };
}

const permission = {
  kind: "permission",
  tool: "Bash",
  input: { command: "ls" },
};
const question = (prompt: string) => ({
  kind: "question",
  questions: [
    {
      question_id: "q-1",
      prompt,
      options: [{ option_id: "a", label: "A" }],
      multi_select: false,
      allow_free_text: true,
    },
  ],
});

async function routine(
  by: Person | null,
  name: string,
  state: "on" | "paused" | "ended" = "on",
) {
  const id = randomUUID();
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO routines (id, workspace_id, agent_id, created_by_user_id, name,
       instructions, schedule, time_zone, installation_id, channel_id, state,
       paused_reason, next_run_at)
     VALUES ($1, $2, $3, $4, $5, 'i', '{"kind":"daily","time":"09:00"}', 'UTC',
       $6, $7, $8, CASE WHEN $8 = 'paused' THEN 'person' END,
       now() + interval '1 day')`,
    [
      id,
      stage.workspaceId,
      stage.agentId,
      by?.userId ?? null,
      name,
      stage.installationId,
      CHANNEL,
      state,
    ],
  );
  await client.exec("SET session_replication_role = DEFAULT");
  return id;
}

async function lookBack(by: Person, note: string) {
  const id = randomUUID();
  clock += 60_000;
  // A thread has one open look back.
  const topic = await schema
    .createPostgresConversationStore(db)
    .findOrCreateThreadTopic(stage.conversationId, {
      teamId: "T0PRESS",
      channelId: CHANNEL,
      threadTs: `${clock / 1000}.000300`,
    });
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
       conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
       source_ts, due_at, note, state)
     VALUES ($1, $2, $3, $4, $5, $6, 'user', $7, '1792800000.000200',
       now() + interval '1 day', $8, 'pending')`,
    [
      id,
      stage.workspaceId,
      stage.agentId,
      stage.conversationId,
      topic.id,
      stage.turnId,
      by.userId,
      note,
    ],
  );
  await client.exec("SET session_replication_role = DEFAULT");
  return id;
}

const stateOf = async (table: string, id: string) =>
  (
    await client.query<{ state: string }>(
      `SELECT state FROM ${table} WHERE id = $1`,
      [id],
    )
  ).rows[0]?.state;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as Database;
  stage = await proposalPressStage(db);
  me = await stage.member();
  other = await stage.member();
  gone = await stage.member();
  admin = await stage.member();
  await client.query(
    "UPDATE memberships SET role = 'owner' WHERE user_id = $1",
    [admin.userId],
  );
  await client.query(
    "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
    [gone.userId],
  );
}, 60_000);

afterAll(async () => {
  await client.close();
});

describe("the work the Home tab shows a person", () => {
  test("what waits on them, what they asked for, and what they made", async () => {
    const mine = await work(me, "Mine, asking", question("Which branch?"));
    const running = await work(me, "Mine, running");
    await work(other, "Theirs, asking", permission);
    await work(other, "Theirs, running");
    const on = await routine(me, "My report");
    const paused = await routine(me, "My paused report", "paused");
    await routine(me, "My one run", "ended");
    await routine(other, "Their report");
    const back = await lookBack(me, "Look at the release");

    const shown = await workOf(me);
    expect(shown.waiting).toEqual([
      {
        sessionId: mine.id,
        requestId: mine.requestId,
        kind: "question",
        text: "Which branch?",
        place: { kind: "channel", channelId: CHANNEL },
        askedAt: mine.startedAt,
        onCard: true,
        webUrl: `${CONSOLE}/sessions/${mine.id}`,
      },
    ]);
    expect(shown.running).toEqual([
      {
        sessionId: running.id,
        title: "Mine, running",
        place: { kind: "channel", channelId: CHANNEL },
        state: "running",
        since: running.startedAt,
        permalink: null,
        webUrl: `${CONSOLE}/sessions/${running.id}`,
        stopLinkId: running.linkId,
      },
    ]);
    expect(
      shown.scheduled.map((row) => ({
        id: row.id,
        paused: row.kind === "routine" && row.paused,
      })),
    ).toEqual(
      expect.arrayContaining([
        { id: on, paused: false },
        { id: paused, paused: true },
        { id: back, paused: false },
      ]),
    );
    expect(shown.scheduled).toHaveLength(3);
  }, 30_000);

  test("what waits for its turn has no start", async () => {
    const queued = await work(me, "Mine, queued");
    await db
      .delete(schema.attempts)
      .where(eq(schema.attempts.sessionId, queued.id));
    await db
      .update(schema.turns)
      .set({ status: "queued", startedAt: null, attemptId: null })
      .where(eq(schema.turns.sessionId, queued.id));
    await db
      .update(schema.sessions)
      .set({ status: "queued" })
      .where(eq(schema.sessions.id, queued.id));
    const shown = await workOf(me);
    expect(
      shown.running.find(({ sessionId }) => sessionId === queued.id),
    ).toMatchObject({ state: "queued", since: null });
  }, 30_000);

  test("what was asked to stop is gone before it has ended, unless more waits", async () => {
    const stopped = await work(me, "Mine, stopping");
    const more = await work(me, "Mine, with more to do");
    await client.exec("SET session_replication_role = replica");
    for (const { id } of [stopped, more]) {
      const [turn] = await db
        .select({ id: schema.turns.id, attemptId: schema.turns.attemptId })
        .from(schema.turns)
        .where(eq(schema.turns.sessionId, id));
      await db.insert(schema.controlIntents).values({
        id: randomUUID(),
        sessionId: id,
        kind: "interrupt",
        targetTurnId: turn?.id as number,
        attemptId: turn?.attemptId as string,
        receiptId: randomUUID(),
        issuedAt: new Date(),
      });
    }
    await db.insert(schema.turns).values({
      sessionId: more.id,
      sequence: 2,
      message: "and this",
      status: "queued",
      channel: "slack",
      requesterKind: "user",
      requesterId: me.userId,
    });
    await client.exec("SET session_replication_role = origin");
    const shown = (await workOf(me)).running.map(({ sessionId }) => sessionId);
    expect(shown).toContain(more.id);
    expect(shown).not.toContain(stopped.id);
  }, 30_000);

  test("one who may answer for others is shown what names them, and what nobody else is there to answer", async () => {
    const calledIn = await work(
      other,
      "Theirs, calling an owner",
      question(`<@${admin.slackUserId}> may I?`),
    );
    const left = await work(gone, "Of one who left", permission);
    const theirs = await work(other, "Theirs alone", permission);
    const waiting = (await workOf(admin)).waiting.map((row) => row.sessionId);
    expect(waiting).toEqual([calledIn.id, left.id]);
    expect(waiting).not.toContain(theirs.id);
    // One of the agent's team may answer for who left, not what calls another.
    const mine = (await workOf(me)).waiting.map((row) => row.sessionId);
    expect(mine).not.toContain(calledIn.id);
    expect(mine).toContain(left.id);
    // Someone off the team may answer neither, and is told of neither.
    const off = await stage.member();
    await client.query("DELETE FROM member_team_members WHERE user_id = $1", [
      off.userId,
    ]);
    expect((await workOf(off)).waiting).toEqual([]);
  }, 30_000);

  test("a look back is shown to whoever asked for it, once it wakes its agent", async () => {
    const id = await lookBack(me, "Look at the pull request");
    const backsOf = async (person: Person, mode: "record" | "on") =>
      (await workOf(person, homeWith(mode))).scheduled
        .filter((row) => row.kind === "follow_up")
        .map((row) => row.id);
    expect(await backsOf(me, "record")).toEqual([]);
    expect(await backsOf(me, "on")).toContain(id);
    expect(await backsOf(other, "on")).not.toContain(id);
  }, 30_000);
});

test("a question about the person's own account is on their tab alone, until they answer it there", async () => {
  const asked = await work(me, "Needs my account");
  const [id, server] = [randomUUID(), randomUUID()];
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, network, connection_layers)
     VALUES ($1, $2, 'linear', 'https://mcp.example.com', 'bearer', 'public', '{user}')`,
    [server, stage.workspaceId],
  );
  await client.query(
    `INSERT INTO mcp_account_asks (id, workspace_id, agent_id, server_id, session_id,
       turn_sequence, requester_user_id, requester_slack_user_id, slack_team_id,
       slack_channel_id, slack_thread_ts, offered, state, opened_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, 1, $6, $7, 'T0PRESS', $8, $9,
       '{review,decline}', 'open', now(), now() + interval '1 day')`,
    [
      id,
      stage.workspaceId,
      stage.agentId,
      server,
      asked.id,
      me.userId,
      me.slackUserId,
      CHANNEL,
      asked.threadTs,
    ],
  );
  await client.query(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
       installation_id, kind, channel_id, thread_ts, body, dedupe_key,
       session_id, slack_user_id, status, slack_ts)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, 'notice', $5, $6,
       '{"tells":"account.ask"}'::jsonb, $7, $8, $9, 'sent', '1700000000.000900')`,
    [
      stage.workspaceId,
      stage.agentId,
      stage.slackAppId,
      stage.installationId,
      CHANNEL,
      asked.threadTs,
      `mcp_ask:${id}`,
      asked.id,
      me.slackUserId,
    ],
  );
  await client.exec("SET session_replication_role = DEFAULT");
  const home = homeWith();
  const accounts = async (person: Person) =>
    (await workOf(person, home)).waiting.filter(
      ({ kind }) => kind === "account",
    );
  expect(await accounts(me)).toMatchObject([
    {
      id,
      need: "choose",
      answers: ["use", "decline"],
      serverName: "linear",
      place: { kind: "channel", channelId: CHANNEL },
      connectUrl: `${CONSOLE}/account?server=linear#linked-accounts`,
    },
  ]);
  const answer = (person: Person) =>
    home.answerAccount(confirmed(person), at(person), id, {
      choice: "decline",
    });
  for (const one of [other, admin]) {
    expect(await accounts(one)).toEqual([]);
    expect(await answer(one)).toBe("refused");
  }
  expect(await answer(me)).toBe("taken");
  expect(await answer(me)).toBe("refused");
  expect(await accounts(me)).toEqual([]);
}, 30_000);

describe("the request a press answers", () => {
  test("is found with the card it was posted on, of the pressed agent alone", async () => {
    const asked = await work(me, "To answer", permission);
    const home = homeWith();
    const value = { s: asked.id, r: asked.requestId };
    expect(await home.cardOf(stage.agentId, value)).toMatchObject({
      channelId: CHANNEL,
      threadTs: asked.threadTs,
      asked: { kind: "permission", tool: "Bash", input: { command: "ls" } },
    });
    expect(await home.cardOf(randomUUID(), value)).toBeNull();
    expect(
      await home.cardOf(stage.agentId, { ...value, r: `req_${randomUUID()}` }),
    ).toBeNull();
  }, 30_000);
});

describe("a move from the Home tab", () => {
  const move = (
    person: Person,
    act: "routine_pause" | "routine_resume" | "follow_up_stop",
    id: string,
  ) => homeWith("on").move(confirmed(person), at(person), { act, id });

  test("pauses the person's routine and turns it back on", async () => {
    const id = await routine(me, "To pause");
    expect(await move(me, "routine_pause", id)).toBe("moved");
    expect(await stateOf("routines", id)).toBe("paused");
    expect(await move(me, "routine_resume", id)).toBe("moved");
    expect(await stateOf("routines", id)).toBe("on");
  }, 30_000);

  test("ends the person's look back, and it leaves the list", async () => {
    const id = await lookBack(me, "To stop");
    expect(await move(me, "follow_up_stop", id)).toBe("moved");
    expect(
      (await workOf(me, homeWith("on"))).scheduled.map((row) => row.id),
    ).not.toContain(id);
  }, 30_000);

  test("one outside the agent's managing team sees and stops their own look back, and nobody else's", async () => {
    const outside = await stage.member();
    await client.query("DELETE FROM member_team_members WHERE user_id = $1", [
      outside.userId,
    ]);
    const mine = await lookBack(outside, "Asked from outside");
    const theirs = await lookBack(me, "Asked from inside");
    const shown = async () =>
      (await workOf(outside)).scheduled.map((row) => row.id);
    expect(await shown()).toEqual([mine]);
    expect(await move(outside, "follow_up_stop", theirs)).toBe("refused");
    expect(await stateOf("conversation_follow_ups", theirs)).toBe("pending");
    expect(await move(outside, "follow_up_stop", mine)).toBe("moved");
    expect(await stateOf("conversation_follow_ups", mine)).toBe("cancelled");
    expect(await shown()).toEqual([]);
  }, 30_000);

  test("one that is not there is refused as one that may not be moved is", async () => {
    for (const act of [
      "routine_pause",
      "routine_resume",
      "follow_up_stop",
    ] as const) {
      expect(await move(me, act, randomUUID())).toBe("refused");
    }
  }, 30_000);
});

test("the accounts shown are the person's own", async () => {
  const github = await stage.member({ provider: "github" });
  const read = (person: Person) =>
    homeWith().accounts(confirmed(person), at(person));
  expect(await read(me)).toEqual({
    slack: { id: await linkOf(me), name: null, tenant: null },
    github: null,
    githubLinkable: false,
  });
  expect(await read(github)).toEqual({
    slack: null,
    github: { id: await linkOf(github), name: null, tenant: null },
    githubLinkable: false,
  });
  expect(
    await homeWith("record", true).accounts(confirmed(me), at(me)),
  ).toMatchObject({ githubLinkable: true });
}, 30_000);

const linkOf = async (person: Person) =>
  (
    await client.query<{ id: string }>(
      "SELECT id FROM linked_accounts WHERE user_id = $1",
      [person.userId],
    )
  ).rows[0]?.id as string;

/** The Home tabs waiting to be drawn, taken off the line. */
const tabsToDraw = async () =>
  (
    await client.query<{ agent_id: string; user: string }>(
      `DELETE FROM slack_inbound_events WHERE event_type = 'app_home_opened'
       RETURNING agent_id, payload -> 'event' ->> 'user' AS user`,
    )
  ).rows;

test("an account is unlinked for its own person alone, and their tab of every agent is drawn again", async () => {
  const leaving = await stage.member();
  const link = await linkOf(leaving);
  // A second agent's app in the same Slack workspace.
  const [agent, app] = [randomUUID(), randomUUID()];
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO agents SELECT (jsonb_populate_record(a, jsonb_build_object(
       'id', $1::text, 'name', 'second', 'slug', 'second'))).*
     FROM agents a WHERE id = $2`,
    [agent, stage.agentId],
  );
  await client.query(
    `INSERT INTO slack_apps SELECT (jsonb_populate_record(a, jsonb_build_object(
       'id', $1::text, 'agent_id', $2::text, 'app_id', 'A0SECOND'))).*
     FROM slack_apps a WHERE id = $3`,
    [app, agent, stage.slackAppId],
  );
  await client.query(
    "UPDATE slack_installations SET status = 'verified', verified_at = now(), bot_user_id = 'U0BOT' WHERE id = $1",
    [stage.installationId],
  );
  await client.query(
    `INSERT INTO slack_installations SELECT (jsonb_populate_record(i,
       jsonb_build_object('id', $1::text, 'app_id', 'A0SECOND'))).*
     FROM slack_installations i WHERE id = $2`,
    [randomUUID(), stage.installationId],
  );
  await client.exec("SET session_replication_role = DEFAULT");
  await tabsToDraw();
  const unlink = (person: Person, id: string) =>
    homeWith().unlink(confirmed(person), at(person), id);

  expect(await unlink(me, link)).toBe("refused");
  expect(await unlink(admin, link)).toBe("refused");
  expect(await tabsToDraw()).toEqual([]);

  expect(await unlink(leaving, link)).toBe("unlinked");
  const drawn = await tabsToDraw();
  expect(drawn.map(({ agent_id }) => agent_id).sort()).toEqual(
    [stage.agentId, agent].sort(),
  );
  expect(new Set(drawn.map(({ user }) => user))).toEqual(
    new Set([leaving.slackUserId]),
  );
  expect(await unlink(leaving, link)).toBe("refused");
}, 30_000);

test("a redraw is the tab opened again, in the line of what Slack sends", async () => {
  await homeWith().redraw(at(me));
  const { rows } = await client.query<{ payload: { event: unknown } }>(
    `SELECT payload FROM slack_inbound_events
     WHERE event_type = 'app_home_opened' AND status = 'received'`,
  );
  expect(rows.map(({ payload }) => payload.event)).toEqual([
    { type: "app_home_opened", user: me.slackUserId, tab: "home" },
  ]);
});

/** The api role's presses over `services`, each signed as Slack signs it. */
function pressesOver(services: Services) {
  const { authorization } = services;
  const signingSecret = randomUUID();
  const sink = new MemoryLogSink();
  const shown: string[] = [];
  const show = async (_token: string, { view }: { view: unknown }) => {
    shown.push(JSON.stringify(view));
    return { viewId: "V0SHOWN" };
  };
  const stops = createSessionStop({
    authorization,
    fromThread: true,
    stops: schema.createPostgresSessionStops(db),
    interrupts: createInterruptService({
      authorization,
      store: schema.createPostgresTurnInterrupts(db, { logger }),
    }),
  });
  const inbox = wireInbox(
    { db, secretKey: testBox },
    authorization,
  ).pendingRequests;
  const viewSeals = viewNoteSeals(secretKey);
  const service = wireSlackInteractions({
    db,
    secrets: () => ({ get: async () => "for tests" }),
    signingSecrets: {
      known: () => true,
      forAgent: async () => ({
        workspaceId: stage.workspaceId,
        slackAppId: stage.slackAppId,
        appId: stage.appId,
        signingSecret,
      }),
    },
    gate: openSlackEventsGate,
    botApi: {
      userInfo: async (_token: string, id: string) => ({
        id,
        team_id: "T0PRESS",
      }),
      postEphemeral: async () => ({ httpStatus: 200, body: { ok: true } }),
      openView: show,
      pushView: show,
      updateView: show,
      updateMessage: async () => {},
    },
    viewSeals,
    answerPress: async () => {},
    authorization,
    agents: {
      resolveSlackEvent: async () => ({
        status: "resolved",
        workspaceId: stage.workspaceId,
        agentId: stage.agentId,
        identity: { id: randomUUID(), revision: 1 },
        installationId: stage.installationId,
        botUserId: "U0BOT",
        credentialRef: "slack-bot",
        allowedBotUserIds: [],
        werftBotUserIds: ["U0BOT"],
      }),
    },
    bindings: schema.createPostgresSurfaceBindingStore(db),
    channelMembers: services.channelMembers,
    startChannels: { named: async () => null, botName: async () => null },
    githubOAuth: { client: async () => null },
    sharing: { sharingOf: async () => "internal" },
    guestsIn: async () => "absent",
    pending: inbox,
    sessions: services.sessions,
    catalog: { repositories: {} },
    stops,
    tasks: {},
    outbox: schema.createPostgresSlackOutboxStore(db),
    consoleOrigin: CONSOLE,
    lookAroundTargets: async () => "unchecked",
    channelReads: {},
    routineCards: {},
    logger: new StructuredLogger({ sinks: [sink] }),
    agentSettings: {},
  } as unknown as SlackInteractionsStageDeps);
  const results = () =>
    sink.records
      .filter(({ message }) => message === "Slack interaction handled")
      .map(({ fields }) => String(fields?.result))
      .filter((result) => result !== "accepted");
  /** What the press came to, once its work after the answer is done. */
  async function press(
    person: Person,
    actionId: string,
    value: unknown,
    from: {
      view?: {
        id: string;
        type: string;
        callback_id?: string;
        private_metadata?: string;
      };
    } & Record<string, unknown> = {
      container: { type: "view" },
      view: { id: "V0HOME", type: "home" },
    },
  ): Promise<string | undefined> {
    const before = results().length;
    // As the window was filled: its note signed.
    const view = from.view?.private_metadata
      ? {
          ...from.view,
          private_metadata: await viewSeals.seal(
            {
              viewId: from.view.id,
              callbackId: from.view.callback_id ?? "",
            },
            from.view.private_metadata,
          ),
        }
      : from.view;
    const body = `payload=${encodeURIComponent(
      JSON.stringify({
        type: "block_actions",
        api_app_id: stage.appId,
        team: { id: "T0PRESS" },
        user: { id: person.slackUserId },
        trigger_id: `trigger.${randomUUID()}`,
        actions: [
          {
            type: "button",
            action_id: actionId,
            value: typeof value === "string" ? value : JSON.stringify(value),
          },
        ],
        ...from,
        view,
      }),
    )}`;
    const timestamp = String(Math.floor(Date.now() / 1000));
    await service.receive({
      agentId: stage.agentId,
      rawBody: new TextEncoder().encode(body),
      timestamp,
      signature: `v0=${createHmac("sha256", signingSecret)
        .update(`v0:${timestamp}:${body}`)
        .digest("hex")}`,
    });
    const deadline = Date.now() + 15_000;
    while (results().length === before && Date.now() < deadline) {
      await Bun.sleep(5);
    }
    return results().at(-1);
  }
  return { press, shown, stops, inbox };
}

const stopping = async (sessionId: string) =>
  (
    await client.query("SELECT 1 FROM control_intents WHERE session_id = $1", [
      sessionId,
    ])
  ).rows.length;
const consoleOf = (person: Person) =>
  consoleCallerOf(confirmed(person), stage.workspaceId);
const A = SLACK_INTERACTION_ACTIONS;
const { actions: ACTIONS } = DEFAULT_SURFACE_CEILING;
const setBinding = (
  kind: "public_channel" | "private_channel",
  mode: "on" | "off" = "on",
  actions: readonly string[] = ACTIONS,
) =>
  client.query(
    `UPDATE surface_bindings SET surface_kind = $2, mode = $3,
       ceiling_actions = $4 WHERE agent_id = $1`,
    [stage.agentId, kind, mode, actions],
  );
const rowOf = async (person: Person, id: string, home = homeWith()) =>
  (await workOf(person, home)).running.find((row) => row.sessionId === id);

describe("the Home tab and the channels its work stands in", () => {
  beforeAll(async () => {
    await client.query(
      `UPDATE slack_installations SET status = 'verified',
         verified_at = now() - interval '1 hour', bot_user_id = 'U0BOT'
       WHERE id = $1`,
      [stage.installationId],
    );
    await db.insert(schema.agentIdentities).values({
      id: randomUUID(),
      workspaceId: stage.workspaceId,
      agentId: stage.agentId,
      provider: "slack_bot",
      installationId: stage.installationId,
      externalPrincipalId: "U0BOT",
      credentialRef: "slack-bot",
    });
    await schema.createPostgresSlackPeopleKindStore(db).rememberRead(
      stage.installationId,
      [me, other, admin].map(({ slackUserId }) => ({
        slackUserId,
        kind: "member" as const,
      })),
      new Date(),
    );
  });
  afterAll(() => setBinding("public_channel"));

  test.each([
    ["takes requests", "on", ACTIONS],
    ["is turned off", "off", ACTIONS],
    ["is only read", "on", ["session.read"]],
  ] as const)(
    "[Stop] is there and stops the work while its channel %s",
    async (_how, mode, actions) => {
      await setBinding("public_channel", mode, actions);
      const mine = await work(me, "Mine, to stop");
      expect((await rowOf(me, mine.id))?.stopLinkId).toBe(mine.linkId);
      const { press, shown } = pressesOver(servicesOver());
      const value = { s: mine.id, r: mine.linkId };
      expect(await press(me, A.homeStopWork, value)).toBe("home:work_stopped");
      expect(await stopping(mine.id)).toBe(1);
      expect(shown).toEqual([]);
      expect(await rowOf(me, mine.id)).toBeUndefined();
    },
    30_000,
  );

  test("[Stop] is not there for one who may not stop the work, and stops nothing", async () => {
    await setBinding("public_channel");
    const mine = await work(me, "Mine, not mine to stop");
    const services = servicesOver();
    const { authorization } = services;
    const held: Services = {
      ...services,
      authorization: {
        ...authorization,
        authorize: async (request, options) => {
          const decided = await authorization.authorize(request, options);
          return request.action === "session.control"
            ? { ...decided, outcome: "deny", reason_code: "role" }
            : decided;
        },
      },
    };
    const row = await rowOf(me, mine.id, homeWith("record", false, held));
    expect(row?.title).toBe("Mine, not mine to stop");
    expect(row?.stopLinkId).toBeNull();
    const { press, shown } = pressesOver(held);
    const value = { s: mine.id, r: mine.linkId };
    expect(await press(me, A.homeStopWork, value)).toBe(
      "home:refused:not_permitted",
    );
    expect(await stopping(mine.id)).toBe(0);
    expect(shown.at(-1)).toContain("you don't have permission");
  }, 30_000);

  test.each([
    ["was closed", "closed_at = now(), closed_reason = 'completed'"],
    ["was cut off", "revoked_at = now()"],
  ])(
    "[Stop] is not there once the work's thread %s",
    async (_how, over) => {
      await setBinding("public_channel");
      const mine = await work(me, "Mine, its thread over");
      await client.exec("SET session_replication_role = replica");
      await client.query(`UPDATE session_links SET ${over} WHERE id = $1`, [
        mine.linkId,
      ]);
      await client.exec("SET session_replication_role = DEFAULT");
      const row = await rowOf(me, mine.id);
      expect(row?.title).toBe("Mine, its thread over");
      expect(row?.stopLinkId).toBeNull();
    },
    30_000,
  );

  const present = (people: Person[], channelId = CHANNEL) =>
    schema.createPostgresChannelMemberStore(db).remember(
      stage.installationId,
      channelId,
      people.map(({ slackUserId }) => slackUserId),
      new Date(),
    );

  test("[Stop] is the console's own stop in a private channel, whoever presses it", async () => {
    await setBinding("private_channel");
    await present([other]);
    for (const [starter, presser, stops] of [
      [other, other, true],
      [me, me, false],
      [other, admin, false],
    ] as const) {
      const one = await work(starter, "Private work");
      const { press, shown, stops: consoleStops } = pressesOver(servicesOver());
      const value = { s: one.id, r: one.linkId };
      expect(await press(presser, A.homeStopWork, value)).toBe(
        stops ? "home:work_stopped" : "home:refused:not_permitted",
      );
      expect(await stopping(one.id)).toBe(stops ? 1 : 0);
      if (stops) continue;
      expect(shown.at(-1)).toContain("you don't have permission");
      expect(
        await consoleStops.stop(consoleOf(presser), one.id, {
          idempotencyKey: randomUUID(),
        }),
      ).toEqual({ outcome: "not_permitted" });
    }
    // Nor while Slack does not say who is in the channel.
    await client.query("DELETE FROM slack_channel_member_cache");
    const one = await work(other, "Private work, nobody known");
    const { press } = pressesOver(servicesOver());
    const value = { s: one.id, r: one.linkId };
    expect(await press(other, A.homeStopWork, value)).toBe(
      "home:refused:not_permitted",
    );
    expect(await stopping(one.id)).toBe(0);
  }, 60_000);

  test("work in a private channel is shown at once when its list has to be read, and said to be missing when it cannot be", async () => {
    await setBinding("private_channel");
    await schema.createPostgresSecretStore(db, secretKey).put(
      {
        workspaceId: stage.workspaceId,
        owner: { kind: "slack_app", id: stage.slackAppId },
        purpose: "slack_bot_token",
      } as never,
      randomUUID() as never,
    );
    const mine = await work(other, "Mine, in private");
    const asked = await work(other, "Mine, asking in private", permission);
    const answering = () =>
      servicesOver(async () =>
        Response.json({ ok: true, members: [other.slackUserId] }),
      );
    const list = (services: Services) => homeWith("record", false, services);
    const ids = ({ running, waiting }: Awaited<ReturnType<typeof workOf>>) =>
      [...running, ...waiting].map(({ sessionId }) => String(sessionId));
    const stale = () =>
      client.query(
        "UPDATE slack_channel_member_cache SET fetched_at = now() - interval '6 minutes'",
      );

    await client.query("DELETE FROM slack_channel_member_cache");
    const cold = await workOf(other, list(answering()));
    expect(ids(cold)).toEqual(expect.arrayContaining([mine.id, asked.id]));
    expect(cold.unread).toBe(false);

    // The window of them all, and the one drawn again after a press in it.
    await stale();
    const { press, shown } = pressesOver(answering());
    await press(other, A.homeShowAll, "running");
    expect(shown.at(-1)).toContain("Mine, in private");
    await stale();
    await press(
      other,
      A.homeStopWork,
      { s: mine.id, r: mine.linkId },
      {
        container: { type: "view" },
        view: {
          id: "V0LIST",
          type: "modal",
          callback_id: "home.list",
          private_metadata: "running",
        },
      },
    );
    expect(shown.at(-1)).toContain("Private work, nobody known");
    expect(shown.at(-1)).not.toContain("Mine, in private");

    await stale();
    const failed = await workOf(other);
    expect(ids(failed)).not.toContain(asked.id);
    expect(failed.unread).toBe(true);
    const unanswered = pressesOver(servicesOver());
    await unanswered.press(other, A.homeShowAll, "running");
    expect(unanswered.shown.at(-1)).toContain("isn't shown because");

    // Work that only runs counts, and work that only waits for an answer.
    const runner = await stage.member();
    await work(runner, "Runs and asks nothing");
    expect((await workOf(runner)).unread).toBe(true);
    const asker = await stage.member();
    await work(asker, "Asks and does no more", permission);
    expect((await workOf(asker)).unread).toBe(true);

    // One with nothing there is told nothing of it: a look back counts once it
    // wakes its agent.
    await lookBack(admin, "Look in private");
    expect((await workOf(admin, homeWith("record"))).unread).toBe(false);
    expect((await workOf(admin)).unread).toBe(true);
    // One that waits for a person stands there too.
    await client.query(
      `UPDATE conversation_follow_ups SET state = 'held',
         end_reason = 'thread_quiet', held_at = now()
       WHERE asked_by_id = $1 AND state = 'pending'`,
      [admin.userId],
    );
    expect((await workOf(admin)).unread).toBe(true);
    // Nor is one who opens another agent's tab told of this one's.
    const elsewhere = { agentId: randomUUID() };
    for (const person of [runner, asker, admin]) {
      const theirs = await homeWith("on").work(confirmed(person), {
        ...at(person),
        ...elsewhere,
      });
      expect(theirs.unread).toBe(false);
    }
  }, 60_000);

  test("a routine is turned back on from the tab as the console lets it be, where only Slack tells the channel is public", async () => {
    const id = await routine(admin, "In a channel of no known kind", "paused");
    // The agent has no live binding there to say what kind it is.
    await client.query(
      "UPDATE routines SET channel_id = 'C0UNBOUND' WHERE id = $1",
      [id],
    );
    for (const [name, resume, moved] of [
      [null, false, "refused"],
      ["general", true, "moved"],
    ] as const) {
      const home = homeWith("record", false, servicesOver(), name);
      const { scheduled } = await workOf(admin, home);
      expect(scheduled.find((one) => one.id === id)).toMatchObject({
        may: { resume },
      });
      expect(
        await home
          .move(confirmed(admin), at(admin), { act: "routine_resume", id })
          .catch(() => "refused"),
      ).toBe(moved);
    }
  }, 60_000);

  /** Makes it work another agent handed on, which has no thread of its own. */
  const handedOn = async (
    id: string,
    conversationId: string = stage.conversationId,
  ) => {
    await client.exec("SET session_replication_role = replica");
    for (const [query, ...values] of [
      ["DELETE FROM slack_outbox WHERE session_id = $1"],
      ["DELETE FROM session_links WHERE session_id = $1"],
      [
        `UPDATE sessions SET handed_by_agent_id = $2, handed_share_scope = 'workspace',
           parent_conversation_id = $3 WHERE id = $1`,
        GIVER,
        conversationId,
      ],
      [
        `INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
         SELECT id, owner_id, workspace_id, 'private' FROM sessions WHERE id = $1`,
      ],
    ] as const) {
      await client.query(query, [id, ...values]);
    }
    await client.exec("SET session_replication_role = DEFAULT");
  };
  const GIVER = randomUUID();

  test("work another agent handed on is not among what the person runs, and what it asks them is answered on the web, by them alone", async () => {
    await setBinding("public_channel");
    const doing = await work(me, "Handed on, running");
    const asking = await work(me, "Handed on, asking", permission);
    for (const { id } of [doing, asking]) await handedOn(id);
    const mine = await workOf(me);
    expect(mine.running.map(({ sessionId }) => sessionId)).not.toContain(
      doing.id,
    );
    expect(
      mine.waiting.find(({ sessionId }) => sessionId === asking.id),
    ).toMatchObject({
      onCard: false,
      webUrl: `${CONSOLE}/sessions/${asking.id}`,
    });
    for (const one of [other, admin]) {
      const { running, waiting } = await workOf(one);
      expect(
        [...running, ...waiting].map(({ sessionId }) => sessionId),
      ).not.toContain(asking.id);
    }
    // A button made up for it opens no window that takes an answer.
    const { press, shown } = pressesOver(servicesOver());
    const value = { s: asking.id, r: asking.requestId };
    expect(await press(me, A.homeAnswer, value)).toBe("home:refused:no_card");
    expect(shown.at(-1)).toContain(`${CONSOLE}/sessions/${asking.id}`);
  }, 60_000);

  test("what work handed on in a private channel asks is said to be missing while the agent there cannot tell who is in it", async () => {
    const asker = await stage.member();
    const conversationId = randomUUID();
    await client.exec("SET session_replication_role = replica");
    await client.query(
      `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
       VALUES ($1, $2, $3, 'channel', 'T0PRESS', 'C0GIVER')`,
      [conversationId, stage.workspaceId, GIVER],
    );
    await client.exec("SET session_replication_role = DEFAULT");
    const running = await work(asker, "Handed on in private, running");
    await handedOn(running.id, conversationId);
    // It is on no list, so nothing of it is missing.
    expect((await workOf(asker)).unread).toBe(false);
    const asking = await work(asker, "Handed on in private", permission);
    await handedOn(asking.id, conversationId);

    const services = servicesOver();
    const asked: unknown[] = [];
    const channelMembers = {
      ...services.channelMembers,
      answerMembership: (
        input: Parameters<typeof services.channelMembers.answerMembership>[0],
      ) => {
        asked.push([input.agentId, input.channelId]);
        return services.channelMembers.answerMembership(input);
      },
    };
    const home = homeWith("record", false, { ...services, channelMembers });
    expect(await workOf(asker, home)).toMatchObject({
      waiting: [],
      unread: true,
    });
    expect(asked).toEqual([[GIVER, "C0GIVER"]]);
    // Nobody else is told so, nor is the asker on another agent's tab.
    expect((await workOf(await stage.member(), home)).unread).toBe(false);
    const elsewhere = { ...at(asker), agentId: randomUUID() };
    expect((await home.work(confirmed(asker), elsewhere)).unread).toBe(false);
  }, 60_000);

  /** Makes it the asker's own session, attached to its thread for them alone. */
  const attachedTo = async (
    asker: Person,
    { id, threadTs }: Awaited<ReturnType<typeof work>>,
  ) => {
    await client.exec("SET session_replication_role = replica");
    for (const query of [
      "DELETE FROM slack_outbox WHERE session_id = $1",
      "DELETE FROM session_links WHERE session_id = $1",
      "UPDATE sessions SET parent_conversation_id = NULL WHERE id = $1",
      `INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
       SELECT id, owner_id, workspace_id, 'private' FROM sessions WHERE id = $1`,
    ]) {
      await client.query(query, [id]);
    }
    await client.exec("SET session_replication_role = DEFAULT");
    await db.insert(schema.threadPersonalSessions).values({
      sessionId: id,
      workspaceId: stage.workspaceId,
      agentId: stage.agentId,
      installationId: stage.installationId,
      channelId: CHANNEL,
      threadTs,
      requesterUserId: asker.userId,
      postMode: "review",
    });
  };

  test("work a person asked for in a thread with their own account is on their tab alone, answered and stopped on the web", async () => {
    await setBinding("public_channel");
    const doing = await work(me, "With my account, running");
    const asking = await work(me, "With my account, asking", permission);
    for (const one of [doing, asking]) await attachedTo(me, one);
    const mine = await workOf(me);
    const from = { kind: "channel", channelId: CHANNEL };
    expect(
      mine.running.find(({ sessionId }) => sessionId === doing.id),
    ).toMatchObject({
      place: from,
      stopLinkId: null,
      webUrl: `${CONSOLE}/sessions/${doing.id}`,
    });
    expect(
      mine.waiting.find(({ sessionId }) => sessionId === asking.id),
    ).toMatchObject({
      place: from,
      onCard: false,
      webUrl: `${CONSOLE}/sessions/${asking.id}`,
    });
    for (const one of [other, admin]) {
      const { running, waiting } = await workOf(one);
      const shown = [...running, ...waiting].map(({ sessionId }) => sessionId);
      expect(shown).not.toContain(doing.id);
      expect(shown).not.toContain(asking.id);
    }

    // Buttons made up for it do nothing, whoever presses them.
    const { press, shown, inbox } = pressesOver(servicesOver());
    const value = { s: asking.id, r: asking.requestId };
    const window = {
      container: { type: "view" },
      view: {
        id: "V0ANSWER",
        type: "modal",
        callback_id: "home.answer",
        private_metadata: JSON.stringify({
          ...value,
          c: CHANNEL,
          m: `${asking.startedAt.getTime() / 1000}.000200`,
          t: asking.threadTs,
          h: true,
        }),
      },
    };
    for (const one of [me, other, admin]) {
      expect(await press(one, A.homeAnswer, value)).toBe(
        "home:refused:no_card",
      );
      expect(shown.at(-1)).not.toContain("With my account");
      expect(await press(one, A.permissionAllow, value, window)).toStartWith(
        "home:refused:",
      );
      expect(
        await press(one, A.homeStopWork, { s: doing.id, r: doing.linkId }),
      ).toBe("home:refused:no_thread");
    }
    expect(await stopping(doing.id)).toBe(0);
    const open = async (person: Person) =>
      (await inbox.listAnswerable(consoleOf(person))).items.map(
        ({ request }) => request.request_id,
      );
    expect(await open(me)).toContain(asking.requestId);
    expect(await open(admin)).not.toContain(asking.requestId);
  }, 60_000);

  test("the title of work done with their own account opens its session on the web, or the post they asked with where there is no web address", async () => {
    await setBinding("public_channel");
    const attached = await work(me, "With my account, from a post");
    const plain = await work(me, "Answered in the thread");
    await attachedTo(me, attached);
    const permalink = "https://acme.slack.com/archives/C0PRESS/p1700000000";
    for (const { id, threadTs } of [attached, plain]) {
      await db
        .update(schema.turns)
        .set({
          slackMessage: {
            team_id: "T0PRESS",
            channel_id: CHANNEL,
            ts: threadTs,
            thread_ts: null,
            permalink,
          },
        })
        .where(eq(schema.turns.sessionId, id));
    }
    expect(await rowOf(me, attached.id)).toMatchObject({
      permalink: null,
      webUrl: `${CONSOLE}/sessions/${attached.id}`,
    });
    expect(await rowOf(me, plain.id)).toMatchObject({ permalink });
    const noWeb = homeWith("record", false, servicesOver(), null, null);
    expect(await rowOf(me, attached.id, noWeb)).toMatchObject({
      permalink,
      webUrl: null,
    });
  }, 60_000);

  test("unlinking Slack on the tab stops what its person asked for with their own account, and nobody else's", async () => {
    const [leaving, staying] = [await stage.member(), await stage.member()];
    const ofThem = async (asker: Person) => {
      const doing = await work(asker, "Runs with their account");
      const asking = await work(asker, "Asks with their account", permission);
      const [link] = await db
        .select()
        .from(schema.linkedAccounts)
        .where(eq(schema.linkedAccounts.userId, asker.userId));
      if (link === undefined) throw new Error("no link");
      for (const one of [doing, asking]) {
        await attachedTo(asker, one);
        await db
          .update(schema.turns)
          .set({
            requesterAuth: {
              method: "slack_link",
              installation_id: stage.installationId,
              linked_account_id: link.id,
              linked_account_revision: link.revision,
              slack_user_kind: "member",
            },
          })
          .where(eq(schema.turns.sessionId, one.id));
      }
      return { link: link.id, doing: doing.id, asking: asking.id };
    };
    const [theirs, others] = [await ofThem(leaving), await ofThem(staying)];
    const waits = async (id: string) =>
      (
        await db
          .select({ resolvedAt: schema.pendingRequests.resolvedAt })
          .from(schema.pendingRequests)
          .where(eq(schema.pendingRequests.sessionId, id))
      ).some(({ resolvedAt }) => resolvedAt === null);
    const stop = () => schema.interruptRevokedTurns(db, stage.workspaceId);
    await stop();
    expect(await stopping(theirs.doing)).toBe(0);
    expect(await waits(theirs.asking)).toBe(true);

    expect(
      await homeWith().unlink(confirmed(leaving), at(leaving), theirs.link),
    ).toBe("unlinked");
    await stop();
    expect(await stopping(theirs.doing)).toBe(1);
    expect(await waits(theirs.asking)).toBe(false);
    expect(await stopping(others.doing)).toBe(0);
    expect(await waits(others.asking)).toBe(true);
  }, 60_000);

  test("nothing of a conversation an owner hid is on the tab", async () => {
    await setBinding("public_channel");
    const doing = await work(me, "Mine, hidden while it runs");
    const asking = await work(me, "Mine, hidden while it asks", permission);
    const kept = await work(me, "Mine, not hidden");
    const home = homeWith("on");
    const shown = async () => {
      const { running, waiting } = await workOf(me, home);
      return [...running, ...waiting].map(({ sessionId }) => String(sessionId));
    };
    expect(await shown()).toEqual(
      expect.arrayContaining([doing.id, asking.id, kept.id]),
    );
    for (const { id } of [doing, asking]) {
      const done = await schema
        .createPostgresConversationHiding(db, "disabled")
        .hide({
          workspaceId: stage.workspaceId,
          userId: admin.userId,
          viewer: {
            userId: admin.userId,
            apiKeyId: null,
            keyAgentId: null,
            agentIds: [stage.agentId],
            privateChannels: [],
          } as never,
          principal: consoleOf(admin),
          receiptId: randomUUID(),
          reasonWritten: false,
          ref: { by: "id", id },
        });
      expect(done.outcome).toBe("hidden");
    }
    const left = await shown();
    expect(left).toContain(kept.id);
    expect(left).not.toContain(doing.id);
    expect(left).not.toContain(asking.id);
    expect(
      await home.cardOf(stage.agentId, { s: asking.id, r: asking.requestId }),
    ).toBeNull();
  }, 60_000);

  test("a request whose asker is out of its private channel is answered in its thread and in the console's inbox by another who may", async () => {
    await setBinding("private_channel");
    await present([other, admin]);
    // Asked by a worker that still waits for the answer.
    const asks = async (title: string) => {
      const asked = await work(me, title, permission);
      await client.exec("SET session_replication_role = replica");
      for (const query of [
        "UPDATE pending_requests SET parked_at = NULL, park_at = now() + interval '1 hour' WHERE session_id = $1",
        "UPDATE sessions SET status = 'running', admission_state = 'active', pause_reason = NULL WHERE id = $1",
        "UPDATE attempts SET state = 'running' WHERE session_id = $1",
        "UPDATE turns SET status = 'running' WHERE session_id = $1",
      ]) {
        await client.query(query, [asked.id]);
      }
      await settleSession(db, asked.id);
      await client.exec("SET session_replication_role = DEFAULT");
      return asked;
    };
    const inThread = await asks("Asks in the thread");
    const onWeb = await asks("Asks on the web");
    const { press, inbox } = pressesOver(servicesOver());
    const theirs = async () =>
      (await inbox.listAnswerable(consoleOf(admin))).items.map(
        ({ request }) => request.request_id,
      );
    const { requestId } = onWeb;
    expect(await theirs()).toEqual(
      expect.arrayContaining([inThread.requestId, requestId]),
    );
    // It is not theirs to wait for: the Home tab does not name it.
    const { waiting } = await workOf(admin);
    expect(waiting).not.toContainEqual(expect.objectContaining({ requestId }));

    const ts = `${inThread.startedAt.getTime() / 1000}.000200`;
    expect(
      await press(
        admin,
        A.permissionAllow,
        { s: inThread.id, r: inThread.requestId },
        {
          channel: { id: CHANNEL },
          container: { type: "message", message_ts: ts, channel_id: CHANNEL },
          message: { ts, thread_ts: inThread.threadTs },
        },
      ),
    ).toBe("answered");
    await inbox.answer(consoleOf(admin), onWeb.id, {
      idempotencyKey: randomUUID(),
      body: { request_id: requestId, kind: "permission", decision: "allow" },
    });
    const left = await theirs();
    expect(left).not.toContain(inThread.requestId);
    expect(left).not.toContain(requestId);
  }, 60_000);

  describe("work moved to a code channel", () => {
    let opened = 0;

    /** One Slack said is a member, with no work yet. */
    async function newcomer(): Promise<Person> {
      const person = await stage.member();
      await schema
        .createPostgresSlackPeopleKindStore(db)
        .rememberRead(
          stage.installationId,
          [{ slackUserId: person.slackUserId, kind: "member" }],
          new Date(),
        );
      return person;
    }

    /** Moves it as the store does once Slack opened the channel. */
    async function moved(
      by: Person,
      one: Awaited<ReturnType<typeof work>>,
      isPrivate = false,
    ) {
      opened += 1;
      const channelId = `C0CODE${opened}`;
      const store = schema.createPostgresCodeChannelStore(db);
      const asked = await store.ask({
        sessionId: one.id,
        requestedBy: by.userId,
        slackUserId: by.slackUserId,
        locale: "en",
      });
      if (asked.outcome !== "asked") throw new Error(JSON.stringify(asked));
      await store.opened(asked.id, channelId);
      expect(
        await store.move(asked.id, { originPrivate: isPrivate, isPrivate }),
      ).toBe("moved");
      const [link] = await db
        .select({ id: schema.sessionLinks.id })
        .from(schema.sessionLinks)
        .where(
          and(
            eq(schema.sessionLinks.sessionId, one.id),
            eq(schema.sessionLinks.channelId, channelId),
          ),
        );
      return { channelId, linkId: link?.id as string };
    }
    const named = async (
      person: Person,
      one: { id: string },
      home = homeWith(),
    ) => {
      const { running, waiting, unread } = await workOf(person, home);
      return {
        running: running.some(({ sessionId }) => sessionId === one.id),
        waiting: waiting.some(({ sessionId }) => sessionId === one.id),
        unread,
      };
    };
    const HERE = { running: true, waiting: false, unread: false };
    const ASKS = { running: false, waiting: true, unread: false };
    const NOT_HERE = { running: false, waiting: false, unread: false };

    beforeAll(async () => {
      await db.execute(sql`
        UPDATE slack_apps SET bot_scopes = ARRAY['code_channels:manage']
        WHERE id = ${stage.slackAppId}::uuid`);
      await db.execute(sql`
        UPDATE surface_bindings SET external_shared = false,
          external_shared_at = now()
        WHERE agent_id = ${stage.agentId}::uuid`);
    });

    test("is shown to who asked for it alone, with the code channel as its place and its link", async () => {
      await setBinding("public_channel");
      const mover = await newcomer();
      const doing = await work(mover, "Moved, running");
      const went = await moved(mover, doing);
      expect(await rowOf(mover, doing.id)).toMatchObject({
        place: { kind: "channel", channelId: went.channelId },
        permalink: `https://slack.com/archives/${went.channelId}`,
        stopLinkId: went.linkId,
      });
      expect(await named(other, doing)).toEqual(NOT_HERE);
      expect(
        await homeWith().codeChannels(stage.workspaceId, [
          CHANNEL,
          went.channelId,
        ]),
      ).toEqual(new Set([went.channelId]));
      expect(
        await homeWith().codeChannels(randomUUID(), [went.channelId]),
      ).toEqual(new Set());

      const { press } = pressesOver(servicesOver());
      const earlier = { s: doing.id, r: doing.linkId };
      expect(await press(mover, A.homeStopWork, earlier)).toBe(
        "home:refused:no_thread",
      );
      const value = { s: doing.id, r: went.linkId };
      expect(await press(mover, A.homeStopWork, value)).toBe(
        "home:work_stopped",
      );
      expect(await stopping(doing.id)).toBe(1);
    }, 60_000);

    test("asks there: its request is answered on the web until its card is up in the code channel", async () => {
      await setBinding("public_channel");
      const mover = await newcomer();
      const asking = await work(mover, "Moved, asking", permission);
      const went = await moved(mover, asking);
      const place = { kind: "channel", channelId: went.channelId };
      const row = async () =>
        (await workOf(mover)).waiting.find(
          ({ sessionId }) => sessionId === asking.id,
        );
      expect(await row()).toMatchObject({ place, onCard: false });
      expect(await named(other, asking)).toEqual(NOT_HERE);

      const ts = `${asking.startedAt.getTime() / 1000}.000900`;
      await client.exec("SET session_replication_role = replica");
      await db.execute(sql`
        INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
          installation_id, kind, channel_id, thread_ts, body, dedupe_key,
          session_id, session_link_id, status, slack_ts)
        SELECT ${randomUUID()}::uuid, l.workspace_id, l.agent_id,
          ${stage.slackAppId}::uuid, l.installation_id, 'input_notice',
          l.channel_id, l.thread_id, '{}'::jsonb,
          'prompt:' || l.id || ':' || ${asking.requestId}::text, l.session_id,
          l.id, 'sent', ${ts}
        FROM session_links l WHERE l.id = ${went.linkId}::uuid`);
      await client.exec("SET session_replication_role = DEFAULT");
      expect(await row()).toMatchObject({ place, onCard: true });
      const { press, shown } = pressesOver(servicesOver());
      const value = { s: asking.id, r: asking.requestId };
      expect(await press(mover, A.homeAnswer, value)).toBe("home:view_filled");
      expect(shown.at(-1)).toContain(went.channelId);
    }, 60_000);

    test.each([
      ["running", undefined, HERE],
      ["asking", permission, ASKS],
    ] as const)(
      "from a private channel, %s, is shown to one who is in both channels now",
      async (how, asks, shown) => {
        await setBinding("private_channel");
        const mover = await newcomer();
        const one = await work(mover, `Moved in private, ${how}`, asks);
        const { channelId } = await moved(mover, one, true);
        for (const [origin, code, seen] of [
          [[mover], [mover], shown],
          [[other], [mover], NOT_HERE],
          [[mover], [other], NOT_HERE],
        ] as const) {
          await present([...origin]);
          await present([...code], channelId);
          expect(await named(mover, one)).toEqual(seen);
          expect(await named(other, one)).toEqual(NOT_HERE);
        }
        // Slack does not say who is in the code channel: said to be missing.
        await present([mover]);
        await client.query(
          "DELETE FROM slack_channel_member_cache WHERE channel_id = $1",
          [channelId],
        );
        expect(await named(mover, one)).toEqual({ ...NOT_HERE, unread: true });
        // Both lists are read as the tab opens.
        await schema.createPostgresSecretStore(db, secretKey).put(
          {
            workspaceId: stage.workspaceId,
            owner: { kind: "slack_app", id: stage.slackAppId },
            purpose: "slack_bot_token",
          } as never,
          randomUUID() as never,
        );
        const answering = servicesOver(async () =>
          Response.json({ ok: true, members: [mover.slackUserId] }),
        );
        expect(
          await named(mover, one, homeWith("record", false, answering)),
        ).toEqual(shown);
      },
      60_000,
    );

    test("from a private channel, what it handed on asks as it does: of one who is in both channels", async () => {
      await setBinding("private_channel");
      const mover = await newcomer();
      const giver = await work(mover, "Moved, hands on");
      const asking = await work(mover, "Handed on by moved work", permission);
      await handedOn(asking.id);
      await client.exec("SET session_replication_role = replica");
      await client.query(
        "UPDATE sessions SET handed_from_session_id = $2 WHERE id = $1",
        [asking.id, giver.id],
      );
      await client.query(
        `INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
           receiver_agent_id, giver_session_id, giver_turn_sequence, send_key,
           asked_by_user_id, person_wrote_at, state, receiver_session_id,
           opened_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, 1, 'one', $5, now(),
           'working', $6, now())`,
        [
          stage.workspaceId,
          GIVER,
          stage.agentId,
          giver.id,
          mover.userId,
          asking.id,
        ],
      );
      await client.exec("SET session_replication_role = DEFAULT");
      // Over, so what it handed on alone names the code channel.
      const { channelId } = await moved(mover, giver, true);
      await client.exec("SET session_replication_role = replica");
      await client.query("UPDATE sessions SET status = 'idle' WHERE id = $1", [
        giver.id,
      ]);
      await client.exec("SET session_replication_role = DEFAULT");
      await present([mover]);
      expect(await named(mover, asking)).toEqual({ ...NOT_HERE, unread: true });
      await present([other], channelId);
      expect(await named(mover, asking)).toEqual(NOT_HERE);
      await present([mover], channelId);
      expect(await named(mover, asking)).toEqual(ASKS);
      expect(await named(other, asking)).toEqual(NOT_HERE);
    }, 60_000);

    test("is on no list once its conversation is hidden", async () => {
      await setBinding("public_channel");
      const mover = await newcomer();
      const doing = await work(mover, "Moved, then hidden");
      const asking = await work(mover, "Moved and asking, hidden", permission);
      for (const one of [doing, asking]) await moved(mover, one);
      expect(await named(mover, doing)).toEqual(HERE);
      expect(await named(mover, asking)).toEqual(ASKS);
      for (const { id } of [doing, asking]) {
        const done = await schema
          .createPostgresConversationHiding(db, "disabled")
          .hide({
            workspaceId: stage.workspaceId,
            userId: admin.userId,
            viewer: {
              userId: admin.userId,
              apiKeyId: null,
              keyAgentId: null,
              agentIds: [stage.agentId],
              privateChannels: [],
            } as never,
            principal: consoleOf(admin),
            receiptId: randomUUID(),
            reasonWritten: false,
            ref: { by: "id", id },
          });
        expect(done.outcome).toBe("hidden");
      }
      expect(await named(mover, doing)).toEqual(NOT_HERE);
      expect(await named(mover, asking)).toEqual(NOT_HERE);
    }, 60_000);
  });
});

test("a request asked in a DM is answered on its card only while its session is not shared", async () => {
  const DM = "D0PRESS";
  const shared = await work(me, "Shared from a DM", permission, DM);
  const kept = await work(me, "Kept in a DM", permission, DM);
  await db.insert(schema.sessionShares).values({
    sessionId: kept.id,
    ownerId: stage.workspaceId,
    workspaceId: stage.workspaceId,
    scope: "private",
  });
  const { waiting } = await workOf(me);
  const cardOf = ({ id }: typeof shared) =>
    waiting.find((row) => row.sessionId === id);
  expect(cardOf(shared)).toMatchObject({ onCard: false });
  expect(cardOf(kept)).toMatchObject({ onCard: true });
}, 30_000);

// Last: every test here is of this one agent.
test("nothing of a deleted agent's is on the tab, and its [Turn back on] turns nothing on for its maker or an owner", async () => {
  const on = await routine(me, "On at the deletion");
  const paused = await routine(me, "Paused at the deletion", "paused");
  const reminder = await lookBack(me, "Open at the deletion");
  expect(
    await schema.createPostgresAgentStore(db).archive({
      principal: consoleCallerOf(confirmed(admin), stage.workspaceId),
      workspaceId: stage.workspaceId as never,
      agentId: stage.agentId as never,
      deletedBy: admin.userId,
    }),
  ).toMatchObject({ outcome: "archived" });
  const home = homeWith("on");
  for (const person of [me, admin]) {
    expect((await workOf(person, home)).scheduled).toEqual([]);
    for (const id of [on, paused]) {
      expect(
        await home.move(confirmed(person), at(person), {
          act: "routine_resume",
          id,
        }),
      ).toBe("refused");
      expect(await stateOf("routines", id)).toBe("ended");
    }
    expect(
      await home.move(confirmed(person), at(person), {
        act: "follow_up_stop",
        id: reminder,
      }),
    ).toBe("refused");
  }
}, 30_000);
