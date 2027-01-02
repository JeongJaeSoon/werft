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
  pieceStanding,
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
      "Work handed to North · 3 messages",
    );
  });
});

describe("the first words of a line of pieces", () => {
  const piece = (standing: HandoffLineStanding, queued = false) => ({
    ...work("Planner", standing),
    piece: { queued },
  });
  const inEach = (...works: HandoffLineWork[]) =>
    (["ko", "en", "ja"] as const).map((locale) =>
      handoffLineTitle(
        locale,
        handoffLineHead({ giverName: "Planner", askerName: "Kim", works }),
      ),
    );

  test.each<[string, HandoffLineWork[], string[]]>([
    [
      "none has started",
      [piece("handed", true), piece("handed", true)],
      [
        "둘로 나눠서 하는 중 · 2개 차례를 기다림",
        "Doing the work in two pieces · 2 waiting in line",
        "2つに分けて進めています · 2件は順番待ち",
      ],
    ],
    [
      "all are at work, one waiting for a person",
      [piece("handed"), piece("approval"), piece("asked")],
      [
        "셋으로 나눠서 하는 중 · 3개 진행 중",
        "Doing the work in three pieces · 3 in progress",
        "3つに分けて進めています · 3件進行中",
      ],
    ],
    [
      "one is done and one waits for its turn",
      [
        piece("done"),
        piece("handed"),
        piece("handed"),
        piece("handed"),
        piece("handed", true),
      ],
      [
        "다섯으로 나눠서 하는 중 · 1개 마침, 3개 진행 중, 1개 차례를 기다림",
        "Doing the work in five pieces · 1 done, 3 in progress, 1 waiting in line",
        "5つに分けて進めています · 1件完了、3件進行中、1件は順番待ち",
      ],
    ],
    [
      "all are over, one of them failed before its turn came",
      [piece("done"), piece("done"), piece("failed", true)],
      [
        "셋으로 나눈 일 · 2개 마침, 1개 실패",
        "Work split into three pieces · 2 done, 1 failed",
        "3つに分けた作業 · 2件完了、1件失敗",
      ],
    ],
    [
      "one was stopped and another failed",
      [piece("failed"), piece("stopped"), piece("handed")],
      [
        "셋으로 나눠서 하는 중 · 1개 실패, 1개 멈춤, 1개 진행 중",
        "Doing the work in three pieces · 1 failed, 1 stopped, 1 in progress",
        "3つに分けて進めています · 1件失敗、1件停止、1件進行中",
      ],
    ],
    [
      "there are more than five",
      Array.from({ length: 6 }, () => piece("done")),
      [
        "6개로 나눈 일 · 6개 마침",
        "Work split into 6 pieces · 6 done",
        "6個に分けた作業 · 6件完了",
      ],
    ],
  ])("when %s", (_, works, titles) => {
    expect(inEach(...works)).toEqual(titles);
  });

  test("name the agent where the turn handed another one work too", () => {
    expect(title(piece("handed"), work("North", "handed"))).toBe(
      "Work handed to 2 agents · 2 messages",
    );
  });

  test("say of a piece in the line that it waits, and of one over that it is", () => {
    expect(pieceStanding(piece("handed", true))).toBe("queued");
    expect(pieceStanding(piece("stopped", true))).toBe("stopped");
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
      "Work handed to South waits for a person · 2 messages",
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
    ["failed", "done", "Work handed to 2 agents is over · 1 not done"],
    ["stopped", "done", "Work handed to 2 agents is over · 1 not done"],
    ["stopped", "failed", "2 agents could not do the work"],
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
