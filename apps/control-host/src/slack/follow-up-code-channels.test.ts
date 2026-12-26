// A reminder of a thread whose work a person moved to a code channel: the work
// did not leave the thread, and what the agent finds is said where it was
// asked for.
import { afterEach, describe, expect, test } from "bun:test";
import type { SessionId } from "@werft-ai/contracts";
import {
  FOLLOW_UP_CHANNEL,
  followUpThread,
} from "@werft-ai/db/testing/follow-ups";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  type CodeChannelHandoffs,
  codeChannelHandoffs,
} from "../testing/code-channel-handoffs.ts";
import {
  followUpComesDue,
  followUpPass,
  followUpSet,
} from "../testing/follow-up-pass.ts";
import { REPLY, SPAWN } from "../testing/woken-turns.ts";

let c: CodeChannelHandoffs;
afterEach(() => c.close());

/** Work of a thread, a reminder set there before or after it was moved. */
async function movedWork(
  origin: "public_channel" | "private_channel",
  set: "before" | "after",
) {
  c = await codeChannelHandoffs(await migratedPGlite(), origin);
  const { w } = c;
  const { sessionId, threadTs } = await c.begun();
  await c.ends(sessionId, "I will look.");
  await c.pass();
  const thread = { topicId: await followUpThread(w.db, w.world, threadTs) };
  const early = set === "before" ? await followUpSet(w, thread) : null;
  // The move is after the hour-old set, as `followUpComesDue` dates it.
  await c.moved(sessionId);
  const { id } = early ?? (await followUpSet(w, thread));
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

  test("the work its turn finds goes on in the moved session, and no second task is opened", async () => {
    const { sessionId } = await movedWork("public_channel", "before");
    const before = await turnsOf(sessionId);
    await c.w.runNext(SPAWN);
    await c.w.endings();
    expect(await turnsOf(sessionId)).toBe(before + 1);
    expect(await c.sql("SELECT id FROM sessions")).toEqual([{ id: sessionId }]);
  });
});
