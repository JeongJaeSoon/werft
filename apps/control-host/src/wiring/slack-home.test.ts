import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { parseSessionId } from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import { settleSession } from "@werft-ai/db/testing/sessions";
import { sessionPinColumns } from "@werft-ai/db/testing/spec-pins";
import { StructuredLogger } from "@werft-ai/observability";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { slackSessionServices } from "../slack/session-services.ts";
import {
  type ProposalPressStage,
  proposalPressStage,
} from "../testing/proposal-press.ts";
import { slackHome } from "./slack-home.ts";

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

const homeWith = (followUps?: "record" | "on", github = false) => {
  const services = slackSessionServices({
    db,
    pool: { connect: () => Promise.reject(new Error("no pool")) },
    environment: {},
    logger,
    secretKey: SecretKey.fromHex(
      Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"),
      "TEST_KEY",
    ),
    fetch: Object.assign(
      () => Promise.reject(new Error("Slack is not asked")),
      { preconnect: () => {} },
    ),
    catalog: { repositories: {}, connections: {} } as never,
  });
  return slackHome({
    db,
    authorization: services.authorization,
    sessions: services.sessions,
    channelMembers: services.channelMembers,
    inbox: schema.createPostgresSlackInboundEventStore(db),
    githubOAuth: { client: async () => (github ? ({} as never) : null) },
    consoleOrigin: CONSOLE,
    logger,
    ...(followUps === undefined ? {} : { followUps }),
  });
};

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
  role: userId === admin.userId ? ("admin" as const) : ("member" as const),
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
    .where(eq(schema.surfaceBindings.agentId, stage.agentId));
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
    surfaceRef: `slack:T0PRESS:${CHANNEL}:${threadTs}`,
    channelId: CHANNEL,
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
        ${stage.installationId}::uuid, 'input_notice', ${CHANNEL}, ${threadTs},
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
  db = drizzle(client, { schema }) as unknown as Database;
  stage = await proposalPressStage(db);
  me = await stage.member();
  other = await stage.member();
  gone = await stage.member();
  admin = await stage.member();
  await client.query(
    "UPDATE memberships SET role = 'admin' WHERE user_id = $1",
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
    await lookBack(me, "Look at the release");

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
      ]),
    );
    expect(shown.scheduled).toHaveLength(2);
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
      shown.running.find(({ sessionId }) => sessionId === queued.id)?.since,
    ).toBeNull();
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
      "Theirs, calling an admin",
      question(`<@${admin.slackUserId}> may I?`),
    );
    const left = await work(gone, "Of one who left", permission);
    const theirs = await work(other, "Theirs alone", permission);
    const waiting = (await workOf(admin)).waiting.map((row) => row.sessionId);
    expect(waiting).toEqual([calledIn.id, left.id]);
    expect(waiting).not.toContain(theirs.id);
    // A member who may not answer them is not told of them.
    const mine = (await workOf(me)).waiting.map((row) => row.sessionId);
    expect(mine).not.toContain(calledIn.id);
    expect(mine).not.toContain(left.id);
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
