import { describe, expect, test } from "bun:test";
import type { RuntimeConfig } from "@werft-ai/contracts";
import { storableLegacyConfig } from "./legacy-runtime-configs.ts";
import { engineToolsConfigOf } from "./worker-gateway-egress-record.ts";

const builtinTools = { ask: ["Bash"], block: ["WebFetch", "WebSearch"] };
const KEEPS = { permission_rules: true, builtin_tool_values: true } as const;

describe("[보안] the built-in tools an agent's settings ask about or block", () => {
  test("go to a worker that keeps them as they are", () => {
    expect(engineToolsConfigOf({ builtinTools }, KEEPS)).toEqual({
      builtin_tools: builtinTools,
    });
  });

  test("are all gone from one that cannot ask", () => {
    expect(
      engineToolsConfigOf({ builtinTools }, { permission_rules: true }),
    ).toEqual({ disallowed_tools: ["Bash", "WebFetch", "WebSearch"] });
  });

  test("leave a tool another switch turned off gone", () => {
    const asked = { ask: ["WebFetch", "WebSearch"], block: [] };
    const binding = { webSearchOff: true, builtinTools: asked };
    expect(engineToolsConfigOf(binding, KEEPS)).toEqual({
      builtin_tools: asked,
      disallowed_tools: ["WebSearch"],
    });
    expect(engineToolsConfigOf(binding, { permission_rules: true })).toEqual({
      disallowed_tools: ["WebSearch", "WebFetch"],
    });
  });

  test("say nothing of an agent that allows them all", () => {
    expect(engineToolsConfigOf({}, KEEPS)).toEqual({});
  });

  test("are not kept with a config a checkpoint is restored by", () => {
    expect(
      storableLegacyConfig({
        builtin_tools: builtinTools,
      } as unknown as RuntimeConfig),
    ).not.toHaveProperty("builtin_tools");
  });
});
