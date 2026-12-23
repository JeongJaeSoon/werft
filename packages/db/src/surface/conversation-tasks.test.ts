import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { conversationTurnIdSchema } from "@werft-ai/contracts";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  NOTICE_LOCALE_CASES,
  seedCardRelease,
  seedRequester,
} from "../testing/notice-locale-cases.ts";
import { createPostgresConversationTasks } from "./conversation-tasks.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows a pending task reads; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const WORKSPACE = "00000000-0000-4000-8000-0000000007a1";
const INSTALLATION = "00000000-0000-4000-8000-0000000007a2";
const AGENT = "00000000-0000-4000-8000-0000000007a3";
const TEAM = "T1";
const PERSON = "00000000-0000-4000-8000-0000000007a4";

// A person's mention that asked for a task, in a channel bound as `kind` or
// in the person's DM.
async function mentionTurn(
  place:
    | { dm: true; channelId: string }
    | {
        dm: false;
        channelId: string;
        kind: "public_channel" | "private_channel";
      },
) {
  const conversationId = randomUUID();
  await client.query(
    place.dm
      ? `INSERT INTO conversations (id, workspace_id, agent_id, kind, person_user_id)
         VALUES ($1, $2, $3, 'dm', $4)`
      : `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
         VALUES ($1, $2, $3, 'channel', $4, $5)`,
    place.dm
      ? [conversationId, WORKSPACE, AGENT, PERSON]
      : [conversationId, WORKSPACE, AGENT, TEAM, place.channelId],
  );
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id,
       external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, $5, $6, 'on', '{}', 'full', 'ready')`,
    [
      randomUUID(),
      WORKSPACE,
      AGENT,
      INSTALLATION,
      place.dm ? null : place.channelId,
      place.dm ? "dm" : place.kind,
    ],
  );
  const topicId = randomUUID();
  await client.query(
    `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id,
       conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts)
     VALUES ($1, $2, $3, $4, $5, $6, $7, '100.000001')`,
    [
      topicId,
      WORKSPACE,
      AGENT,
      conversationId,
      place.dm ? "dm" : "channel",
      TEAM,
      place.channelId,
    ],
  );
  const turnId = conversationTurnIdSchema.parse(randomUUID());
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
       topic_id, origin, state, requester_kind, requester_id, decision,
       task_draft, slack_installation_id, release_id, ended_at)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'decided', 'user', $7, 'spawn_task',
       '{"goal":"fix","doneWhen":"fixed","repository":null}'::jsonb, $6, 'rel-1', now())`,
    [turnId, WORKSPACE, AGENT, conversationId, topicId, INSTALLATION, PERSON],
  );
  await client.query(
    `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
       channel_id, ts, kind, conversation_turn_id)
     VALUES ($1, $2, $3, $4, '100.000001', 'mention', $5)`,
    [WORKSPACE, AGENT, TEAM, place.channelId, turnId],
  );
  return turnId;
}

