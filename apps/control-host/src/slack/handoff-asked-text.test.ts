// What a person asked in a thread, kept with the work its agent hands to
// others for it: the queue, the tools, both passes and the delete mark are
// the real ones.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ConversationInputId, HandoffId } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
} from "@werft-ai/db/testing/follow-ups";
import { HANDOFF_AGENTS_TOOL, READ_HANDOFFS_TOOL } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { receiverSessionOf } from "../testing/handoffs.ts";
import {
  type ThreadHandoffs,
  threadHandoffs,
} from "../testing/thread-handoffs.ts";
import {
  MINUTE,
  REPLY,
  type WokenTurnWorld,
  wokenTurnWorld,
} from "../testing/woken-turns.ts";

const ASKED = "Put the numbers in the folder Pelican.";
const ASKED_BACK = "In which folder? Heron?";

let w: WokenTurnWorld;
let h: ThreadHandoffs;
let receiver: string;

beforeEach(async () => {
  w = await wokenTurnWorld(await migratedPGlite());
  h = await threadHandoffs(w);
  receiver = await h.receiver();
}, 60_000);
afterEach(() => w.client.close());

/**
 * The person calls the agent in a thread, answering what it asked them, and
 * its turn hands the work on. The handoff, the post that asked and its thread.
 */
async function handedOn() {
  const { topicId } = await w.newThread();
  const { turnId, ts } = await w.askedTurn(topicId);
  const text = `${ASKED}\n\n${ASKED_BACK}`;
  await w.client.query(
    `UPDATE conversation_turns
     SET slack_subject = slack_subject || jsonb_build_object('parts', $2::jsonb)
     WHERE id = $1`,
    [
      turnId,
      JSON.stringify({
        words: ASKED.length,
        posts: [{ at: ASKED.length + 2, end: text.length, own: true }],
      }),
    ],
  );
  const queued = await schema
    .createPostgresConversationTurnQueue(w.db, w.secretKey)
    .enqueue(
      {
        turn_id: turnId,
        scope: {
          workspace_id: w.world.workspaceId,
          agent_id: w.world.agentId,
          conversation_id: w.world.conversationId,
          topic_id: topicId,
        },
        model: "claude-haiku-4-5",
        provider: {
          kind: "anthropic",
          endpoint: "https://api.anthropic.com",
          auth: { kind: "egress_token", token: randomUUID() },
        },
        call: { max_tokens: 256 },
        input: { id: randomUUID(), text },
        fresh_input: { id: randomUUID(), text },
      },
      {
        inputId: randomUUID() as ConversationInputId,
        attempt: 1,
        priorityClass: "called",
        requester: { kind: "user", id: w.person.userId },
        takeBy: new Date(Date.now() + MINUTE),
      },
    );
  expect(queued).toBe("queued");
  // `within` gives the turn its permit, there until it is decided.
  await h.within(turnId, () =>
    w.runNext(REPLY, async (held) => {
      expect(await h.handOff(held, receiver)).toMatchObject({ isError: false });
    }),
  );
  await h.apiPass();
  const id = (await h.given()).at(-1)?.id;
  if (id === undefined) throw new Error("nothing was handed on");
  return { id, ts, topicId };
}

const askedTexts = async () =>
  (await h.given()).map(({ askedText }) => askedText);
const wordsOf = async (id: HandoffId) =>
  schema.personWordsIn(w.db, await receiverSessionOf(w.db, id));

test("the ask alone is kept with the work, and is the person's there", async () => {
  const { id } = await handedOn();
  expect(await askedTexts()).toEqual([ASKED]);
  expect(await wordsOf(id)).toEqual([ASKED]);
});

test("[보안] no one is shown it: neither agent, nor the console, nor a record", async () => {
  const { id, topicId } = await handedOn();
  const shown: unknown[] = [];
  const { turnId } = await w.askedTurn(topicId);
  await h.within(turnId, async (held) => {
    shown.push(await h.call(held, HANDOFF_AGENTS_TOOL));
    shown.push(await h.call(held, READ_HANDOFFS_TOOL));
    const read = await h.call(held, READ_HANDOFFS_TOOL, { handoff_id: id });
    expect(read.text).toContain("The third quarter");
    shown.push(read);
  });
  const sessionId = await receiverSessionOf(w.db, id);
  for (const table of [
    "turns",
    "sessions",
    "events",
    "queue_messages",
    "receipts",
    "handoff_messages",
    "slack_outbox",
  ]) {
    const { rows } = await w.client.query(`SELECT to_jsonb(r) FROM ${table} r`);
    shown.push(rows);
  }
  shown.push(
    await schema.createPostgresHandoffReader(w.db).ofSession(sessionId, {
      userId: w.person.userId,
      apiKeyId: null,
      agentIds: [],
    }),
    w.sink.records,
  );
  expect(JSON.stringify(shown)).toContain("Add up the third quarter's sales.");
  expect(JSON.stringify(shown)).not.toContain("Pelican");
});

test("work the turn woken by its answer hands on is for the first ask too", async () => {
  const { id } = await handedOn();
  await w.endings();
  await h.done(id, "It came to 412, in the folder Heron.");
  await h.apiPass();
  expect(await h.wakes()).toMatchObject({ queued: 1 });
  const another = await h.receiver();
  await w.runNext(REPLY, async (held) => {
    expect(await h.handOff(held, another)).toMatchObject({ isError: false });
  });
  await h.apiPass();
  expect(await askedTexts()).toEqual([ASKED, ASKED]);
  const second = (await h.given()).at(-1)?.id as HandoffId;
  expect(await wordsOf(second)).toEqual([ASKED]);
  expect(await wordsOf(id)).toEqual([ASKED]);
});

test("[보안] it goes with the post that asked", async () => {
  const { id, ts } = await handedOn();
  await schema
    .createPostgresSlackSourceMarkStore(w.db, "disabled")
    .markDeleted({
      workspaceId: w.world.workspaceId,
      teamId: FOLLOW_UP_TEAM,
      channelId: FOLLOW_UP_CHANNEL,
      ts,
      at: new Date(),
    });
  expect(await askedTexts()).toEqual([null]);
  expect(await wordsOf(id)).toEqual([]);
});
