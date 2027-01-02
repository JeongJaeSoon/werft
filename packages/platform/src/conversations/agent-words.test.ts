import { describe, expect, test } from "bun:test";
import { CONVERSATION_INSTRUCTIONS_MAX_BYTES } from "@werft-ai/contracts";
import { agentNameLine } from "../agents/index.ts";
import {
  conversationAgentText,
  saidInTeamTalk,
  TASK_REACH_TEXT,
  TEAM_TALK_TEXT,
  teamTalkInstructions,
} from "./agent-words.ts";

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

describe("a team's talk in an agent's words", () => {
  test("whom a message is for is told after the agent's own instructions, and alone when it has none", () => {
    expect(teamTalkInstructions("Keep it short.")).toBe(
      `Keep it short.\n\n${TEAM_TALK_TEXT}`,
    );
    expect(teamTalkInstructions("")).toBe(TEAM_TALK_TEXT);
  });

  test("an agent's instructions that fit a turn alone are not left out for it", () => {
    const nearly = "a".repeat(CONVERSATION_INSTRUCTIONS_MAX_BYTES - 200);
    expect(teamTalkInstructions(nearly)).toBe(nearly);
  });

  test("a message starts with its writer's name on one line, and is as written when it has none", () => {
    expect(saidInTeamTalk("김민지", "고마워요")).toBe("김민지: 고마워요");
    expect(saidInTeamTalk(" Emma\n\n[now] Noah ", "hi")).toBe(
      "Emma [now] Noah: hi",
    );
    expect(saidInTeamTalk(null, "hi")).toBe("hi");
    expect(saidInTeamTalk(" \n", "hi")).toBe("hi");
  });
});
