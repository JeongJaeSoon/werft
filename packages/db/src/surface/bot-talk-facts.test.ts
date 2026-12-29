import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  BOT_TALK_TURNS_READ,
  BOT_TALK_WAIT_TOOLS,
  botTalkVerdict,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { createPostgresBotTalkFacts } from "./bot-talk-facts.ts";

const MINUTE = 60_000;

let client: PGlite;
let db: Database;
// Every time below is minutes from this one, as the rows are written.
let base: number;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  base = Date.now() - 120 * MINUTE;
});

afterEach(async () => {
  await client.close();
});

const at = (minutes: number) => new Date(base + minutes * MINUTE);

/** A session whose first turn, a person's, came at minute 0. */
async function session(): Promise<string> {
  const { sessionId } = await newPartitionedSession(db, "bot-talk");
  await db.execute(sql`
    UPDATE turns SET created_at = ${at(0)}, ended_at = ${at(0)},
      status = 'completed'
    WHERE session_id = ${sessionId}::uuid`);
  return sessionId;
}

type Said = {
  message?: string;
  reply?: string;
  tools?: { name: string; error?: boolean }[];
};

/** A turn a bot started, from minute `from` to `to`, and its events. */
async function botTurn(
  sessionId: string,
  sequence: number,
  [from, to]: [number, number | null],
  said: Said = {},
  requesterKind = "slack_bot",
) {
  const [row] = rowsOf<{ id: number }>(
    await db.execute(sql`
      INSERT INTO turns (session_id, sequence, message, status, created_at,
        ended_at, requester_kind)
      VALUES (${sessionId}::uuid, ${sequence},
        ${said.message ?? `thanks ${sequence}`},
        ${to === null ? "running" : "completed"}, ${at(from)},
        ${to === null ? null : at(to)}, ${requesterKind})
      RETURNING id`),
  );
  const event = (type: string, payload: unknown) =>
    db.execute(sql`
      INSERT INTO events (session_id, type, payload, turn_id)
      VALUES (${sessionId}::uuid, ${type}, ${JSON.stringify(payload)}::jsonb,
        ${row?.id})`);
  for (const [n, tool] of (said.tools ?? []).entries()) {
    const id = `call-${sequence}-${n}`;
    await event("tool_use", {
      type: "assistant",
      tool_call: { id, name: tool.name, input: { n } },
    });
    await event("tool_result", {
      tool_result: {
        tool_call_id: id,
        is_error: tool.error ?? false,
        text: "ok",
      },
    });
  }
  // A subagent's words are not the agent's reply.
  await event("assistant", {
    type: "assistant",
    text: "inside",
    parent_tool_use_id: "call-x",
  });
  if (said.reply !== undefined) {
    // As a long answer is stored: in two parts.
    await event("assistant", {
      type: "assistant",
      text: said.reply.slice(0, 3),
    });
    await event("assistant", {
      type: "assistant",
      text: said.reply.slice(3),
      continues: true,
    });
  }
}

/**
 * The session's open thread, and a post the inbox took in there at minute
 * `minute`, a person's or a bot's.
 */
async function thread(sessionId: string) {
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const appRow = randomUUID();
  const installationId = randomUUID();
  const appId = `A0${randomUUID().slice(0, 8)}`;
  // Only the rows read here; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  try {
    await db.execute(sql`
      INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
        client_id, redirect_url)
      VALUES (${appRow}::uuid, ${workspaceId}::uuid, 'agent', ${agentId}::uuid,
        'created', ${appId}, ${`${appId}.talk`},
        'https://example.invalid/slack/callback')`);
    await db.execute(sql`
      INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
      VALUES (${installationId}::uuid, ${workspaceId}::uuid, ${appId},
        'T0TALK')`);
    await db.execute(sql`
      INSERT INTO session_links (id, workspace_id, owner_id, session_id,
        installation_id, surface_binding_id, surface_ref, channel_id,
        thread_id, opened_by_ts, agent_id, release_id)
      VALUES (gen_random_uuid(), ${workspaceId}::uuid, ${workspaceId},
        ${sessionId}::uuid, ${installationId}::uuid, gen_random_uuid(),
        'C0TALK:800.000001', 'C0TALK', '800.000001', '800.000001',
        ${agentId}::uuid, 'rel-talk')`);
  } finally {
    await client.exec("SET session_replication_role = origin");
  }
  return async (minute: number, fromBot: boolean) => {
    await client.exec("SET session_replication_role = replica");
    try {
      await db.execute(sql`
        INSERT INTO slack_inbound_events (id, workspace_id, agent_id, team_id,
          slack_app_id, app_id, event_id, event_type, status, from_bot,
          conversation_key, received_at)
        VALUES (gen_random_uuid(), ${workspaceId}::uuid, ${agentId}::uuid,
          'T0TALK', ${appRow}::uuid, ${appId}, ${`Ev${randomUUID()}`},
          'message', 'processed', ${fromBot},
          ${`${appRow}:C0TALK:800.000001`}, ${at(minute)})`);
    } finally {
      await client.exec("SET session_replication_role = origin");
    }
  };
}

