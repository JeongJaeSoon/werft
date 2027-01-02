// What a person asked in a thread, kept with the work its agent hands to
// others for it: the queue, the tools, both passes and the delete mark are
// the real ones.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ConversationInputId, HandoffId } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
} from "@werft-ai/db/testing/follow-ups";
import {
  type ConversationTurnSurfaceSubject,
  HANDOFF_AGENTS_TOOL,
  READ_HANDOFFS_TOOL,
} from "@werft-ai/platform";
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

/** An answer to what the agent asked back, which quotes that. */
const ANSWER = {
  text: `${ASKED}\n\n${ASKED_BACK}`,
  kept: {
    parts: {
      words: ASKED.length,
      posts: [
        {
          at: ASKED.length + 2,
          end: ASKED.length + 2 + ASKED_BACK.length,
          own: true,
        },
      ],
    },
  },
};

/**
 * The person calls the agent in a thread, and its turn hands the work on. The
 * handoff, the post that called and its thread.
 */
async function handedOn({
  text,
  kept,
}: {
  text: string;
  kept: Pick<ConversationTurnSurfaceSubject, "parts" | "asks">;
} = ANSWER) {
  const { topicId } = await w.newThread();
  const { turnId, ts } = await w.askedTurn(topicId);
  await w.client.query(
    `UPDATE conversation_turns SET slack_subject = slack_subject || $2::jsonb
     WHERE id = $1`,
    [turnId, JSON.stringify(kept)],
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

/** What each work has kept of its ask, a post each; null once emptied. */
const askedTexts = async () =>
  (await h.given()).map(
    ({ askedPosts }) => askedPosts?.map(({ text }) => text ?? null) ?? null,
  );
const deleted = (ts: string, channelId = FOLLOW_UP_CHANNEL) =>
  schema.createPostgresSlackSourceMarkStore(w.db, "disabled").markDeleted({
    workspaceId: w.world.workspaceId,
    teamId: FOLLOW_UP_TEAM,
    channelId,
    ts,
    at: new Date(),
  });
/** What an older release left behind is looked for every minute. */
const cleanUp = () =>
  schema.finishEarlierRecordDeletes(w.db, {
    budgetMs: 1_000,
    onFailure: (_id, error) => {
      throw error;
    },
  });
/** The work's answer wakes the agent, whose turn hands more of it on. */
async function handedOnAgain(id: HandoffId) {
  await w.endings();
  await h.done(id, "It came to 412, in the folder Heron.");
  await h.apiPass();
  expect(await h.wakes()).toMatchObject({ queued: 1 });
  const another = await h.receiver();
  await w.runNext(REPLY, async (held) => {
    expect(await h.handOff(held, another)).toMatchObject({ isError: false });
  });
  await h.apiPass();
}
const wordsOf = async (id: HandoffId) =>
  schema.personWordsIn(w.db, await receiverSessionOf(w.db, id));

test("the ask alone is kept with the work, and is the person's there", async () => {
  const { id } = await handedOn();
  expect(await askedTexts()).toEqual([[ASKED]]);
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
  await handedOnAgain(id);
  expect(await askedTexts()).toEqual([[ASKED], [ASKED]]);
  const second = (await h.given()).at(-1)?.id as HandoffId;
  expect(await wordsOf(second)).toEqual([ASKED]);
  expect(await wordsOf(id)).toEqual([ASKED]);
});

test("[보안] it goes with the post that asked", async () => {
  const { id, ts } = await handedOn();
  await deleted(ts);
  expect(await askedTexts()).toEqual([null]);
  expect(await wordsOf(id)).toEqual([]);
});

test("[보안] of an emoji, the one message it is on is kept, and goes with it", async () => {
  const said = "The sales go in the folder Pelican.";
  const head = "Please take this on.\n\nAn emoji, on this:\n\n";
  const { id } = await handedOn({
    text: `${head}> ${said}\n\nThe thread has an answer.`,
    kept: {
      asks: [
        {
          ts: "1793000000.000001",
          at: head.length,
          end: head.length + 2 + said.length,
          quoted: true,
        },
      ],
    },
  });
  expect(await askedTexts()).toEqual([[said]]);
  expect(await wordsOf(id)).toEqual([said]);
  await deleted("1793000000.000001");
  expect(await askedTexts()).toEqual([null]);
});

describe("[보안] of mentions taken together", () => {
  const SECOND = "And a chart in the folder Stork.";
  const SEPARATE = "\n\nContext from <@U2>:\nIs it Friday?\n\n";
  const together = {
    text: `${ASKED}${SEPARATE}${SECOND}`,
    kept: {
      asks: [
        { ts: "1793000000.000001", at: 0, end: ASKED.length },
        {
          ts: "1793000000.000002",
          at: ASKED.length + SEPARATE.length,
          end: ASKED.length + SEPARATE.length + SECOND.length,
        },
      ],
    },
  };

  test("each is kept, and nothing else of the thread", async () => {
    const { id } = await handedOn(together);
    expect(await askedTexts()).toEqual([[ASKED, SECOND]]);
    expect(await wordsOf(id)).toEqual([ASKED, SECOND]);
  });

  test.each([
    ["the first", "1793000000.000001", [null, SECOND]],
    ["another", "1793000000.000002", [ASKED, null]],
  ])(
    "with %s deleted, that one is emptied alone, in every copy",
    async (_which, ts, left) => {
      const { id } = await handedOn(together);
      await handedOnAgain(id);
      await deleted(ts);
      expect(await askedTexts()).toEqual([left, left]);
      await cleanUp();
      expect(await askedTexts()).toEqual([left, left]);
    },
  );

  test.each([
    [
      "conversation",
      (_id: HandoffId) =>
        w.client.query("DELETE FROM conversation_turns RETURNING id"),
    ],
    [
      "session it was handed to",
      (id: HandoffId) =>
        w.client.query(
          `INSERT INTO session_cleanups (session_id, workspace_id, state, cause, notice_id, period_days, last_used_at, notified_at, slack_notice, deleted_at, purge_after, purged_at)
           SELECT s.id, s.workspace_id, 'purged', 'person_deleted', gen_random_uuid(), 30, now(), now(), 'no_thread', now(), now(), now()
           FROM agent_handoffs h JOIN sessions s ON s.id = h.receiver_session_id
           WHERE h.id = $1 RETURNING session_id`,
          [id],
        ),
    ],
  ])(
    "with one deleted and then the %s, by a release that left the other, none is left",
    async (_which, gone) => {
      const { id } = await handedOn(together);
      await deleted("1793000000.000001");
      await cleanUp();
      expect(await askedTexts()).toEqual([[null, SECOND]]);
      await w.client.exec("SET session_replication_role = replica");
      expect((await gone(id)).rows).not.toHaveLength(0);
      // A session still to be purged can be restored, with what it has.
      const waiting = await w.client.query(
        "UPDATE session_cleanups SET state = 'deleted', purged_at = NULL RETURNING session_id",
      );
      if (waiting.rows.length > 0) {
        await cleanUp();
        expect(await askedTexts()).toEqual([[null, SECOND]]);
        await w.client.exec(
          "UPDATE session_cleanups SET state = 'purged', purged_at = now()",
        );
      }
      await w.client.exec("SET session_replication_role = origin");
      await cleanUp();
      expect(await askedTexts()).toEqual([null]);
    },
  );

  test("one stays when what was deleted is another channel's post of the same time", async () => {
    await handedOn(together);
    await deleted("1793000000.000001", "C0ELSEWHERE");
    await deleted("1793000000.000002");
    expect(await askedTexts()).toEqual([[ASKED, null]]);
  });

  test("with each deleted in turn, none is left", async () => {
    await handedOn(together);
    await deleted("1793000000.000002");
    await deleted("1793000000.000001");
    expect(await askedTexts()).toEqual([null]);
  });
});
