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
  status: "idle",
};

describe("slackSessionStatus", () => {
  const rows: [
    string,
    Partial<SlackSessionStatusMaterial>,
    SlackThreadStatus,
  ][] = [
    [
      "closed beats everything",
      { lifecycle: "closed", status: "needs_input" },
      "closed",
    ],
    [
      "recovery with only a pending request is active",
      { lifecycle: "recovery", status: "needs_input" },
      "active",
    ],
    [
      "a pending request waits on a person",
      { status: "needs_input" },
      "suspended",
    ],
    [
      "a request parked on a paused session waits on a person",
      { lifecycle: "paused", status: "needs_input" },
      "suspended",
    ],
    [
      "paused with a follow-up turn held is active",
      { lifecycle: "paused", status: "queued" },
      "active",
    ],
    ["a running turn is processing", { status: "running" }, "processing"],
    [
      "a queued continuation or follow-up turn is processing",
      { status: "queued" },
      "processing",
    ],
    ["a failed last turn is active", { status: "failed" }, "active"],
    ["nothing is active", {}, "active"],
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
    status: "idle",
    executionRevoked: false,
    unknownTurn: false,
  };

  test("reads where the session stands from its facts", () => {
    const rows: Array<[Partial<SurfaceThreadStatusFacts>, string]> = [
      [{}, "open"],
      [{ admissionState: "closed" }, "closed"],
      [{ admissionState: "paused" }, "paused"],
      [{ admissionState: "stopped" }, "paused"],
      [{ admissionState: "recovery_required" }, "recovery"],
      [{ unknownTurn: true }, "recovery"],
      [{ executionRevoked: true }, "recovery"],
    ];
    for (const [change, lifecycle] of rows) {
      expect(slackStatusMaterial({ ...facts, ...change })).toEqual({
        lifecycle,
        status: "idle",
      } as SlackSessionStatusMaterial);
    }
  });
});