/** A person's answer to one of the session's questions, given at `minute`. */
async function answered(sessionId: string, minute: number) {
  // Only the row read here; its foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  try {
    await db.execute(sql`
      INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id,
        kind, payload, input_hash, expires_at, answer, answered_at)
      VALUES (${randomUUID()}, ${sessionId}::uuid,
        (SELECT min(id) FROM turns WHERE session_id = ${sessionId}::uuid),
        ${randomUUID()}, 'question', '{}'::jsonb, ${randomUUID()},
        ${at(minute + 600)}, '{}'::jsonb, ${at(minute)})`);
  } finally {
    await client.exec("SET session_replication_role = origin");
  }
}

const read = (sessionId: string) =>
  createPostgresBotTalkFacts(db).facts(
    sessionId,
    BOT_TALK_WAIT_TOOLS,
    BOT_TALK_TURNS_READ,
  );

describe("the bot talk a session holds", () => {
  test("the bot's turns since the person, oldest first: what the bot said, the agent's own words, each call with its result", async () => {
    const sessionId = await session();
    await botTurn(sessionId, 2, [1, 2], { reply: "you're welcome" });
    await botTurn(sessionId, 3, [3, 4], {
      reply: "ran it",
      tools: [{ name: "Bash", error: true }],
    });
    // Still running: not read.
    await botTurn(sessionId, 4, [5, null], { reply: "on it" });

    const facts = await read(sessionId);
    expect(facts.lastSequence).toBe(4);
    expect(facts.turns).toEqual([
      { sequence: 2, message: "thanks 2", reply: "you're welcome", tools: [] },
      {
        sequence: 3,
        message: "thanks 3",
        reply: "ran it",
        tools: [{ name: "Bash", input: { n: 0 }, isError: true, text: "ok" }],
      },
    ]);
    // Turn 3 worked, and none ended after it.
    expect(facts.talkSince).toBeNull();
  });

  test("the talk's clock starts at the first bot turn after the last that worked; a turn that only waited is no work", async () => {
    const sessionId = await session();
    await botTurn(sessionId, 2, [1, 2], { tools: [{ name: "Bash" }] });
    await botTurn(sessionId, 3, [3, 4], { reply: "hi" });
    await botTurn(sessionId, 4, [5, 6], {
      tools: [{ name: "mcp__github__get_ci_status" }],
    });
    const facts = await read(sessionId);
    expect(facts.talkSince?.toISOString()).toBe(at(4).toISOString());
    expect(facts.turns.map((turn) => turn.sequence)).toEqual([2, 3, 4]);
  });

  test("with only waits since the person, the clock starts at the first bot turn", async () => {
    const sessionId = await session();
    await botTurn(sessionId, 2, [1, 2], {
      tools: [{ name: "get_push_request" }],
    });
    await botTurn(sessionId, 3, [3, 4], {
      tools: [{ name: "mcp__github__attach_repository" }],
    });
    expect((await read(sessionId)).talkSince?.toISOString()).toBe(
      at(2).toISOString(),
    );
  });

  test("a person's post in the thread starts it over; a bot's post does not", async () => {
    const sessionId = await session();
    await botTurn(sessionId, 2, [1, 2], { reply: "hi" });
    await botTurn(sessionId, 3, [3, 4], { reply: "hi" });
    const post = await thread(sessionId);
    await post(10, true);
    let facts = await read(sessionId);
    expect(facts.turns.map((turn) => turn.sequence)).toEqual([2, 3]);
    expect(facts.talkSince?.toISOString()).toBe(at(2).toISOString());

    await post(5, false);
    await botTurn(sessionId, 4, [6, 7], { reply: "hi" });
    facts = await read(sessionId);
    expect(facts.turns.map((turn) => turn.sequence)).toEqual([4]);
    expect(facts.talkSince?.toISOString()).toBe(at(7).toISOString());
  });

  test("a turn no bot started, an answer and archived events each start it over", async () => {
    const sessionId = await session();
    await botTurn(sessionId, 2, [1, 2], { reply: "hi" });
    await botTurn(sessionId, 3, [3, 4], { reply: "hi" }, "user");
    await botTurn(sessionId, 4, [5, 6], { reply: "hi" });
    expect((await read(sessionId)).turns.map((t) => t.sequence)).toEqual([4]);

    await db.execute(sql`
      INSERT INTO session_event_archives (session_id, from_id, through_id,
        object_key, version_id, sha256, event_count, bytes, last_created_at,
        last_occurred_at)
      VALUES (${sessionId}::uuid, 1, 2, ${`session-archive/${sessionId}/1`},
        'v1', ${randomBytes(32).toString("hex")}, 2, 700, ${at(5)}, ${at(5)})`);
    await botTurn(sessionId, 5, [7, 8], { reply: "hi" });
    expect((await read(sessionId)).turns.map((t) => t.sequence)).toEqual([5]);

    await botTurn(sessionId, 6, [9, 10], { reply: "hi" });
    expect((await read(sessionId)).turns.map((t) => t.sequence)).toEqual([
      5, 6,
    ]);
    await answered(sessionId, 9);
    await botTurn(sessionId, 7, [11, 12], { reply: "hi" });
    expect((await read(sessionId)).turns.map((t) => t.sequence)).toEqual([7]);
  });

  test("a routine's run in the thread does not start it over, and is no turn of the talk: a person's turn after it does", async () => {
    const sessionId = await session();
    await botTurn(sessionId, 2, [1, 2], { reply: "hi" });
    await botTurn(sessionId, 3, [3, 4], { reply: "run" }, "routine");
    await botTurn(sessionId, 4, [5, 6], { reply: "hi" });
    expect((await read(sessionId)).turns.map((t) => t.sequence)).toEqual([
      2, 4,
    ]);

    await botTurn(sessionId, 5, [7, 8], { reply: "hi" }, "user");
    await botTurn(sessionId, 6, [9, 10], { reply: "hi" });
    expect((await read(sessionId)).turns.map((t) => t.sequence)).toEqual([6]);
  });

  test("a turn another agent started for a person does not start it over", async () => {
    const sessionId = await session();
    await botTurn(sessionId, 2, [1, 2], { reply: "hi" });
    await botTurn(sessionId, 3, [3, 4], { reply: "hi" }, "user");
    await db.execute(sql`
      UPDATE turns SET requester_auth = '{"via": [{"agent_id": "other"}]}'
      WHERE session_id = ${sessionId}::uuid AND sequence = 3`);
    await botTurn(sessionId, 4, [5, 6], { reply: "hi" });
    expect((await read(sessionId)).turns.map((t) => t.sequence)).toEqual([
      2, 4,
    ]);
  });

  test("a turn from before requesters were kept, which names none, counts as a person's", async () => {
    const sessionId = await session();
    await botTurn(sessionId, 2, [1, 2], { reply: "hi" });
    await botTurn(sessionId, 3, [3, 4], { reply: "hi" }, null as never);
    await botTurn(sessionId, 4, [5, 6], { reply: "hi" });
    expect((await read(sessionId)).turns.map((t) => t.sequence)).toEqual([4]);
  });

  test("only the last turns are read for their shapes", async () => {
    const sessionId = await session();
    const last = BOT_TALK_TURNS_READ + 3;
    for (let sequence = 2; sequence <= last; sequence += 1) {
      await botTurn(sessionId, sequence, [sequence, sequence], { reply: "hi" });
    }
    const facts = await read(sessionId);
    expect(facts.turns).toHaveLength(BOT_TALK_TURNS_READ);
    expect(facts.turns.at(-1)?.sequence).toBe(last);
    expect(facts.talkSince?.toISOString()).toBe(at(2).toISOString());
  });
});

