import { describe, expect, test } from "bun:test";
import { REPOSITORY_INSTRUCTIONS_MAX_BYTES } from "@werft-ai/contracts";
import {
  agentNameLine,
  sessionAgentText,
  UNREACHED_END_LINE,
} from "./agent-name.ts";

describe("a work session's words", () => {
  test("its agent's name and what to say of an end it cannot reach, then its instructions", () => {
    expect(
      sessionAgentText({ name: "문서지기", agentsMd: "Keep it short." }),
    ).toBe(
      `${agentNameLine("문서지기")}\n\n${UNREACHED_END_LINE}\n\nKeep it short.`,
    );
    expect(sessionAgentText({ name: "문서지기", agentsMd: null })).toBe(
      `${agentNameLine("문서지기")}\n\n${UNREACHED_END_LINE}`,
    );
  });

  test("the instructions alone once they leave no room in what a claim carries", () => {
    const full = "a".repeat(REPOSITORY_INSTRUCTIONS_MAX_BYTES);
    expect(sessionAgentText({ name: "문서지기", agentsMd: full })).toBe(full);
  });
});
