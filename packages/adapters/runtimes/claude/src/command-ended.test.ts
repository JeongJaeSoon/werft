import { expect, test } from "bun:test";
import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
import type { EndedCommand, RuntimeStart } from "@werft-ai/runtime-core";

import { claudeStartConfig } from "./contract.ts";
import { buildSdkOptions } from "./runtime.ts";

const start = {
  config: {
    correlationId: "command-ended",
    cwd: "/workspace",
    home: "/home/agent",
    model: "claude-sonnet-5",
    permissionMode: "default",
    tools: ["Bash", "Read"],
    mode: "new",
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
} as unknown as RuntimeStart;

async function settled(
  event: Record<string, unknown> & {
    hook_event_name: "PostToolUse" | "PostToolUseFailure";
  },
  answer: () => Promise<string | undefined>,
) {
  const ended: EndedCommand[] = [];
  const ran: unknown[] = [];
  const options = buildSdkOptions(
    claudeStartConfig(start, { stateDir: "/tenant/config" }),
    {
      onPermission: async () => ({ behavior: "allow" as const }),
      commandEnded: (command) => {
        ended.push(command);
        return answer();
      },
      toolRan: (...call) => {
        ran.push(call);
        return answer();
      },
    },
  );
  const hook = options.hooks?.[event.hook_event_name]?.[0]
    ?.hooks[0] as HookCallback;
  const output = await hook(
    {
      session_id: "s",
      transcript_path: "/t",
      cwd: "/workspace",
      tool_name: "Bash",
      tool_input: { command: "npm ci" },
      tool_use_id: "toolu_1",
      duration_ms: 1200,
      ...event,
    } as unknown as Parameters<HookCallback>[0],
    "toolu_1",
    { signal: new AbortController().signal },
  );
  return { ended, ...(ran.length > 0 && { ran }), output };
}

const because = async () => "because";

test("a command's result carries what the host says of it, whichever way it ended", async () => {
  expect(
    await settled(
      {
        hook_event_name: "PostToolUse",
        tool_response: { stdout: "out", stderr: "err", interrupted: false },
      },
      because,
    ),
  ).toEqual({
    ended: [{ command: "npm ci", output: "out\nerr", tookMs: 1200 }],
    output: {
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: "because",
      },
    },
  });
  expect(
    await settled(
      { hook_event_name: "PostToolUseFailure", error: "Exit code 1\nE403" },
      because,
    ),
  ).toEqual({
    ended: [{ command: "npm ci", output: "Exit code 1\nE403", tookMs: 1200 }],
    output: {
      hookSpecificOutput: {
        hookEventName: "PostToolUseFailure",
        additionalContext: "because",
      },
    },
  });
});

test("nothing to say, or a host that fails, leaves the result as it is", async () => {
  const event = { hook_event_name: "PostToolUseFailure", error: "E" } as const;
  expect((await settled(event, async () => undefined)).output).toEqual({});
  expect(
    (
      await settled(event, async () => {
        throw new Error("down");
      })
    ).output,
  ).toEqual({});
});

test("another tool's call is told of apart, and only when it did not fail", async () => {
  const call = { tool_name: "Read", tool_input: { file_path: "a" } };
  const ran = { hook_event_name: "PostToolUse", tool_response: {}, ...call };
  expect(await settled({ ...ran } as never, because)).toEqual({
    ended: [],
    ran: [["Read", { file_path: "a" }]],
    output: {
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: "because",
      },
    },
  });
  expect(
    await settled(
      { hook_event_name: "PostToolUseFailure", error: "E", ...call },
      because,
    ),
  ).toEqual({ ended: [], output: {} });
  expect(
    (
      await settled({ ...ran } as never, async () => {
        throw new Error("down");
      })
    ).output,
  ).toEqual({});
});
