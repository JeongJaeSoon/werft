import { describe, expect, test } from "bun:test";
import { approvalInputHash } from "@werft-ai/runtime-core";
import type { ClaudeRuntimeConfig } from "./config.ts";
import type { PermissionDecision, PermissionRequest } from "./driver.ts";
import { buildSdkOptions } from "./runtime.ts";
import { TurnLedger } from "./turn-ledger.ts";

const INPUT = { command: "npm publish" };
const OFFERED = [{ toolName: "Bash", ruleContent: "npm publish" }];
const CARRIED_CALLS = [approvalInputHash("Bash", INPUT)];

function gates(
  extra: Partial<Omit<ClaudeRuntimeConfig, "mode" | "resume">>,
  onPermission: (request: PermissionRequest) => Promise<PermissionDecision>,
) {
  const options = buildSdkOptions(
    {
      claudeConfigDir: "/tenant/config",
      correlationId: "classifier-park",
      mode: "new",
      cwd: "/workspace",
      home: "/tenant/home",
      model: "primary",
      permissionMode: "auto",
      profile: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.com",
        auth: { kind: "api_key", value: "placeholder" },
        principal: { ownerScope: "owner-a" },
      },
      tools: ["Bash"],
      ...extra,
    },
    { onPermission },
    new TurnLedger("s1"),
    new AbortController(),
  );
  const hook = (
    event: "PreToolUse" | "PermissionDenied",
    id: string,
    signal = new AbortController().signal,
  ) => {
    const callback = options.hooks?.[event]?.[0]?.hooks[0];
    if (callback === undefined) throw new Error(`${event} hook is required`);
    return callback(
      {
        hook_event_name: event,
        tool_name: "Bash",
        tool_input: INPUT,
        tool_use_id: id,
        reason: "Looks risky",
      } as never,
      id,
      { signal },
    );
  };
  const ask = (id: string) => {
    const canUseTool = options.canUseTool;
    if (canUseTool === undefined) throw new Error("canUseTool is required");
    return canUseTool("Bash", INPUT, {
      requestId: `request-${id}`,
      signal: new AbortController().signal,
      suggestions: [
        {
          type: "addRules",
          behavior: "allow",
          destination: "session",
          rules: OFFERED,
        },
      ],
      toolUseID: id,
    } as Parameters<typeof canUseTool>[2]);
  };
  return { ask, hook };
}

const asksInstead = {
  hookSpecificOutput: expect.objectContaining({ permissionDecision: "ask" }),
};
const refuses = {
  hookSpecificOutput: expect.objectContaining({ permissionDecision: "deny" }),
};

describe("a run started with an allow carried for a refused call", () => {
  test("sends that call to the host once, as one refused before and with no rule to remember; the next same call is auto mode's again", async () => {
    const asked: PermissionRequest[] = [];
    const { ask, hook } = gates(
      { classifierApproval: true, refusedCallAllows: CARRIED_CALLS },
      async (request) => {
        asked.push(request);
        return { behavior: "allow" };
      },
    );

    expect(await hook("PreToolUse", "toolu_1")).toEqual(asksInstead);
    await ask("toolu_1");
    expect(await hook("PreToolUse", "toolu_2")).toEqual({});
    await ask("toolu_2");

    expect(
      asked.map((request) => [
        request.toolUseId,
        request.refusedBefore,
        request.suggestedRules,
      ]),
    ).toEqual([
      ["toolu_1", true, undefined],
      ["toolu_2", undefined, OFFERED],
    ]);
  });

  test("leaves the call to auto mode when no person is asked about refusals", async () => {
    const { hook } = gates({ refusedCallAllows: CARRIED_CALLS }, async () => ({
      behavior: "allow",
    }));
    expect(await hook("PreToolUse", "toolu_1")).toEqual({});
  });
});

describe("a refusal put to a person", () => {
  test("set aside for a park is held until the interrupt lands, and is no refusal of that person's", async () => {
    const { hook } = gates({ classifierApproval: true }, async () => ({
      behavior: "deny",
      message: "The approval was set aside for a later turn",
      interrupt: true,
    }));
    const interrupt = new AbortController();
    let returned = false;
    const held = hook("PermissionDenied", "toolu_1", interrupt.signal).then(
      (output) => {
        returned = true;
        return output;
      },
    );
    await Bun.sleep(20);
    expect(returned).toBe(false);

    interrupt.abort();
    expect(await held).toEqual({});
    expect(await hook("PreToolUse", "toolu_2")).toEqual({});
  });

  test("denied by that person returns at once and stands for the same call", async () => {
    const { hook } = gates({ classifierApproval: true }, async () => ({
      behavior: "deny",
      message: "no",
    }));
    expect(await hook("PermissionDenied", "toolu_1")).toEqual({});
    expect(await hook("PreToolUse", "toolu_2")).toEqual(refuses);
  });
});