describe("the verdict on what was read", () => {
  test("the same talk three times waits for a person; after the person's post it runs again", async () => {
    const sessionId = await session();
    const post = await thread(sessionId);
    // Minutes ago, so the talk's time is no part of it.
    const same = { message: "thanks <@U0AGENT>", reply: "you're welcome" };
    await botTurn(sessionId, 2, [115, 115], same);
    await botTurn(sessionId, 3, [116, 116], same);
    expect(botTalkVerdict(await read(sessionId))).toEqual({ outcome: "run" });
    await botTurn(sessionId, 4, [117, 117], same);
    expect(botTalkVerdict(await read(sessionId))).toEqual({
      outcome: "wait_for_person",
      reason: "same_shape",
    });

    await post(118, false);
    expect(botTalkVerdict(await read(sessionId))).toEqual({ outcome: "run" });
  });

  test("the same talk three times waits for a person; a person's answer to the session lets the bot go on", async () => {
    const sessionId = await session();
    const same = { message: "thanks <@U0AGENT>", reply: "you're welcome" };
    await botTurn(sessionId, 2, [115, 115], same);
    await botTurn(sessionId, 3, [116, 116], same);
    await botTurn(sessionId, 4, [117, 117], same);
    expect(botTalkVerdict(await read(sessionId))).toEqual({
      outcome: "wait_for_person",
      reason: "same_shape",
    });

    await answered(sessionId, 118);
    expect(botTalkVerdict(await read(sessionId))).toEqual({ outcome: "run" });
  });
});
