import { describe, expect, test } from "bun:test";
import { conversationTurnRequesterSchema } from "./conversation-turn-requester.ts";

describe("a conversation turn's requester as the list reads it", () => {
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
      { kind: "", id: "R0SECRET" },
      { kind: 1 },
      {},
    ]) {
      expect(conversationTurnRequesterSchema.safeParse(bad).success).toBe(
        false,
      );
    }
  });
});
