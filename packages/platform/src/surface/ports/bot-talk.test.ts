import { describe, expect, test } from "bun:test";
import {
  BOT_TALK_QUIET_MS,
  BOT_TALK_SAME_SHAPE_TIMES,
  type BotTalkFacts,
  type BotTalkToolUse,
  type BotTalkTurn,
  botTalkVerdict,
  sameShapeTimes,
} from "./bot-talk.ts";

const NOW = new Date("2026-12-12T10:00:00.000Z");

const talk = (message: string, reply: string): BotTalkTurn => ({
  sequence: 0,
  message,
  reply,
  tools: [],
});

const tool = (
  name: string,
  text: string,
  isError: boolean | null = false,
): BotTalkToolUse => ({ name, input: { test: "a.test.ts" }, isError, text });

const worked = (
  tools: BotTalkToolUse[],
  message = "build failed",
): BotTalkTurn => ({ sequence: 0, message, reply: "looking again", tools });

const facts = (
  turns: BotTalkTurn[],
  talkSince: Date | null = null,
): BotTalkFacts => ({ now: NOW, lastSequence: 9, talkSince, turns });

const times = (n: number, turn: BotTalkTurn) =>
  Array.from({ length: n }, () => turn);

const thanks = talk("thanks", "you're welcome");

describe("the bot talk's values", () => {
  test("the same shape three times in a row, or thirty minutes with no person and no progress", () => {
    expect(BOT_TALK_SAME_SHAPE_TIMES).toBe(3);
    expect(BOT_TALK_QUIET_MS).toBe(1_800_000);
  });
});

describe("the same shape over and over", () => {
  test("one short of the times runs; the times wait for a person", () => {
    const short = BOT_TALK_SAME_SHAPE_TIMES - 1;
    expect(botTalkVerdict(facts(times(short, thanks)))).toEqual({
      outcome: "run",
    });
    expect(
      botTalkVerdict(facts(times(BOT_TALK_SAME_SHAPE_TIMES, thanks))),
    ).toEqual({ outcome: "wait_for_person", reason: "same_shape" });
  });

  test("mentions, links and white space are no part of the talk; numbers are", () => {
    const said = [
      talk("<@U0AGENT> thanks", "you're welcome @review-bot"),
      talk("thanks  <https://ci.example/run/1|run>", "you're  welcome"),
      talk("thanks https://ci.example/run/2", "you're welcome <@U0BOT>"),
    ];
    expect(sameShapeTimes(said)).toBe(3);
    expect(
      sameShapeTimes([
        talk("3 tests failed", "fixing"),
        talk("2 tests failed", "fixing"),
        talk("1 tests failed", "fixing"),
      ]),
    ).toBe(1);
  });

  test("the bot's post or the agent's reply told apart is another shape", () => {
    expect(sameShapeTimes([thanks, thanks, talk("thanks", "any time")])).toBe(
      1,
    );
    expect(
      sameShapeTimes([thanks, thanks, talk("thank you", "you're welcome")]),
    ).toBe(1);
  });

  test("every other turn the same, A B A B A, waits; A B A B runs", () => {
    const ask = talk("check it", "check what?");
    const logs = talk("the logs", "check what?");
    expect(sameShapeTimes([ask, logs, ask, logs])).toBe(2);
    expect(botTalkVerdict(facts([ask, logs, ask, logs]))).toEqual({
      outcome: "run",
    });
    expect(botTalkVerdict(facts([ask, logs, ask, logs, ask]))).toEqual({
      outcome: "wait_for_person",
      reason: "same_shape",
    });
  });

  test("another shape between starts the run over", () => {
    const other = talk("deploy?", "not yet");
    expect(sameShapeTimes([thanks, thanks, other, thanks])).toBe(2);
    expect(
      botTalkVerdict(facts([thanks, other, other, thanks, thanks])),
    ).toEqual({ outcome: "run" });
    expect(sameShapeTimes([other, other, other, thanks, thanks])).toBe(2);
  });

  test("the same calls with the same results three times wait, whatever the agent says", () => {
    const failing = [tool("Bash", "1 failed", true)];
    const turns = [
      { ...worked(failing), reply: "looking again" },
      { ...worked(failing), reply: "one more look" },
      { ...worked(failing), reply: "trying again" },
    ];
    expect(botTalkVerdict(facts(turns))).toEqual({
      outcome: "wait_for_person",
      reason: "same_shape",
    });
  });

  test("the same calls with another result are progress, not a repeat", () => {
    const turns = [
      worked([tool("Bash", "1 failed", true)]),
      worked([tool("Bash", "1 failed", true)]),
      worked([tool("Bash", "passed", false)]),
    ];
    expect(sameShapeTimes(turns)).toBe(1);
    expect(botTalkVerdict(facts(turns))).toEqual({ outcome: "run" });
  });
});

describe("the wait tools", () => {
  test("turns that only waited are no repeat: three alike run", () => {
    const polled = worked(
      [tool("mcp__github__get_ci_status", '{"final":false}')],
      "deploy done?",
    );
    expect(sameShapeTimes(times(3, polled))).toBe(0);
    expect(botTalkVerdict(facts(times(3, polled)))).toEqual({
      outcome: "run",
    });
  });

  test("a turn that only waited is passed over between the same talk", () => {
    const polled = worked([tool("get_workflow_run", "in_progress")]);
    expect(
      botTalkVerdict(facts([thanks, polled, thanks, polled, thanks])),
    ).toEqual({ outcome: "wait_for_person", reason: "same_shape" });
  });

  test("a wait beside other calls leaves only the other calls compared", () => {
    const turns = [
      worked([tool("get_push_request", "pushing"), tool("Bash", "1 failed")]),
      worked([tool("get_push_request", "pushed"), tool("Bash", "1 failed")]),
      worked([tool("Bash", "1 failed"), tool("attach_repository", "pending")]),
    ];
    expect(sameShapeTimes(turns)).toBe(3);
  });
});

describe("no person and no progress for a while", () => {
  test("a second short of the time runs; the time waits for a person", () => {
    const since = (ms: number) => new Date(NOW.getTime() - ms);
    expect(
      botTalkVerdict(facts([thanks], since(BOT_TALK_QUIET_MS - 1_000))),
    ).toEqual({ outcome: "run" });
    expect(botTalkVerdict(facts([thanks], since(BOT_TALK_QUIET_MS)))).toEqual({
      outcome: "wait_for_person",
      reason: "no_progress",
    });
  });

  test("with no talk since the person or the last progress it runs, however long ago", () => {
    expect(botTalkVerdict(facts([], null))).toEqual({ outcome: "run" });
  });
});