test("a task's share scope is its DM's person's, a private channel's members', and none in a public channel", async () => {
  const tasks = createPostgresConversationTasks(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  const scopes = [];
  for (const turnId of [
    await mentionTurn({ dm: true, channelId: "D1" }),
    await mentionTurn({ dm: false, channelId: "G1", kind: "private_channel" }),
    await mentionTurn({ dm: false, channelId: "C1", kind: "public_channel" }),
  ]) {
    const task = await tasks.pending(turnId);
    scopes.push(task === null ? "no task" : task.shareScope);
  }
  expect(scopes).toEqual(["private", "private_channel", null]);
});

test("a mention's task opened in a thread withdraws the agent's open proposal there; one refused leaves it open", async () => {
  const tasks = createPostgresConversationTasks(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  const proposalIn = async (turnId: string) => {
    const id = randomUUID();
    await client.query(
      `INSERT INTO task_proposals (id, workspace_id, agent_id, conversation_id,
         topic_id, turn_id, source_ts, draft, state, expires_at)
       SELECT $1, workspace_id, agent_id, conversation_id, topic_id,
         gen_random_uuid(), '100.000002', '{}'::jsonb, 'open',
         now() + interval '1 day'
       FROM conversation_turns WHERE id = $2`,
      [id, turnId],
    );
    return id;
  };
  const stateOf = async (id: string) =>
    (
      await client.query(
        "SELECT state, withdrawn_reason FROM task_proposals WHERE id = $1",
        [id],
      )
    ).rows[0];
  const refusedTurn = await mentionTurn({
    dm: false,
    channelId: "C1",
    kind: "public_channel",
  });
  const kept = await proposalIn(refusedTurn);
  const refused = await tasks.pending(refusedTurn);
  if (refused === null) throw new Error("no task");
  await tasks.settle(refused, { effect: "refused" }, null);
  expect(await stateOf(kept)).toEqual({
    state: "open",
    withdrawn_reason: null,
  });

  const openedTurn = await mentionTurn({
    dm: false,
    channelId: "C2",
    kind: "public_channel",
  });
  const taken = await proposalIn(openedTurn);
  const task = await tasks.pending(openedTurn);
  if (task === null) throw new Error("no task");
  expect(
    await tasks.settle(
      task,
      { effect: "opened", sessionId: randomUUID() as never },
      null,
    ),
  ).toBe(true);
  expect(await stateOf(taken)).toEqual({
    state: "withdrawn",
    withdrawn_reason: "thread_work",
  });
  expect(await stateOf(kept)).toEqual({
    state: "open",
    withdrawn_reason: null,
  });
});

test("giving up counts failed opens from the first failure and stops once settled", async () => {
  const tasks = createPostgresConversationTasks(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  const turnId = await mentionTurn({ dm: true, channelId: "D1" });
  const task = await tasks.pending(turnId);
  if (task === null) throw new Error("no task");
  const limit = { tries: 2, afterMs: 60_000 };
  expect(await tasks.giveUp(task, { ...limit, afterMs: 0 })).toBe(false);
  expect(await tasks.giveUp(task, limit)).toBe(false);
  await client.query(
    "UPDATE conversation_turns SET task_failed_at = task_failed_at - interval '2 minutes' WHERE id = $1",
    [turnId],
  );
  expect(await tasks.giveUp(task, limit)).toBe(true);
  expect(await tasks.giveUp(task, limit)).toBe(false);
  const { rows } = await client.query(
    "SELECT task_failures, task_effect FROM conversation_turns WHERE id = $1",
    [turnId],
  );
  expect(rows).toEqual([{ task_failures: 3, task_effect: "failed" }]);
});

test("a task reads its mention turn's trace context; a turn written with none reads null", async () => {
  const tasks = createPostgresConversationTasks(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  const traced = await mentionTurn({
    dm: false,
    channelId: "C1",
    kind: "public_channel",
  });
  const traceparent = `00-${randomBytes(16).toString("hex")}-${randomBytes(8).toString("hex")}-01`;
  await client.query(
    "UPDATE conversation_turns SET trace_context = $1 WHERE id = $2",
    [traceparent, traced],
  );
  const untraced = await mentionTurn({
    dm: false,
    channelId: "C2",
    kind: "public_channel",
  });
  expect((await tasks.pending(traced))?.traceContext).toBe(traceparent);
  expect((await tasks.pending(untraced))?.traceContext).toBeNull();
});

test("a task's line is written in the thread's notice language: the card's, else the requester's, else English", async () => {
  const tasks = createPostgresConversationTasks(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  await client.query(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id, status)
     VALUES ($1, $2, 'A0TASKS', $3, 'pending')`,
    [INSTALLATION, WORKSPACE, TEAM],
  );
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, agent_id, app_id, client_id, kind,
       state, redirect_url)
     VALUES ($1, $2, $3, 'A0TASKS', '1.2', 'agent', 'created',
       'https://console.example/r')`,
    [randomUUID(), WORKSPACE, AGENT],
  );
  const said: string[] = [];
  for (const [at, one] of NOTICE_LOCALE_CASES.entries()) {
    await seedCardRelease(client, {
      releaseId: "rel-1",
      agentId: AGENT,
      card: one.card,
    });
    await seedRequester(client, { userId: PERSON, locale: one.requester });
    const turnId = await mentionTurn({
      dm: false,
      channelId: `C${at}`,
      kind: "public_channel",
    });
    const task = await tasks.pending(turnId);
    if (task === null) throw new Error("no task");
    await tasks.settle(task, { effect: "refused" }, { message: "taskNoRight" });
    const { rows } = await client.query<{ body: { locale: string } }>(
      "SELECT body FROM slack_outbox WHERE conversation_turn_id = $1",
      [turnId],
    );
    said.push(rows[0]?.body.locale ?? "no row");
  }
  expect(said).toEqual(NOTICE_LOCALE_CASES.map((one) => one.expected));
});

test("a task's line goes out as the agent's app on the turn's install", async () => {
  const tasks = createPostgresConversationTasks(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  const slackApp = "00000000-0000-4000-8000-0000000007a5";
  await client.query(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id, status)
     VALUES ($1, $2, 'A0TASKS', $3, 'pending')`,
    [INSTALLATION, WORKSPACE, TEAM],
  );
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, agent_id, app_id, client_id, kind,
       state, redirect_url)
     VALUES ($1, $2, $3, 'A0TASKS', '1.2', 'agent', 'created',
       'https://console.example/r')`,
    [slackApp, WORKSPACE, AGENT],
  );
  const turnId = await mentionTurn({
    dm: false,
    channelId: "C1",
    kind: "public_channel",
  });
  const task = await tasks.pending(turnId);
  if (task === null) throw new Error("no task");
  expect(
    await tasks.settle(task, { effect: "refused" }, { message: "taskNoRight" }),
  ).toBe(true);
  const { rows } = await client.query(
    "SELECT kind, slack_app_id, installation_id, channel_id FROM slack_outbox",
  );
  expect(rows).toEqual([
    {
      kind: "conversation_reply",
      slack_app_id: "00000000-0000-4000-8000-0000000007a5",
      installation_id: "00000000-0000-4000-8000-0000000007a2",
      channel_id: "C1",
    },
  ]);
});
