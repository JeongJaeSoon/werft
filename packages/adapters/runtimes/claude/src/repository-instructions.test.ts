import { describe, expect, test } from "bun:test";
import type {
  InstructionPart,
  RuntimeProfileInput,
} from "@werft-ai/runtime-core";

import { claudeProfileConfig } from "./contract.ts";
import {
  GITHUB_TOOLS_NOT_GH,
  hidingIsAskedFor,
  instructionsChangedNotice,
  SESSION_TOOLS,
  systemPromptAppend,
  TMP_RUNS_NOTHING,
  WHEN_SOMETHING_FAILS,
} from "./repository-instructions.ts";

/** What every run is told, a session's and a conversation turn's alike. */
const EVERY_RUN = `${hidingIsAskedFor()}\n\n${WHEN_SOMETHING_FAILS}`;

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
      `${PLATFORM}\n\n${EVERY_RUN}\n\n${REPO_HEADING}\n\nrepo rules`,
    );
    expect(appended([])).toBe(`${EVERY_RUN}\n\n${REPO_HEADING}\n\nrepo rules`);
    expect(appended([], null)).toBe(EVERY_RUN);
  });
});

describe("the words on hiding", () => {
  const said = {
    ko: ["이 대화 숨겨 줘", "숨기기 부탁"],
    ja: ["この会話を非表示にして", "非表示を依頼"],
    en: ["hide this conversation", "Ask to hide"],
  } as const;
  const every = Object.values(said).flat();
  const quoted = (text: string) =>
    every.filter((words) => text.includes(words));

  test.each(["ko", "ja", "en"] as const)(
    "%s: they give that language's words alone, and the button only where there is a page",
    (locale) => {
      const at = (page: boolean) =>
        systemPromptAppend({ hideAsk: { locale, page, mention: !page } });
      expect(quoted(at(true))).toEqual([...said[locale]]);
      expect(quoted(at(false))).toEqual([said[locale][0]]);
      expect(at(false)).not.toContain("console");
    },
  );

  test("told of no language, they are in English", () => {
    expect(quoted(systemPromptAppend({}))).toEqual([...said.en]);
  });
});

describe("systemPromptAppend", () => {
  test("adds nothing of the repository's unless the config lets it in", () => {
    expect(systemPromptAppend({})).toBe(EVERY_RUN);
    expect(systemPromptAppend({ appendSystemPrompt: "platform" })).toBe(
      `platform\n\n${EVERY_RUN}`,
    );
  });

  test("puts the caller's addition first and the repository's under its heading", () => {
    expect(
      systemPromptAppend({
        appendSystemPrompt: "platform",
        repositoryClaudeMd: { contents: "repo rules" },
      }),
    ).toBe(
      `platform\n\n${EVERY_RUN}\n\nContents of the instruction file (AGENTS.md, else CLAUDE.md) at the root of the repository you are working in (project instructions checked into it):\n\nrepo rules`,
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
      `platform\n\n${EVERY_RUN}\n\n${GITHUB_TOOLS_NOT_GH}\n\nYour instructions as this agent`,
    );
    expect(systemPromptAppend({ mcpServers: { werft: {} } })).toBe(EVERY_RUN);
  });

  test("a session with a shell is told its commands, and one without it is not", () => {
    expect(
      systemPromptAppend({
        appendSystemPrompt: "platform",
        tools: ["Read", "Bash"],
        mcpServers: { github: {} },
      }),
    ).toBe(
      `platform\n\n${EVERY_RUN}\n\n${SESSION_TOOLS}\n\n${GITHUB_TOOLS_NOT_GH}`,
    );
    expect(systemPromptAppend({ tools: ["Read"] })).toBe(EVERY_RUN);
  });

  test("the word on /tmp is for a worker whose /tmp runs nothing, read from the mount seen there", () => {
    const told = (...mounts: string[]) =>
      systemPromptAppend({ tools: ["Bash"] }, mounts.join("\n")).replace(
        `${EVERY_RUN}\n\n`,
        "",
      );
    const root = "overlay / overlay ro,relatime 0 0";
    const docker = "tmpfs /tmp tmpfs rw,nosuid,nodev,noexec,relatime 0 0";
    const kubernetes = "tmpfs /tmp tmpfs rw,relatime,size=262144k 0 0";
    expect(told(root, docker)).toBe(`${SESSION_TOOLS}\n\n${TMP_RUNS_NOTHING}`);
    expect(told(root, kubernetes)).toBe(SESSION_TOOLS);
    expect(told(root, docker, kubernetes)).toBe(SESSION_TOOLS);
    // Another path's option, and no mount of its own.
    expect(told(root, "tmpfs /tmp/x tmpfs rw,noexec 0 0")).toBe(SESSION_TOOLS);
    // Without a shell there is nothing to run.
    expect(systemPromptAppend({ tools: ["Read"] }, docker)).toBe(EVERY_RUN);
  });

  test("an empty or missing file adds nothing", () => {
    expect(systemPromptAppend({ repositoryClaudeMd: { contents: null } })).toBe(
      EVERY_RUN,
    );
    expect(
      systemPromptAppend({ repositoryClaudeMd: { contents: "  \n" } }),
    ).toBe(EVERY_RUN);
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
