import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationTopicId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresMentionTurnRetries } from "../surface/mention-turn-retries.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { createPostgresMentionTurnStatuses } from "./mention-turn-statuses.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db);
}, 60_000);

afterAll(() => client.close());

const placeOf = async (topicId: string) =>
  (
    await client.query<{
      floor: boolean;
      slack_channel_id: string | null;
      slack_thread_ts: string | null;
    }>(
      `SELECT floor, slack_channel_id, slack_thread_ts
       FROM conversation_topics WHERE id = $1`,
      [topicId],
    )
  ).rows[0];

describe("a DM's own talk", () => {
  test("messages in no thread, from the web and from Slack, are one talk; one in a thread is not", async () => {
    const dm = await world.person();
    const first = await dm.writeOnWeb("hello");
    const second = await dm.writeOnWeb("and again");
    const slack = await dm.writeInSlack("from Slack");
    const threaded = await dm.writeInSlack("in a thread", slack.ts);

    expect(second.receipt.topicId).toBe(first.receipt.topicId);
    expect(slack.topicId).toBe(first.receipt.topicId);
    expect(threaded.topicId).not.toBe(slack.topicId);
    expect(await placeOf(slack.topicId)).toEqual({
      floor: true,
      slack_channel_id: dm.channelId,
      slack_thread_ts: null,
    });
  });

  test("two people's talks with one agent are apart", async () => {
    const [one, other] = [await world.person(), await world.person()];
    const mine = await one.writeOnWeb("mine");
    const theirs = await other.writeOnWeb("theirs");
    expect(theirs.receipt.topicId).not.toBe(mine.receipt.topicId);
    expect(
      await other.send("into another's talk", mine.receipt.topicId),
    ).toEqual({ outcome: "topic_not_found" });
  });

  test("a retry is answered with its receipt, the talk named or not; the same key in a thread is another message's", async () => {
    const dm = await world.person();
    const { topicId: thread } = await dm.writeInSlack(
      "a thread",
      world.nextTs(),
    );
    const key = crypto.randomUUID();
    const taken = await dm.send("once", null, key);
    if (taken.outcome !== "taken") throw new Error(taken.outcome);
    const again = { outcome: "replayed", receipt: taken.receipt };
    expect(await dm.send("once", null, key)).toEqual(again as never);
    expect(await dm.send("once", taken.receipt.topicId, key)).toEqual(
      again as never,
    );
    expect(await dm.send("once", thread, key)).toEqual({
      outcome: "topic_mismatch",
    });
  });

  test("each web message goes to the top of the DM, none waiting for the one before", async () => {
    const dm = await world.person();
    const known = await dm.writeInSlack("so the DM is known");
    const first = await dm.writeOnWeb("one");
    const second = await dm.writeOnWeb("two");
    const owed = (await world.outbox.unmirroredInputs(100)).filter((each) =>
      [first.receipt.inputId, second.receipt.inputId].includes(each.inputId),
    );
    expect(
      owed.map((each) =>
        each.place === "known" ? [each.channelId, each.threadTs] : each.place,
      ),
    ).toEqual([
      [dm.channelId, ""],
      [dm.channelId, ""],
    ]);
    await dm.mirrored(second.receipt.inputId);
    expect(await placeOf(known.topicId)).toMatchObject({
      floor: true,
      slack_thread_ts: null,
    });
  });

  test("an older image that puts the talk in its message's thread leaves it a talk in that DM", async () => {
    const dm = await world.person();
    const { receipt } = await dm.writeOnWeb("hello");
    await client.query(
      `UPDATE conversation_topics SET slack_team_id = $2,
         slack_channel_id = $3, slack_thread_ts = $4 WHERE id = $1`,
      [receipt.topicId, world.teamId, dm.channelId, world.nextTs()],
    );
    expect(await placeOf(receipt.topicId)).toEqual({
      floor: true,
      slack_channel_id: dm.channelId,
      slack_thread_ts: null,
    });
  });
});

