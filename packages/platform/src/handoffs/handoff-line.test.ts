import { describe, expect, test } from "bun:test";
import {
  HANDOFF_END_REASON_VALUES,
  type HandoffId,
  type HandoffLineStanding,
  handoffLineTitle,
  USER_LOCALE_VALUES,
} from "@werft-ai/contracts";
import {
  type HandoffLineFacts,
  type HandoffLineWork,
  handoffFailure,
  handoffLineHead,
  handoffLineKept,
  handoffStanding,
} from "./handoff-line.ts";

const facts = (over: Partial<HandoffLineFacts>): HandoffLineFacts => ({
  state: "working",
  endReason: null,
  awaitsApproval: false,
  unconfirmed: false,
  questionOnItsWay: false,
  giverAtWork: false,
  neverTold: false,
  ...over,
});

describe("whom the work of a line waits for", () => {
  test.each<[string, Partial<HandoffLineFacts>, HandoffLineStanding]>([
    ["its session is not open yet", { state: "opening" }, "receiver"],
    ["it is at work", {}, "receiver"],
    [
      "it is at work and wants an approval",
      { awaitsApproval: true },
      "approval",
    ],
    [
      "its worker is silent, whatever it asked for",
      { unconfirmed: true, awaitsApproval: true },
      "unconfirmed",
    ],
    [
      "its question is on the way",
      { state: "asking", questionOnItsWay: true },
      "giver",
    ],
    [
      "a turn was told of its question",
      { state: "asking", giverAtWork: true },
      "giver",
    ],
    ["its question was left open", { state: "asking" }, "asker"],
    ["it is held for the one who asked", { state: "held" }, "asker"],
    ["it is done", { state: "ended", endReason: "done" }, "done"],
    ["it was declined", { state: "ended", endReason: "declined" }, "failed"],
    ["no budget", { state: "ended", endReason: "no_budget" }, "failed"],
    ["it was stopped", { state: "ended", endReason: "stopped" }, "stopped"],
    [
      "the one who handed it on was stopped",
      { state: "ended", endReason: "giver_stopped" },
      "stopped",
    ],
    [
      "its answer reached nobody",
      { state: "ended", endReason: "done", neverTold: true },
      "untold",
    ],
    [
      "that it was refused reached nobody",
      { state: "ended", endReason: "declined", neverTold: true },
      "stopped",
    ],
  ])("when %s", (_, over, standing) => {
    expect(handoffStanding(facts(over))).toBe(standing);
  });
});

const work = (
  receiverName: string,
  standing: HandoffLineStanding,
  messages = 1,
): HandoffLineWork => ({
  id: crypto.randomUUID() as HandoffId,
  receiverId: receiverName,
  receiverName,
  standing,
  readable: false,
  title: null,
  failure: null,
  sessionId: null,
  messages: Array.from({ length: messages }, () => ({
    kind: "request" as const,
    text: null,
  })),
});

describe("the line as it stays in Slack till its next edit", () => {
  test.each<[HandoffLineStanding, HandoffLineStanding]>([
    ["receiver", "handed"],
    ["approval", "approval"],
    ["giver", "asked"],
    ["asker", "asked"],
    ["unconfirmed", "unconfirmed"],
    ["done", "done"],
    ["failed", "failed"],
    ["stopped", "stopped"],
  ])("tells %s as %s", (standing, kept) => {
    const line = {
      giverName: "Planner",
      askerName: "Kim",
      works: [work("South", standing)],
    };
    expect(handoffLineKept(line)).toEqual({
      ...line,
      works: [{ ...line.works[0], standing: kept } as HandoffLineWork],
    });
  });

  test("names first the agents that asked, then those handed work", () => {
    expect(title(work("North", "handed"), work("South", "asked", 2))).toBe(
      "South asked a question about the work · 3 messages",
    );
    expect(title(work("North", "handed"), work("South", "done", 2))).toBe(
      "I handed work to North · 3 messages",
    );
  });
});

test("an end needs a reason where no result or refusal tells it", () => {
  expect(
    HANDOFF_END_REASON_VALUES.filter((one) => !handoffFailure(one)),
  ).toEqual(["done", "declined"]);
  expect(handoffFailure("not_answered")).toBe("not_answered");
  expect(handoffFailure(null)).toBeNull();
});

const title = (...works: HandoffLineWork[]) =>
  handoffLineTitle(
    "en",
    handoffLineHead({ giverName: "Planner", askerName: "Kim", works }),
  );

describe("the first words of a line", () => {
  test("name the agents still at work, and count every message", () => {
    expect(title(work("North", "done", 2), work("South", "receiver"))).toBe(
      "Waiting for South · 3 messages",
    );
    expect(title(work("North", "receiver"), work("South", "receiver"))).toBe(
      "Waiting for 2 agents · 2 messages",
    );
    expect(title(work("South", "receiver"), work("South", "receiver"))).toBe(
      "Waiting for South · 2 messages",
    );
  });

  test("say first what needs a person", () => {
    expect(title(work("North", "receiver"), work("South", "approval"))).toBe(
      "The work handed to South waits for a person · 2 messages",
    );
    expect(title(work("North", "receiver"), work("South", "asker"))).toBe(
      "Waiting for Kim · 2 messages",
    );
  });

  test("name the agent that handed it on while it has a question to answer", () => {
    expect(title(work("South", "giver", 2))).toBe(
      "Waiting for Planner · 2 messages",
    );
  });

  test.each<[HandoffLineStanding, HandoffLineStanding, string]>([
    ["done", "done", "2 agents finished the work"],
    ["failed", "done", "The work handed to 2 agents is over; 1 not done"],
    ["stopped", "done", "The work handed to 2 agents is over; 1 not done"],
    ["stopped", "failed", "2 agents couldn't do the work"],
  ])(
    "say once it is over how much was not done: %s and %s",
    (north, south, said) => {
      expect(title(work("North", north), work("South", south, 2))).toBe(
        `${said} · 3 messages`,
      );
    },
  );

  test("keep a name as it is, whatever it holds", () => {
    for (const locale of USER_LOCALE_VALUES) {
      const named = handoffLineTitle(
        locale,
        handoffLineHead({
          giverName: null,
          askerName: "{agents}",
          works: [work("{person}", "receiver")],
        }),
      );
      expect(named).toContain("{person}");
    }
  });
});
