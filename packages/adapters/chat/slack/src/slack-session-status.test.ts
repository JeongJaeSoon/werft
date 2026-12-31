import { describe, expect, test } from "bun:test";
import { SESSION_STATE_VALUES, type SessionState } from "@werft-ai/contracts";
import {
  type SlackThreadStatus,
  slackSessionStatus,
} from "./slack-session-status.ts";

describe("slackSessionStatus", () => {
  // Beside each: what it shows while a decision comes before any answer.
  const SHOWN: Record<SessionState, [SlackThreadStatus, SlackThreadStatus]> = {
    ended: ["closed", "closed"],
    ending: ["closed", "closed"],
    stopping: ["processing", "active"],
    stopped: ["active", "active"],
    resuming: ["processing", "active"],
    needs_approval: ["suspended", "active"],
    needs_input: ["suspended", "active"],
    needs_look: ["active", "active"],
    cut_off: ["active", "active"],
    background: ["active", "active"],
    idle: ["active", "active"],
    queued: ["processing", "active"],
    running: ["processing", "active"],
  };

  test.each([...SESSION_STATE_VALUES])("%s", (state) => {
    expect([
      slackSessionStatus({ state, undecided: false }),
      slackSessionStatus({ state, undecided: true }),
    ]).toEqual(SHOWN[state]);
  });
});
