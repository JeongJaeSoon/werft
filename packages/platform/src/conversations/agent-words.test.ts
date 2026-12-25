import { describe, expect, test } from "bun:test";
import { CONVERSATION_INSTRUCTIONS_MAX_BYTES } from "@werft-ai/contracts";
import { agentNameLine } from "../agents/index.ts";
import { conversationAgentText, taskReachText } from "./agent-words.ts";

const NONE = { repositories: 0, servers: [] };
const agent = {
  name: "문서지기",
  agentsMd: "Keep it short.",
  language: null,
  reach: NONE,
};

describe("a conversation's words", () => {
  test("the agent's name, its instructions, the language its release fixed, what its tasks work with", () => {
    expect(conversationAgentText({ ...agent, language: "ja" })).toBe(
      [
        agentNameLine("문서지기"),
        "Keep it short.",
        "Write everything people read in Japanese, whatever language they write in.",
        taskReachText(NONE),
      ].join("\n\n"),
    );
  });

  test("no language when the agent follows the person, and no blank for instructions it has none of", () => {
    expect(conversationAgentText({ ...agent, agentsMd: "" })).toBe(
      `${agentNameLine("문서지기")}\n\n${taskReachText(NONE)}`,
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

describe("what a task works with", () => {
  test("without GitHub or a server, its own workspace and its answer in its thread", () => {
    const text = taskReachText(NONE);
    expect(text).toContain("- no GitHub repository");
    expect(text).toContain("- no MCP server of the workspace's");
    expect(text).toContain("no other way to post in Slack");
  });

  test("its repositories by how many, its servers by name", () => {
    const text = taskReachText({
      repositories: 2,
      servers: ["wiki", 'a"b'],
    });
    expect(text).toContain("for the 2 repositories you may use");
    expect(text).toContain('the MCP servers "a\\"b", "wiki"');
    expect(taskReachText({ repositories: 1, servers: [] })).toContain(
      "for the one repository you may use",
    );
  });
});