describe("the answer to a message of the talk", () => {
  const answers = async (dm: Awaited<ReturnType<typeof world.person>>) =>
    (await dm.posted()).filter((row) => row.kind === "conversation_reply");

  test("to a Slack message stands in the DM itself, in no thread", async () => {
    const dm = await world.person();
    const { turnId } = await dm.writeInSlack("hi");
    await dm.decided(turnId, "Hello.");
    expect(await world.replies.post(turnId)).toBe("enqueued");
    expect(await answers(dm)).toMatchObject([
      { thread_ts: "", body: { text: "Hello.", in_talk: true } },
    ]);
  });

  test("to a web message waits for its question's own post, then stands under it", async () => {
    const dm = await world.person();
    await dm.writeInSlack("so the DM is known");
    const { receipt, turnId } = await dm.writeOnWeb("what is new?");
    await dm.decided(turnId, "Nothing.");
    expect(await world.replies.post(turnId)).toBe("mirror_pending");
    // A message after the question holds no answer to it back.
    await dm.writeOnWeb("never mind");
    await dm.mirrored(receipt.inputId);
    expect(await world.replies.post(turnId)).toBe("enqueued");
    expect(await answers(dm)).toMatchObject([
      { thread_ts: "", body: { text: "Nothing.", in_talk: true } },
    ]);
  });

  test("stays on the web when its question is not in Slack, though the DM is known", async () => {
    const dm = await world.person();
    await dm.writeInSlack("so the DM is known");
    const { receipt, turnId } = await dm.writeOnWeb("only here");
    await dm.decided(turnId, "Only here too.");
    await world.outbox.dropInputMirror(receipt.inputId);
    expect(await world.replies.post(turnId)).toBe("no_thread");
    expect(await answers(dm)).toEqual([]);
  });

  test("stands in the DM of an account linked after the talk began, once Slack has shown it there", async () => {
    const dm = await world.person({ linked: false });
    await dm.writeOnWeb("before the link");
    await client.query(
      "UPDATE conversation_topics SET created_at = now() - interval '1 day' WHERE conversation_id = $1",
      [dm.conversationId],
    );
    await dm.link();
    await dm.writeInSlack("and now from Slack");
    const { receipt, turnId } = await dm.writeOnWeb("and here");
    await dm.decided(turnId, "Here.");
    await dm.mirrored(receipt.inputId);
    expect(await world.replies.post(turnId)).toBe("enqueued");
    expect(await answers(dm)).toMatchObject([{ thread_ts: "" }]);
  });

  test("to a person with no Slack account is on the web alone", async () => {
    const dm = await world.person({ linked: false });
    const { receipt, turnId } = await dm.writeOnWeb("hello");
    await dm.decided(turnId, "Hello.");
    expect(receipt.slackMirror).toBe("not_target");
    expect(await world.replies.post(turnId)).toBe("no_thread");
  });

  test("a turn of the talk is due to be ended with no thread to set a status in, and its line stands in the DM", async () => {
    const dm = await world.person();
    const { turnId } = await dm.writeInSlack("hi");
    await dm.decided(turnId, null);
    const due = await createPostgresMentionTurnStatuses(db).due(
      100,
      60_000,
      new Date(),
    );
    expect(due.find((turn) => turn.turnId === turnId)).toMatchObject({
      thread: null,
    });
    const retries = createPostgresMentionTurnRetries(db, world.secretKey);
    expect(await retries.tell(turnId, "failed")).toBe("enqueued");
    expect(await dm.posted()).toMatchObject([
      { thread_ts: "", body: { in_talk: true } },
    ]);
  });
});

test("a thread of the DM is as it was: its answer goes into the thread", async () => {
  const dm = await world.person();
  const root = world.nextTs();
  const { turnId, topicId } = await dm.writeInSlack("in a thread", root);
  await dm.decided(turnId, "Here.");
  expect(await world.replies.post(turnId)).toBe("enqueued");
  expect(await dm.posted()).toMatchObject([
    { thread_ts: root, body: { text: "Here." } },
  ]);
  const web = await dm.writeOnWeb("and from the web", topicId);
  expect(web.receipt.topicId).toBe(topicId as ConversationTopicId);
  expect(await dm.mirrored(web.receipt.inputId)).toMatchObject({
    threadTs: root,
  });
});
