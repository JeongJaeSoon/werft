import { describe, expect, test } from "bun:test";
import type {
  InstructionPart,
  RuntimeProfileInput,
} from "@werft-ai/runtime-core";

import { claudeProfileConfig } from "./contract.ts";
import {
  GITHUB_TOOLS_NOT_GH,
  HIDING_IS_ASKED_FOR,
  instructionsChangedNotice,
  systemPromptAppend,
} from "./repository-instructions.ts";

describe("the appended system prompt of a profile", () => {
  const PLATFORM = "platform words";
  const REPO_HEADING =
    "Contents of the instruction file (AGENTS.md, else CLAUDE.md) at the root of the repository you are working in (project instructions checked into it):";
  const appended = (
    instructions: InstructionPart[],
    repoText: string | null = "repo rules",
  ) => {
    const profile: RuntimeProfileInput = {
      config: {
        cwd: "/workspace",
        home: "/home/worker",
        model: "claude-sonnet-5",
        permissionMode: "default",
        tools: ["Read"],
      },
      bindings: {
        principal: { ownerScope: "owner-a" },
        provider: {
          kind: "anthropic",
          endpoint: "https://api.anthropic.com",
          auth: {
            kind: "egress_token",
            token: "stand-in",
            transport: "http://egress-proxy.invalid",
          },
        },
      },
      bundle: {
        instructions,
        repoInstructions: { files: ["AGENTS.md", "CLAUDE.md"], text: repoText },
        mcpServers: [],
      },
    };
    return systemPromptAppend(claudeProfileConfig(profile));
  };

  test("it is the platform's words and then the repository's", () => {
    expect(appended([{ text: PLATFORM }])).toBe(
      `${PLATFORM}\n\n${HIDING_IS_ASKED_FOR}\n\n${REPO_HEADING}\n\nrepo rules`,
    );
    expect(appended([])).toBe(
      `${HIDING_IS_ASKED_FOR}\n\n${REPO_HEADING}\n\nrepo rules`,
    );
    expect(appended([], null)).toBe(HIDING_IS_ASKED_FOR);
  });
});

describe("systemPromptAppend", () => {
  test("adds nothing of the repository's unless the config lets it in", () => {
    expect(systemPromptAppend({})).toBe(HIDING_IS_ASKED_FOR);
    expect(systemPromptAppend({ appendSystemPrompt: "platform" })).toBe(
      `platform\n\n${HIDING_IS_ASKED_FOR}`,
    );
  });

  test("puts the caller's addition first and the repository's under its heading", () => {
    expect(
      systemPromptAppend({
        appendSystemPrompt: "platform",
        repositoryClaudeMd: { contents: "repo rules" },
      }),
    ).toBe(
      `platform\n\n${HIDING_IS_ASKED_FOR}\n\nContents of the instruction file (AGENTS.md, else CLAUDE.md) at the root of the repository you are working in (project instructions checked into it):\n\nrepo rules`,
    );
  });

  test("with the github server, says to use its tools and not gh; with another server, nothing", () => {
    expect(
      systemPromptAppend({
        appendSystemPrompt: "platform",
        mcpServers: { github: {} },
        agentInstructions: "be brief",
      }),
    ).toStartWith(
      `platform\n\n${HIDING_IS_ASKED_FOR}\n\n${GITHUB_TOOLS_NOT_GH}\n\nYour instructions as this agent`,
    );
    expect(systemPromptAppend({ mcpServers: { werft: {} } })).toBe(
      HIDING_IS_ASKED_FOR,
    );
  });

  test("an empty or missing file adds nothing", () => {
    expect(systemPromptAppend({ repositoryClaudeMd: { contents: null } })).toBe(
      HIDING_IS_ASKED_FOR,
    );
    expect(
      systemPromptAppend({ repositoryClaudeMd: { contents: "  \n" } }),
    ).toBe(HIDING_IS_ASKED_FOR);
  });
});

describe("the notice ahead of a resume's first input", () => {
  const resumed = {
    mode: "resume" as const,
    resume: "engine-session",
    repositoryClaudeMd: { contents: "new rules\n" },
  };

  test("a resume whose instructions changed says so and carries them", () => {
    expect(
      instructionsChangedNotice({ ...resumed, instructionsChanged: true }),
    ).toBe(
      "The instruction file (AGENTS.md, else CLAUDE.md) of the repository you are working in changed. This version replaces the one you were given before:\n\nnew rules\n",
    );
  });

  test("a file that is gone or blank is told as removed, and the old one as not to be followed", () => {
    for (const contents of [null, " \n"]) {
      expect(
        instructionsChangedNotice({
          ...resumed,
          instructionsChanged: true,
          repositoryClaudeMd: { contents },
        }),
      ).toBe(
        "The instruction file (AGENTS.md, else CLAUDE.md) of the repository you are working in was removed. Disregard the one you were given before.",
      );
    }
  });

  test("nothing for a resume whose instructions did not change, a new session, or a run without them", () => {
    expect(instructionsChangedNotice(resumed)).toBeUndefined();
    expect(
      instructionsChangedNotice({
        mode: "new",
        instructionsChanged: true,
        repositoryClaudeMd: { contents: "new rules\n" },
      }),
    ).toBeUndefined();
    expect(
      instructionsChangedNotice({ mode: "resume", instructionsChanged: true }),
    ).toBeUndefined();
  });
});
