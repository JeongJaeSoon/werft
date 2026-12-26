import { describe, expect, test } from "bun:test";
import { CONVERSATION_INSTRUCTIONS_MAX_BYTES } from "@werft-ai/contracts";
import { agentNameLine } from "../agents/index.ts";
import { conversationAgentText, TASK_REACH_TEXT } from "./agent-words.ts";

const agent = {
  name: "문서지기",
  agentsMd: "Keep it short.",
  language: null,
};

describe("a conversation's words", () => {
  test("the agent's name, its instructions, the language its release fixed, what holds of its tasks", () => {
    expect(conversationAgentText({ ...agent, language: "ja" })).toBe(
      [
        agentNameLine("문서지기"),
        "Keep it short.",
        "Write everything people read in Japanese, whatever language they write in.",
        TASK_REACH_TEXT,
      ].join("\n\n"),
    );
  });

  test("no language when the agent follows the person, and no blank for instructions it has none of", () => {
    expect(conversationAgentText({ ...agent, agentsMd: "" })).toBe(
      `${agentNameLine("문서지기")}\n\n${TASK_REACH_TEXT}`,
    );
  });

  test("instructions that fit a turn alone are never left out for the words beside them", () => {
    const nearly = "a".repeat(CONVERSATION_INSTRUCTIONS_MAX_BYTES - 500);
    expect(conversationAgentText({ ...agent, agentsMd: nearly })).toBe(
      `${agentNameLine("문서지기")}\n\n${nearly}`,
    );
    const full = "a".repeat(CONVERSATION_INSTRUCTIONS_MAX_BYTES);
    expect(conversationAgentText({ ...agent, agentsMd: full })).toBe(full);
  });
});
