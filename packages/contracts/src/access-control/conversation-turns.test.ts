import { describe, expect, test } from "bun:test";
import {
  conversationTurnRequesterSchema,
  listConversationTurnsResponseSchema,
} from "./conversation-turns.ts";

const USER = "019a0000-0000-7000-8000-0000000000a1";

const item = (requester: unknown) => ({
  id: "019a0000-0000-7000-8000-0000000000c1",
  started_at: "2026-11-24T00:00:00.000Z",
  ended_at: null,
  state: "decided",
  limit: null,
  refusal: null,
  requester,
  decision: "no_reply",
  models: [],
  input_tokens: 0,
  output_tokens: 0,
  cost_usd: "0",
  unpriced_calls: 0,
  slack_thread: null,
  thread_task_session_id: null,
});

describe("a conversation turn's requester as the list reads it", () => {
  test("a kind a later release added reads as stored, and the page around it with it", () => {
    expect(conversationTurnRequesterSchema.parse({ kind: "robot" })).toEqual({
      kind: "robot",
    });
    const page = listConversationTurnsResponseSchema.parse({
      items: [item({ kind: "robot" }), item({ kind: "user", user_id: USER })],
      next_cursor: null,
    });
    expect(page.items.map((row) => row.requester)).toEqual([
      { kind: "robot" },
      { kind: "user", user_id: USER },
    ]);
  });

  test("an empty requester kind is one this release does not know, not a reason to fail the page", () => {
    expect(conversationTurnRequesterSchema.parse({ kind: "" })).toEqual({
      kind: "",
    });
    expect(
      conversationTurnRequesterSchema.safeParse({ kind: "", id: "R0SECRET" })
        .success,
    ).toBe(false);
  });

  test("the kinds it knows keep their own shape", () => {
    for (const kind of ["slack_user", "slack_bot", "operator", "agent"]) {
      expect(conversationTurnRequesterSchema.parse({ kind })).toEqual({ kind });
    }
    for (const bad of [
      // A user names who, and only a Werft user.
      { kind: "user" },
      { kind: "user", user_id: "U0SLACK" },
      // A known kind carries nothing else; an unknown one never an id.
      { kind: "slack_user", id: "U0SECRET" },
      { kind: "robot", id: "R0SECRET" },
      { kind: 1 },
      {},
    ]) {
      expect(conversationTurnRequesterSchema.safeParse(bad).success).toBe(
        false,
      );
    }
  });
});
