import { describe, expect, test } from "bun:test";
import type { RuntimeStart } from "@werft-ai/runtime-core";

import { claudeRuntimeModule, claudeStartConfig } from "./contract.ts";
import {
  HIDING_IS_DONE_IN_THE_CONSOLE,
  MEMORY_SEEN_FROM_HERE,
  WHEN_SOMETHING_FAILS,
} from "./repository-instructions.ts";
import { buildSdkOptions } from "./runtime.ts";

const AGENT_HEADING =
  "Your instructions as this agent (who you are, your role and tone, the work you take on and what you must not do):";
const REPO_HEADING =
  "Contents of the instruction file (AGENTS.md, else CLAUDE.md) at the root of the repository you are working in (project instructions checked into it):";

function start(agentInstructions?: string): RuntimeStart {
  return {
    config: {
      correlationId: "agent-instructions",
      cwd: "/workspace",
      home: "/home/agent",
      model: "claude-sonnet-5",
      permissionMode: "default",
      tools: ["Read"],
      mode: "new",
      ...(agentInstructions === undefined ? {} : { agentInstructions }),
    },
    bindings: {
      principal: { ownerScope: "owner-a" },
      provider: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.com",
        auth: { kind: "api_key", value: "placeholder" },
      },
    },
    bundle: {
      instructions: [{ text: "Platform paragraph." }],
      repoInstructions: { files: ["AGENTS.md"], text: "repo rules" },
      mcpServers: [],
    },
  } as RuntimeStart;
}

const appended = (agentInstructions?: string) =>
  buildSdkOptions(
    claudeStartConfig(start(agentInstructions), { stateDir: "/tenant" }),
    { onPermission: async () => ({ behavior: "allow" }) },
  ).systemPrompt;

describe("the agent's instructions", () => {
  test("sit in the system prompt between the platform's words and the repository's", () => {
    expect(appended("Review like a release manager.")).toMatchObject({
      append: `Platform paragraph.\n\n${HIDING_IS_DONE_IN_THE_CONSOLE}\n\n${WHEN_SOMETHING_FAILS}\n\n${MEMORY_SEEN_FROM_HERE}\n\n${AGENT_HEADING}\n\nReview like a release manager.\n\n${REPO_HEADING}\n\nrepo rules`,
    });
    expect(appended()).toMatchObject({
      append: `Platform paragraph.\n\n${HIDING_IS_DONE_IN_THE_CONSOLE}\n\n${WHEN_SOMETHING_FAILS}\n\n${MEMORY_SEEN_FROM_HERE}\n\n${REPO_HEADING}\n\nrepo rules`,
    });
  });

  test("are outside the run's checkpoint fingerprint: changing them keeps a session's checkpoints resumable", () => {
    for (const scheme of [1, 2]) {
      const without = claudeRuntimeModule.fingerprint(start(), scheme);
      expect(claudeRuntimeModule.fingerprint(start("one"), scheme)).toEqual(
        without,
      );
    }
  });
});
