// A reminder or a wait of a thread whose work a person moved to a code channel:
// the work did not leave the thread, what the agent finds is said where it was
// asked for, and what is left to do goes to the moved work while only people of
// the thread's channel are there.
import { afterEach, describe, expect, test } from "bun:test";
import { type SessionId, SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import {
  FOLLOW_UP_CHANNEL,
  followUpThread,
} from "@werft-ai/db/testing/follow-ups";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  CODE,
  type CodeChannelHandoffs,
  codeChannelHandoffs,
} from "../testing/code-channel-handoffs.ts";
import {
  followUpComesDue,
  followUpPass,
  followUpSet,
} from "../testing/follow-up-pass.ts";
import {
  threadWaitArmed,
  threadWaitChecksFinish,
} from "../testing/thread-wait-pass.ts";
import { REPLY, SPAWN } from "../testing/woken-turns.ts";

let c: CodeChannelHandoffs;
afterEach(() => c.close());

/** Work of a thread, moved to a code channel once `before` it is done. */
async function beginsAndMoves(
  origin: "public_channel" | "private_channel",
  before: (threadTs: string) => Promise<unknown> = async () => undefined,
) {
  c = await codeChannelHandoffs(await migratedPGlite(), origin);
  const { sessionId, threadTs } = await c.begun();
  await c.ends(sessionId, "I will look.");
  await c.pass();
  await before(threadTs);
  await c.moved(sessionId);
  return { sessionId, threadTs };
}

/** Work of a thread, a reminder set there before or after it was moved. */
async function movedWork(
  origin: "public_channel" | "private_channel",
  set: "before" | "after",
) {
  const reminder = async (threadTs: string) =>
    followUpSet(c.w, {
      topicId: await followUpThread(c.w.db, c.w.world, threadTs),
    });
  let early: Awaited<ReturnType<typeof reminder>> | null = null;
  // The move is after the hour-old set, as `followUpComesDue` dates it.
  const { sessionId, threadTs } = await beginsAndMoves(origin, async (at) => {
    if (set === "before") early = await reminder(at);
  });
  const { w } = c;
  const { id } = early ?? (await reminder(threadTs));
  await followUpComesDue(w, id);
  await followUpPass(w);
  return { sessionId, threadTs, id };
}

const endOf = async (id: string) =>
  (
    await c.sql(
      "SELECT state, end_reason FROM conversation_follow_ups WHERE id = $1",
      id,
    )
  )[0];

const turnsOf = async (sessionId: SessionId) =>
  (await c.sql("SELECT 1 FROM turns WHERE session_id = $1", sessionId)).length;

describe("a reminder of a thread whose work went to a code channel", () => {
  test.each([
    ["public_channel", "before"],
    ["public_channel", "after"],
    ["private_channel", "before"],
    ["private_channel", "after"],
  ] as const)(
    "of a %s, set %s the move, wakes and is answered in the thread it was asked in",
    async (origin, set) => {
      const { threadTs, id } = await movedWork(origin, set);
      await c.w.runNext(REPLY);
      await c.w.endings();
      await followUpPass(c.w);
      expect(await endOf(id)).toEqual({ state: "woken", end_reason: null });
      const said = (await c.pass()).filter(
        ({ text }) => text === "The checks passed.",
      );
      expect(said).toMatchObject([
        { channel: FOLLOW_UP_CHANNEL, thread: threadTs },
      ]);
    },
  );
});

const WORDS = SLACK_NOTICE_MESSAGES.en;
const IN_CODE = ["U0ASKER", "U0BOT"];

/** Work in a code channel, whose thread a reminder or a wait set there wakes. */
async function wokenThere(
  origin: "public_channel" | "private_channel",
  by: "reminder" | "wait",
) {
  if (by === "reminder") return movedWork(origin, "after");
  const { sessionId, threadTs } = await beginsAndMoves(origin);
  const { w } = c;
  await threadWaitArmed(w, {
    topicId: await followUpThread(w.db, w.world, threadTs),
  });
  expect(await threadWaitChecksFinish(w)).toMatchObject({ queued: 1 });
  return { sessionId, threadTs };
}

/** The woken turn finds work: what the moved session and the thread got. */
async function findsWork(sessionId: SessionId, threadTs: string) {
  const before = await turnsOf(sessionId);
  const { turnId } = await c.w.runNext(SPAWN);
  await c.w.endings();
  const [turn] = await c.sql<{ task_effect: string }>(
    "SELECT task_effect FROM conversation_turns WHERE id = $1",
    turnId,
  );
  c.slack.up = true;
  const posts = await c.pass();
  return {
    effect: turn?.task_effect,
    taken: (await turnsOf(sessionId)) - before,
    sessions: await c.sql("SELECT id FROM sessions"),
    said: posts
      .filter(({ kind }) => kind === "conversation_reply")
      .map(({ channel, thread, text, link }) => ({
        here: channel === FOLLOW_UP_CHANNEL && thread === threadTs,
        text,
        link,
      })),
  };
}

describe.each([
  ["public_channel", "reminder"],
  ["public_channel", "wait"],
  ["private_channel", "reminder"],
  ["private_channel", "wait"],
] as const)(
  "work of a %s in a code channel, found by a turn a %s woke",
  (origin, by) => {
    test("goes on in the moved session, and the thread is told where", async () => {
      const { sessionId, threadTs } = await wokenThere(origin, by);
      expect(await findsWork(sessionId, threadTs)).toEqual({
        effect: "routed",
        taken: 1,
        sessions: [{ id: sessionId }],
        said: [
          {
            here: true,
            text: WORDS.codeChannelRouted,
            link: `https://slack.com/archives/${CODE}`,
          },
        ],
      });
    });

    test.each([
      () => c.membersNow(CODE, [...IN_CODE, "U0GUEST"]),
      () => c.membersNow(CODE, [...IN_CODE, "U0PARTNER"]),
      async () => {
        await c.membersNow(CODE, IN_CODE);
        c.slack.up = false;
      },
    ])(
      "with someone from outside there it is not handed on (%#)",
      async (stands) => {
        const { sessionId, threadTs } = await wokenThere(origin, by);
        await stands();
        expect(await findsWork(sessionId, threadTs)).toEqual({
          effect: "refused",
          taken: 0,
          sessions: [{ id: sessionId }],
          said: [
            { here: true, text: WORDS.codeChannelInputHeld, link: undefined },
          ],
        });
      },
    );
  },
);
