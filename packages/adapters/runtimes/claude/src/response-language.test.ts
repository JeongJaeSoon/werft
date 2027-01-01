import { describe, expect, test } from "bun:test";
import type { RuntimeStart } from "@werft-ai/runtime-core";

import { claudeRuntimeModule, claudeStartConfig } from "./contract.ts";
import {
  answerLanguage,
  HIDING_IS_DONE_IN_THE_CONSOLE,
  MEMORY_SEEN_FROM_HERE,
  resumeNotice,
  WHEN_SOMETHING_FAILS,
} from "./repository-instructions.ts";
import { buildSdkOptions } from "./runtime.ts";

function start(
  responseLanguage?: "ko" | "en" | "ja",
  instructions: RuntimeStart["bundle"]["instructions"] = [],
): RuntimeStart {
  return {
    config: {
      correlationId: "response-language",
      cwd: "/workspace",
      home: "/home/agent",
      model: "claude-sonnet-5",
      permissionMode: "default",
      tools: ["Read", "Grep"],
      mode: "new",
      ...(responseLanguage === undefined ? {} : { responseLanguage }),
    },
    bindings: {
      principal: { ownerScope: "owner-a" },
      provider: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.com",
        auth: { kind: "api_key", value: "placeholder" },
      },
    },
    bundle: { instructions, repoInstructions: null, mcpServers: [] },
  } as RuntimeStart;
}

const deps = { stateDir: "/tenant/config" };

function engineSettings(
  responseLanguage?: "ko" | "en" | "ja",
): Record<string, unknown> {
  const { settings } = buildSdkOptions(
    claudeStartConfig(start(responseLanguage), deps),
    { onPermission: async () => ({ behavior: "allow" }) },
  );
  return typeof settings === "object" ? settings : {};
}

describe("the answer language", () => {
  test.each([
    ["ko", "korean"],
    ["en", "english"],
    ["ja", "japanese"],
  ] as const)(
    "%s goes to the engine as settings.language",
    (language, name) => {
      expect(engineSettings(language).language).toBe(name);
    },
  );

  test.each(["plan", "auto", "bypassPermissions"] as const)(
    "survives %s mode",
    (permissionMode) => {
      const base = start("ja");
      const { settings } = buildSdkOptions(
        claudeStartConfig(
          {
            ...base,
            config: { ...base.config, permissionMode },
          } as RuntimeStart,
          deps,
        ),
        { onPermission: async () => ({ behavior: "allow" }) },
      );
      expect(settings).toHaveProperty("language", "japanese");
    },
  );

  test("none passes nothing: follow-user and a release before the field run as before", () => {
    expect(engineSettings()).not.toHaveProperty("language");
  });

  const PIECE = "is written in the language they asked for";
  test.each([
    [{ responseLanguage: "ko" }, ["set to Korean", "even when your instr"]],
    [{ responseLanguage: "en" }, ["set to English", "even when your instr"]],
    [{ responseLanguage: "ja" }, ["set to Japanese", "even when your instr"]],
    [
      { followUserLanguage: true },
      ["When your instructions as this agent name", "the person's own last"],
    ],
  ] as const)(
    "%o is said in the system prompt, in the order that decides it",
    (setting, said) => {
      const base = start(undefined, [{ text: "Platform paragraph." }]);
      const config = claudeStartConfig(
        { ...base, config: { ...base.config, ...setting } },
        deps,
      );
      // A checkpoint is bound to `appendSystemPrompt`, so it is not in that.
      expect(config.appendSystemPrompt).toBe("Platform paragraph.");
      const { settings, systemPrompt } = buildSdkOptions(config, {
        onPermission: async () => ({ behavior: "allow" }),
      });
      const { append } = systemPrompt as { append?: string };
      expect(append).toBe(
        `Platform paragraph.\n\n${HIDING_IS_DONE_IN_THE_CONSOLE}\n\n${WHEN_SOMETHING_FAILS}\n\n${MEMORY_SEEN_FROM_HERE}\n\n${answerLanguage(setting)}`,
      );
      for (const text of [...said, PIECE]) expect(append).toContain(text);
      expect(Object.hasOwn(settings as object, "language")).toBe(
        "responseLanguage" in setting,
      );
    },
  );

  test("a resume is told the language as it is set now, in place of the one its system prompt recorded", () => {
    for (const setting of [
      { responseLanguage: "ko" },
      { followUserLanguage: true },
    ] as const) {
      expect(resumeNotice({ mode: "resume", ...setting })).toBe(
        `The language to answer in, as it is set now. This replaces what you were told about it before:\n\n${answerLanguage(setting)}`,
      );
      expect(resumeNotice({ mode: "new", ...setting })).toBeUndefined();
    }
    expect(resumeNotice({ mode: "resume" })).toBeUndefined();
    expect(
      resumeNotice({
        mode: "resume",
        followUserLanguage: true,
        instructionsChanged: true,
        repositoryClaudeMd: { contents: "new rules" },
      }),
    ).toMatch(/before:\n\nnew rules\n\nThe language to answer in/);
  });

  test("is outside the checkpoint fingerprint: a session resumes on a worker with or without it", () => {
    const base = start();
    expect(
      claudeRuntimeModule.fingerprint(
        { ...base, config: { ...base.config, followUserLanguage: true } },
        2,
      ),
    ).toEqual(claudeRuntimeModule.fingerprint(base, 2));
    for (const scheme of [1, 2]) {
      const without = claudeRuntimeModule.fingerprint(start(), scheme);
      for (const language of ["ko", "en", "ja"] as const) {
        expect(
          claudeRuntimeModule.fingerprint(start(language), scheme),
        ).toEqual(without);
      }
    }
  });
});
