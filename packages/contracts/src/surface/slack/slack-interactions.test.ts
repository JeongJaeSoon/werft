import { describe, expect, test } from "bun:test";
import {
  slackBlockActionsPayloadSchema,
  slackEphemeralBlockActionsPayloadSchema,
  slackInteractionPayloadSchema,
  slackMcpAskValueSchema,
  slackViewSubmissionPayloadSchema,
} from "./slack-interactions.ts";

const base = {
  type: "block_actions",
  api_app_id: "A0APP",
  team: { id: "T0TEAM" },
  user: { id: "U0USER" },
  channel: { id: "C0ROOM" },
  trigger_id: "trigger-1",
  actions: [{ action_id: "mcp_ask.agent", value: "{}" }],
};
const posted = {
  ...base,
  message: { ts: "1700.0002", thread_ts: "1700.0001" },
  container: { type: "message", message_ts: "1700.0002", is_ephemeral: false },
};
const alone = {
  ...base,
  container: {
    type: "message",
    message_ts: "1700.0002",
    thread_ts: "1700.0001",
    is_ephemeral: true,
  },
  response_url: "https://hooks.slack.com/actions/T0TEAM/1/x",
};
const submitted = {
  type: "view_submission",
  api_app_id: "A0APP",
  team: { id: "T0TEAM" },
  user: { id: "U0USER" },
  view: {
    callback_id: "question.answer",
    private_metadata: "{}",
    state: { values: {} },
  },
};

describe("a press on a message one person alone sees", () => {
  test("is read from its container, with no message", () => {
    const parsed = slackEphemeralBlockActionsPayloadSchema.parse(alone);
    expect(parsed.container).toEqual({
      type: "message",
      message_ts: "1700.0002",
      thread_ts: "1700.0001",
      is_ephemeral: true,
    });
    expect(slackBlockActionsPayloadSchema.safeParse(alone).success).toBe(false);
  });

  test("takes no press on a posted message, a modal's submit, or a container that is not ephemeral", () => {
    for (const payload of [
      posted,
      { ...base, message: { ts: "1700.0002" } },
      submitted,
      { ...alone, container: { ...alone.container, is_ephemeral: false } },
      { ...alone, container: { type: "view", view_id: "V1" } },
      { ...alone, type: "view_submission" },
    ]) {
      expect(
        slackEphemeralBlockActionsPayloadSchema.safeParse(payload).success,
      ).toBe(false);
    }
  });

  test("leaves every other payload parsed as before", () => {
    expect(slackBlockActionsPayloadSchema.safeParse(posted).success).toBe(true);
    expect(slackViewSubmissionPayloadSchema.safeParse(submitted).success).toBe(
      true,
    );
    // The union every press is read with first still takes all four.
    for (const payload of [posted, submitted, alone, { type: "shortcut" }]) {
      expect(slackInteractionPayloadSchema.safeParse(payload).success).toBe(
        true,
      );
    }
  });
});

describe("the MCP account question's button value", () => {
  const a = crypto.randomUUID();

  test("names the question and one of its choices, and nothing more", () => {
    for (const c of [
      "agent",
      "personal",
      "allow",
      "review",
      "decline",
    ] as const) {
      expect(slackMcpAskValueSchema.parse({ a, c })).toEqual({ a, c });
    }
    for (const value of [
      { a, c: "workspace" },
      { a, c: "Allow" },
      { a, c: "agent", r: "1" },
      { a: "not-a-uuid", c: "agent" },
      { c: "agent" },
      { a },
    ]) {
      expect(slackMcpAskValueSchema.safeParse(value).success).toBe(false);
    }
  });
});
