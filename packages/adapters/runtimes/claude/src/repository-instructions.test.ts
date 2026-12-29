import { describe, expect, test } from "bun:test";
import type {
  InstructionPart,
  RuntimeProfileInput,
} from "@werft-ai/runtime-core";

import { claudeProfileConfig } from "./contract.ts";
import {
  CHANGE_ENDS_IN_PULL_REQUEST,
  CHANGE_STAYS_HERE,
  GITHUB_TOOLS_NOT_GH,
  hidingIsAskedFor,
  instructionsChangedNotice,
  MEMORY_SEEN_FROM_HERE,
  SESSION_TOOLS,
  systemPromptAppend,
  TMP_RUNS_NOTHING,
} from "./repository-instructions.ts";

/** What each session is told, whatever it is given. */
const EVERY_SESSION = `${hidingIsAskedFor()}\n\n${MEMORY_SEEN_FROM_HERE}`;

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
      `${PLATFORM}\n\n${EVERY_SESSION}\n\n${REPO_HEADING}\n\nrepo rules`,
    );
    expect(appended([])).toBe(
      `${EVERY_SESSION}\n\n${REPO_HEADING}\n\nrepo rules`,
    );
    expect(appended([], null)).toBe(EVERY_SESSION);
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
    expect(systemPromptAppend({})).toBe(EVERY_SESSION);
    expect(systemPromptAppend({ appendSystemPrompt: "platform" })).toBe(
      `platform\n\n${EVERY_SESSION}`,
    );
  });

  test("puts the caller's addition first and the repository's under its heading", () => {
    expect(
      systemPromptAppend({
        appendSystemPrompt: "platform",
        repositoryClaudeMd: { contents: "repo rules" },
      }),
    ).toBe(
      `platform\n\n${EVERY_SESSION}\n\nContents of the instruction file (AGENTS.md, else CLAUDE.md) at the root of the repository you are working in (project instructions checked into it):\n\nrepo rules`,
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
      `platform\n\n${EVERY_SESSION}\n\n${GITHUB_TOOLS_NOT_GH}\n\nYour instructions as this agent`,
    );
    expect(systemPromptAppend({ mcpServers: { werft: {} } })).toBe(
      EVERY_SESSION,
    );
  });

  // A mention, a DM, the web, a proposal and a routine all open their session
  // with these instructions, and none says how a change ends anywhere else.
  test("a session that reaches GitHub ends a change in a pull request, and says so once", () => {
    const told = systemPromptAppend({
      tools: ["Bash"],
      mcpServers: { github: {} },
    });
    expect(told.split(CHANGE_ENDS_IN_PULL_REQUEST)).toHaveLength(2);
    expect(told).not.toContain(CHANGE_STAYS_HERE);
    for (const rule of [
      "take it to a pull request without asking first",
      "whether a person, a task or a routine asks",
      "when they want no pull request, only to see the change, or a push straight to a branch, do exactly that",
      "open the pull request with X as its `base`, and push nothing to X itself",
      "open no other then, and push your commits to that pull request's own branch",
      "answer it with no branch and no pull request",
      "one question, once",
      "that it is only in this session's workspace, which no person can open or push from",
      "a plain `git commit` goes through",
    ]) {
      expect(CHANGE_ENDS_IN_PULL_REQUEST).toContain(rule);
    }
    expect(told).toContain(
      "only after the person you work for asked to merge that very one",
    );
  });

  test("a session with no GitHub still makes the change, and says where it is and what comes next", () => {
    const told = systemPromptAppend({ tools: ["Bash"] });
    expect(told).toContain(CHANGE_STAYS_HERE);
    expect(told).not.toContain("open_pull_request");
    for (const rule of [
      "make the change in the workspace all the same, without asking first",
      "only in this session's workspace, which no person can open or push from",
      "a manager of the agent can turn GitHub on in the agent's settings",
    ]) {
      expect(CHANGE_STAYS_HERE).toContain(rule);
    }
  });

  test("a session with a shell is told its commands, and one without it is not", () => {
    expect(
      systemPromptAppend({
        appendSystemPrompt: "platform",
        tools: ["Read", "Bash"],
        mcpServers: { github: {} },
      }),
    ).toBe(
      `platform\n\n${EVERY_SESSION}\n\n${SESSION_TOOLS}\n\n${GITHUB_TOOLS_NOT_GH}`,
    );
    expect(systemPromptAppend({ tools: ["Read"] })).toBe(EVERY_SESSION);
  });

  test("the word on /tmp is for a worker whose /tmp runs nothing, read from the mount seen there", () => {
    const told = (...mounts: string[]) =>
      systemPromptAppend({ tools: ["Bash"] }, mounts.join("\n")).replace(
        `${EVERY_SESSION}\n\n`,
        "",
      );
    const all = (...parts: string[]) =>
      [SESSION_TOOLS, ...parts, CHANGE_STAYS_HERE].join("\n\n");
    const root = "overlay / overlay ro,relatime 0 0";
    const docker = "tmpfs /tmp tmpfs rw,nosuid,nodev,noexec,relatime 0 0";
    const kubernetes = "tmpfs /tmp tmpfs rw,relatime,size=262144k 0 0";
    expect(told(root, docker)).toBe(all(TMP_RUNS_NOTHING));
    expect(told(root, kubernetes)).toBe(all());
    expect(told(root, docker, kubernetes)).toBe(all());
    // Another path's option, and no mount of its own.
    expect(told(root, "tmpfs /tmp/x tmpfs rw,noexec 0 0")).toBe(all());
    // Without a shell there is nothing to run.
    expect(systemPromptAppend({ tools: ["Read"] }, docker)).toBe(EVERY_SESSION);
  });

  test("an empty or missing file adds nothing", () => {
    expect(systemPromptAppend({ repositoryClaudeMd: { contents: null } })).toBe(
      EVERY_SESSION,
    );
    expect(
      systemPromptAppend({ repositoryClaudeMd: { contents: "  \n" } }),
    ).toBe(EVERY_SESSION);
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
