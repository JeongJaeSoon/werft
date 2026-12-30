import { describe, expect, test } from "bun:test";
import type { RuntimeStart } from "@werft-ai/runtime-core";

import { claudeRuntimeModule, claudeStartConfig } from "./contract.ts";
import {
  hidingIsAskedFor,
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

test("the words on hiding are as the start says its person asks, and outside the fingerprint", () => {
  const hideAsk = { locale: "ja", page: false, mention: true } as const;
  const plain = start();
  const asked: RuntimeStart = {
    ...plain,
    config: { ...plain.config, hideAsk },
  };
  expect(
    buildSdkOptions(claudeStartConfig(asked, { stateDir: "/tenant" }), {
      onPermission: async () => ({ behavior: "allow" }),
    }).systemPrompt,
  ).toMatchObject({
    append: `Platform paragraph.\n\n${hidingIsAskedFor(hideAsk)}\n\n${WHEN_SOMETHING_FAILS}\n\n${MEMORY_SEEN_FROM_HERE}\n\n${REPO_HEADING}\n\nrepo rules`,
  });
  for (const scheme of [1, 2]) {
    expect(claudeRuntimeModule.fingerprint(asked, scheme)).toEqual(
      claudeRuntimeModule.fingerprint(plain, scheme),
    );
  }
});

describe("the agent's instructions", () => {
  test("sit in the system prompt between the platform's words and the repository's", () => {
    expect(appended("Review like a release manager.")).toMatchObject({
      append: `Platform paragraph.\n\n${hidingIsAskedFor()}\n\n${WHEN_SOMETHING_FAILS}\n\n${MEMORY_SEEN_FROM_HERE}\n\n${AGENT_HEADING}\n\nReview like a release manager.\n\n${REPO_HEADING}\n\nrepo rules`,
    });
    expect(appended()).toMatchObject({
      append: `Platform paragraph.\n\n${hidingIsAskedFor()}\n\n${WHEN_SOMETHING_FAILS}\n\n${MEMORY_SEEN_FROM_HERE}\n\n${REPO_HEADING}\n\nrepo rules`,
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
