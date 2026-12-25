import { describe, expect, test } from "bun:test";
import type { SurfaceThreadStatusFacts } from "@werft-ai/platform";
import {
  type SlackSessionStatusMaterial,
  type SlackThreadStatus,
  slackSessionStatus,
  slackStatusMaterial,
} from "./slack-session-status.ts";

const idle: SlackSessionStatusMaterial = {
  lifecycle: "open",
  answerableRequest: false,
  runningTurn: false,
  queuedTurn: false,
  actionStages: [],
};

describe("slackSessionStatus", () => {
  const rows: [
    string,
    Partial<SlackSessionStatusMaterial>,
    SlackThreadStatus,
  ][] = [
    [
      "closed beats everything",
      {
        lifecycle: "closed",
        answerableRequest: true,
        runningTurn: true,
      },
      "closed",
    ],
    [
      "recovery with only a pending request is active",
      { lifecycle: "recovery", answerableRequest: true, runningTurn: true },
      "active",
    ],
    [
      "a pending request on a running turn waits on a person",
      { answerableRequest: true, runningTurn: true },
      "suspended",
    ],
    [
      "a request parked on a paused session waits on a person",
      { lifecycle: "paused", answerableRequest: true },
      "suspended",
    ],
    [
      "paused with a follow-up turn held is active",
      { lifecycle: "paused", queuedTurn: true },
      "active",
    ],
    ["a running turn is processing", { runningTurn: true }, "processing"],
    [
      "a queued continuation or follow-up turn is processing",
      { queuedTurn: true },
      "processing",
    ],
    ["nothing is active", {}, "active"],
    [
      "action stages alone do not change the status",
      { actionStages: [{ kind: "push_intent", id: "i", state: "pinned" }] },
      "active",
    ],
  ];
  for (const [name, change, expected] of rows) {
    test(name, () => {
      expect(slackSessionStatus({ ...idle, ...change })).toBe(expected);
    });
  }
});

describe("slackStatusMaterial", () => {
  const facts: SurfaceThreadStatusFacts = {
    admissionState: "active",
    executionRevoked: false,
    unknownTurn: false,
    answerableRequest: false,
    runningTurn: false,
    queuedTurn: false,
    actionStages: [
      { kind: "push_intent", id: "i", state: "pinned" },
      { kind: "pull_request", id: "p", state: "opening" },
    ],
  };

  test("carries the open intents and pull request stages, and they leave the thread active", () => {
    const material = slackStatusMaterial(facts);
    expect(material.actionStages).toEqual(facts.actionStages);
    expect(slackSessionStatus(material)).toBe("active");
  });
});
