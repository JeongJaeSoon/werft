import { describe, expect, test } from "bun:test";
import { PERMISSION_MODE_VALUES } from "@werft-ai/contracts";
import type { RuntimeStart } from "@werft-ai/runtime-core";
import { claudeRuntimeModule, claudeStartConfig } from "./contract.ts";
import { buildSdkOptions } from "./runtime.ts";

const FOLDER = "/home/agent/.memory";

function start(
  memoryDirectory?: string,
  permissionMode = "default",
): RuntimeStart {
  return {
    config: {
      correlationId: "engine-memory",
      cwd: "/workspace",
      home: "/home/agent",
      model: "claude-sonnet-5",
      permissionMode,
      tools: ["Read", "Write", "Edit"],
      mode: "new",
      ...(memoryDirectory === undefined ? {} : { memoryDirectory }),
    },
    bindings: {
      principal: { ownerScope: "owner-a" },
      provider: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.com",
        auth: { kind: "api_key", value: "placeholder" },
      },
    },
    bundle: { instructions: [], repoInstructions: null, mcpServers: [] },
  } as RuntimeStart;
}

const deps = { stateDir: "/tenant/config" };
const allow = { onPermission: async () => ({ behavior: "allow" as const }) };

function optionsOf(runtimeStart: RuntimeStart) {
  const options = buildSdkOptions(claudeStartConfig(runtimeStart, deps), allow);
  return {
    disabled: options.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY,
    settings: options.settings as Record<string, unknown>,
  };
}

describe("the engine's own memory", () => {
  for (const mode of PERMISSION_MODE_VALUES) {
    test(`in ${mode} mode it is off by the engine's environment unless the start names the folder, and then its settings name that folder`, () => {
      const off = optionsOf(start(undefined, mode));
      expect(off.disabled).toBe("1");
      expect(off.settings).not.toHaveProperty("autoMemoryEnabled");
      expect(off.settings).not.toHaveProperty("autoMemoryDirectory");

      // Never one without the other: with the variable gone and no folder
      // named, the engine keeps its memory beside the transcripts.
      const on = optionsOf(start(FOLDER, mode));
      expect(on.disabled).toBeUndefined();
      expect(on.settings).toMatchObject({
        autoMemoryEnabled: true,
        autoMemoryDirectory: FOLDER,
      });
    });
  }

  test("is outside the checkpoint fingerprint: an agent's memory is turned on and off between starts", () => {
    for (const scheme of [1, 2]) {
      expect(claudeRuntimeModule.fingerprint(start(FOLDER), scheme)).toEqual(
        claudeRuntimeModule.fingerprint(start(), scheme),
      );
    }
  });
});
