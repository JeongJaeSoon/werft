import { describe, expect, test } from "bun:test";
import {
  type HandoffId,
  type HandoffLineStanding,
  handoffLineTitle,
  USER_LOCALE_VALUES,
} from "@werft-ai/contracts";
import {
  type HandoffLineFacts,
  type HandoffLineWork,
  handoffLineHead,
  handoffStanding,
} from "./handoff-line.ts";

const facts = (over: Partial<HandoffLineFacts>): HandoffLineFacts => ({
  state: "working",
  endReason: null,
  awaitsApproval: false,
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
  receiverName,
  standing,
  readable: false,
  title: null,
  sessionId: null,
  messages: Array.from({ length: messages }, () => ({
    kind: "request" as const,
    text: null,
  })),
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
  });

  test("say first what needs a person", () => {
    expect(title(work("North", "receiver"), work("South", "approval"))).toBe(
      "Work handed to South waits for an approval · 2 messages",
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

  test("say what was done once it is over, and of those that did it alone", () => {
    expect(title(work("North", "failed"), work("South", "done", 2))).toBe(
      "South finished the work · 3 messages",
    );
    expect(title(work("North", "done"), work("South", "done"))).toBe(
      "2 agents finished the work · 2 messages",
    );
  });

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
