import { describe, expect, test } from "bun:test";
import type { ObservedToolDecision } from "@werft-ai/runtime-core";
import type { SearchThread } from "@werft-ai/system";
import { fakeSecret, whileChecksFail } from "@werft-ai/testkit/secret-shapes";
import type { ClaudeRuntimeConfig, PermissionMode } from "./config.ts";
import { buildSdkOptions } from "./runtime.ts";
import { checkedToolInput } from "./tool-decisions.ts";
import { TurnLedger } from "./turn-ledger.ts";

const OPEN = "mcp__github__open_pull_request";

function configOf(
  extra: { permissionMode?: PermissionMode; trustedTools?: string[] } = {},
): ClaudeRuntimeConfig {
  return {
    claudeConfigDir: "/tenant/config",
    correlationId: "tool-decisions",
    mode: "new",
    cwd: "/workspace",
    home: "/tenant/home",
    model: "primary",
    profile: {
      kind: "anthropic",
      endpoint: "https://api.anthropic.com",
      auth: { kind: "api_key", value: "placeholder" },
      principal: { ownerScope: "owner-a" },
    },
    tools: ["Read", "Bash", OPEN],
    ...extra,
  };
}

type Hooks = Parameters<typeof buildSdkOptions>[1];

function rig(
  config: ClaudeRuntimeConfig,
  hooks: Hooks = { onPermission: async () => ({ behavior: "allow" }) },
  observe: (decision: ObservedToolDecision) => void = () => {},
  ledger = new TurnLedger("s1"),
) {
  const observed: ObservedToolDecision[] = [];
  const options = buildSdkOptions(
    config,
    hooks,
    ledger,
    new AbortController(),
    undefined,
    {
      observe: (decision) => {
        observed.push(decision);
        observe(decision);
      },
    },
  );
  const hook = (
    event:
      | "PreToolUse"
      | "PostToolUse"
      | "PostToolUseFailure"
      | "PermissionDenied",
    tool: string,
    input: Record<string, unknown>,
    id: string,
    reason = "Looks risky",
  ) => {
    const callback = options.hooks?.[event]?.[0]?.hooks[0];
    if (callback === undefined) throw new Error(`${event} hook is required`);
    return callback(
      {
        hook_event_name: event,
        tool_name: tool,
        tool_input: input,
        tool_use_id: id,
        cwd: "/workspace",
        ...(event === "PermissionDenied" ? { reason } : {}),
      } as never,
      id,
      { signal: new AbortController().signal },
    );
  };
  const ask = (tool: string, input: Record<string, unknown>, id: string) => {
    const canUseTool = options.canUseTool;
    if (canUseTool === undefined) throw new Error("canUseTool is required");
    return canUseTool(tool, input, {
      requestId: `request-${id}`,
      signal: new AbortController().signal,
      toolUseID: id,
    } as Parameters<typeof canUseTool>[2]);
  };
  return { observed, hook, ask, ledger };
}

const summary = (list: ObservedToolDecision[]) =>
  list.map((d) => [d.toolUseId, d.tool, d.decision, d.basis]);

describe("the arguments a tool decision is reported with", () => {
  const pat = fakeSecret("github-pat");
  const input = { command: `echo ${pat}`, api_key: "x", count: 3 };
  const redacted = {
    command: "echo [REDACTED]",
    api_key: "[REDACTED]",
    count: 3,
  };

  test("are the same where there is no time to check them at once, and the call does not wait for them", async () => {
    expect(checkedToolInput(input)).toEqual(redacted);
    const { observed, hook } = rig(configOf({ trustedTools: [OPEN] }));
    await whileChecksFail(async () => {
      await hook("PreToolUse", OPEN, input, "toolu_1");
      await hook("PostToolUse", OPEN, input, "toolu_1");
      expect(summary(observed)).toEqual([
        ["toolu_1", OPEN, "allow", "trusted_tool"],
      ]);
      expect(observed[0]?.input).toBeInstanceOf(Promise);
      expect(await observed[0]?.input).toEqual(redacted);
    });
  });

  test("are left out where they could not be checked, in time or at all", async () => {
    const answersAfter = (ms: number, failed: boolean): SearchThread => ({
      run: async ({ queries }) => {
        await Bun.sleep(ms);
        return failed
          ? { unanswered: "timeout" }
          : { answer: { found: queries.map(() => []) } };
      },
    });
    await whileChecksFail(async () => {
      const given = [
        checkedToolInput(input, { thread: answersAfter(0, true) }),
        checkedToolInput(input, { thread: answersAfter(50, false), waitMs: 1 }),
      ];
      for (const one of given) expect(one).toBeInstanceOf(Promise);
      expect(await Promise.all(given)).toEqual([undefined, undefined]);
    });
    const tooLong = "a ".repeat(17 * 1024 * 1024);
    expect(checkedToolInput({ command: tooLong })).toBeUndefined();
  });
});

describe("tool decisions the adapter reports", () => {
  test("a tool outside the allowlist is reported denied from either gate", async () => {
    const { observed, hook, ask } = rig(configOf());
    await ask("WebFetch", { url: "https://example.invalid" }, "toolu_1");
    await hook("PreToolUse", "WebFetch", {}, "toolu_2");
    expect(summary(observed)).toEqual([
      ["toolu_1", "WebFetch", "deny", "not_permitted"],
      ["toolu_2", "WebFetch", "deny", "not_permitted"],
    ]);
  });

  test("a refusal from the host's precheck or a checkpoint lease is a hook deny", async () => {
    const ledger = new TurnLedger("s1");
    const { observed, hook } = rig(
      configOf(),
      {
        onPermission: async () => ({ behavior: "allow" }),
        precheckTool: async (_tool, input) =>
          input.source_ref === "orphan" ? "unrelated_history" : null,
      },
      undefined,
      ledger,
    );
    await hook("PreToolUse", "Read", { source_ref: "orphan" }, "toolu_1");
    await hook("PreToolUse", "Read", { source_ref: "main" }, "toolu_2");
    await hook("PostToolUse", "Read", { source_ref: "main" }, "toolu_2");
    const grant = ledger.leaseCheckpoint();
    await hook("PreToolUse", "Read", {}, "toolu_3");
    grant.lease?.release();
    expect(summary(observed)).toEqual([
      ["toolu_1", "Read", "deny", "hook_deny"],
      ["toolu_2", "Read", "unknown", "engine_internal"],
      ["toolu_3", "Read", "deny", "hook_deny"],
    ]);
  });

  test("a trusted tool is credited when it ran, not when the adapter let it pass", async () => {
    const { observed, hook } = rig(configOf({ trustedTools: [OPEN] }));
    await hook("PreToolUse", OPEN, { branch: "x" }, "toolu_1");
    expect(observed).toEqual([]);
    await hook("PostToolUse", OPEN, { branch: "x" }, "toolu_1");
    expect(summary(observed)).toEqual([
      ["toolu_1", OPEN, "allow", "trusted_tool"],
    ]);
  });

  test("an unattended mode is credited at the end, and a refusal by the engine is no judgment of ours", async () => {
    const { observed, hook } = rig(
      configOf({ permissionMode: "bypassPermissions" }),
    );
    await hook("PreToolUse", "Bash", { command: "ls" }, "toolu_1");
    await hook("PostToolUse", "Bash", { command: "ls" }, "toolu_1");
    await hook("PreToolUse", "Bash", { command: "rm x" }, "toolu_2");
    await hook("PermissionDenied", "Bash", { command: "rm x" }, "toolu_2");
    await hook("PostToolUse", "Bash", { command: "ls" }, "toolu_1");
    expect(summary(observed)).toEqual([
      ["toolu_1", "Bash", "allow", "permission_mode"],
    ]);
  });

  test("a call auto mode blocks is recorded as refused with nobody asked, and the same call made again as allowed once it ran", async () => {
    const { observed, hook } = rig(
      { ...configOf({ permissionMode: "auto" }), classifierApproval: true },
      {
        onPermission: async () => {
          throw new Error("nobody is to be asked");
        },
      },
    );
    const call = ["Bash", { command: "npm publish" }] as const;
    await hook("PreToolUse", ...call, "toolu_1");
    expect(await hook("PermissionDenied", ...call, "toolu_1")).toEqual({});
    expect(await hook("PreToolUse", ...call, "toolu_2")).toEqual({});
    await hook("PostToolUse", ...call, "toolu_2");
    expect(summary(observed)).toEqual([
      ["toolu_1", "Bash", "deny", "hook_deny"],
      ["toolu_2", "Bash", "allow", "permission_mode"],
    ]);
  });

  test("a call auto mode blocks while a person's denial of the same call stands is recorded once, with nobody asked again", async () => {
    const asked: string[] = [];
    const { observed, hook } = rig(
      { ...configOf({ permissionMode: "auto" }), classifierApproval: true },
      {
        onPermission: async (request) => {
          asked.push(request.toolUseId);
          return { behavior: "deny", message: "Denied.", byPeople: true };
        },
      },
    );
    const call = ["Bash", { command: "npm publish" }] as const;
    await hook("PreToolUse", ...call, "toolu_1");
    await hook("PreToolUse", ...call, "toolu_2");
    await hook(
      "PermissionDenied",
      ...call,
      "toolu_1",
      "Classifier unavailable",
    );
    await hook("PermissionDenied", ...call, "toolu_2");
    expect(asked).toEqual(["toolu_1"]);
    expect(summary(observed)).toEqual([
      ["toolu_2", "Bash", "deny", "hook_deny"],
    ]);
  });

  test("only a call auto mode's check blocked is marked so: not the platform's own refusal, one with no verdict, or one a person answers", async () => {
    const { observed, hook, ask } = rig(
      { ...configOf({ permissionMode: "auto" }), classifierApproval: true },
      {
        onPermission: async () => ({
          behavior: "deny",
          message: "Denied.",
          byPeople: true,
        }),
        precheckTool: async (tool) => (tool === "Read" ? "not here" : null),
      },
    );
    const publish = ["Bash", { command: "npm publish" }] as const;
    const install = ["Bash", { command: "npm install" }] as const;
    await hook("PreToolUse", ...publish, "toolu_1");
    await hook("PermissionDenied", ...publish, "toolu_1");
    await hook("PreToolUse", "Read", {}, "toolu_2");
    await hook("PreToolUse", "WebFetch", {}, "toolu_3");
    await hook("PreToolUse", ...install, "toolu_4");
    const unjudged = "Classifier unavailable";
    await hook("PermissionDenied", ...install, "toolu_4", unjudged);
    // A person denied that call: made again, it is refused before the check.
    await hook("PreToolUse", ...install, "toolu_5");
    await hook("PreToolUse", ...publish, "toolu_6");
    await ask(...publish, "toolu_6");
    expect(observed.map((d) => [d.toolUseId, d.classifierBlocked])).toEqual([
      ["toolu_1", true],
      ["toolu_2", undefined],
      ["toolu_3", undefined],
      ["toolu_5", undefined],
    ]);
  });

  test("a call a person's allow went to that auto mode's check blocks anyway is marked once, with nobody asked again", async () => {
    const asked: string[] = [];
    const { observed, hook } = rig(
      { ...configOf({ permissionMode: "auto" }), classifierApproval: true },
      {
        onPermission: async (request) => {
          asked.push(request.toolUseId);
          return {
            behavior: "allow",
            approval: { localId: "local-1", inputHash: "a".repeat(64) },
          };
        },
      },
    );
    const call = ["Bash", { command: "npm publish" }] as const;
    const unjudged = "Classifier unavailable";
    await hook("PreToolUse", ...call, "toolu_1");
    await hook("PermissionDenied", ...call, "toolu_1", unjudged);
    // The allow is handed to this call.
    expect(await hook("PreToolUse", ...call, "toolu_2")).toMatchObject({
      hookSpecificOutput: { permissionDecision: "ask" },
    });
    await hook("PermissionDenied", ...call, "toolu_2");
    expect(asked).toEqual(["toolu_1"]);
    // Nor is anybody when the check gives no verdict on such a call.
    await hook("PermissionDenied", ...call, "toolu_3", unjudged);
    await hook("PreToolUse", ...call, "toolu_4");
    await hook("PermissionDenied", ...call, "toolu_4", unjudged);
    expect(asked).toEqual(["toolu_1", "toolu_3"]);
    expect(observed.map((d) => [d.toolUseId, d.classifierBlocked])).toEqual([
      ["toolu_2", true],
    ]);
  });

  test("a call a person is asked about is left to the approval report, not credited to the engine", async () => {
    const { observed, hook, ask } = rig(configOf());
    await hook("PreToolUse", "Bash", { command: "ls" }, "toolu_1");
    await ask("Bash", { command: "ls" }, "toolu_1");
    await hook("PostToolUse", "Bash", { command: "ls" }, "toolu_1");
    expect(observed).toEqual([]);
  });

  test("a trusted tool a same-name ask rule sends to a person is left to the approval report", async () => {
    const { observed, hook, ask } = rig(configOf({ trustedTools: [OPEN] }));
    await hook("PreToolUse", OPEN, { branch: "x" }, "toolu_1");
    await ask(OPEN, { branch: "x" }, "toolu_1");
    await hook("PostToolUse", OPEN, { branch: "x" }, "toolu_1");
    expect(observed).toEqual([]);
  });

  test("a call that never passed the gate is not credited by a stray result", async () => {
    const { observed, hook } = rig(configOf());
    await hook("PostToolUse", "Bash", { command: "ls" }, "toolu_ghost");
    expect(observed).toEqual([]);
  });

  test("the input the observer gets is redacted, never the raw secret", async () => {
    const secret = fakeSecret("anthropic-api-key");
    const command = `curl -H "x-api-key: ${secret}" https://example.invalid`;
    const { observed, hook, ask } = rig(configOf());
    await ask("WebFetch", { command }, "toolu_1");
    await hook("PreToolUse", "Bash", { command }, "toolu_2");
    await hook("PostToolUse", "Bash", { command }, "toolu_2");
    expect(observed).toHaveLength(2);
    expect(JSON.stringify(observed).includes(secret)).toBe(false);
  });

  test("an observer that throws changes no answer", async () => {
    const { hook, ask } = rig(
      configOf({ trustedTools: [OPEN] }),
      undefined,
      () => {
        throw new Error("sink down");
      },
    );
    expect(await ask("WebFetch", {}, "toolu_1")).toMatchObject({
      behavior: "deny",
    });
    expect(await hook("PreToolUse", OPEN, {}, "toolu_2")).toEqual({});
    expect(await hook("PostToolUse", OPEN, {}, "toolu_2")).toEqual({});
  });

  test("an adapter built with no observer behaves as before", async () => {
    const options = buildSdkOptions(configOf(), {
      onPermission: async () => ({ behavior: "allow" }),
    });
    expect(options.canUseTool).toBeDefined();
  });
});

describe("an approver's note", () => {
  const NOTE = "Only touch the test fixtures";
  const noted = () =>
    rig(configOf(), {
      onPermission: async (request) =>
        request.toolUseId === "toolu_noted"
          ? { behavior: "allow", note: NOTE }
          : { behavior: "allow" },
    });

  test("reaches the model with the approved call's result, once, framed as the approver's", async () => {
    const { hook, ask } = noted();
    const decision = await ask("Bash", { command: "ls" }, "toolu_noted");
    expect(decision).not.toHaveProperty("note");
    expect(await hook("PostToolUse", "Bash", {}, "toolu_other")).toEqual({});
    const delivered = await hook("PostToolUse", "Bash", {}, "toolu_noted");
    expect(delivered).toEqual({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: expect.stringContaining(NOTE),
      },
    });
    expect(JSON.stringify(delivered)).toContain("approved");
    expect(await hook("PostToolUse", "Bash", {}, "toolu_noted")).toEqual({});
  });

  test("stands before what the host has for the model, which waits while a tool call ends the turn", async () => {
    const waiting = ["the first", "the second"];
    let over = true;
    const { hook, ask } = rig(configOf(), {
      onPermission: async () => ({ behavior: "allow", note: NOTE }),
      takeNotes: () => waiting.splice(0),
      endsTurn: () => over,
    });
    expect(await hook("PostToolUse", "Bash", {}, "toolu_1")).toEqual({
      continue: false,
    });
    over = false;
    await ask("Bash", { command: "ls" }, "toolu_2");
    expect(await hook("PostToolUse", "Bash", {}, "toolu_2")).toEqual({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: expect.stringMatching(
          new RegExp(`${NOTE}[^]*\n\nthe first\n\nthe second$`),
        ),
      },
    });
    expect(await hook("PostToolUse", "Bash", {}, "toolu_3")).toEqual({});
  });

  test("reaches the model when the approved call fails", async () => {
    const { hook, ask } = noted();
    await ask("Bash", { command: "ls" }, "toolu_noted");
    expect(await hook("PostToolUseFailure", "Bash", {}, "toolu_noted")).toEqual(
      {
        hookSpecificOutput: {
          hookEventName: "PostToolUseFailure",
          additionalContext: expect.stringContaining(NOTE),
        },
      },
    );
  });

  test("tells the run whether each note was delivered, and a refused call's was not", async () => {
    const settled: [string, boolean][] = [];
    const { hook, ask } = rig(configOf(), {
      onPermission: async () => ({ behavior: "allow", note: NOTE }),
      noteSettled: (id, delivered) => settled.push([id, delivered]),
    });
    await ask("Bash", { command: "ls" }, "toolu_ran");
    await ask("Bash", { command: "ls" }, "toolu_refused");
    await hook("PostToolUse", "Bash", {}, "toolu_ran");
    expect(await hook("PermissionDenied", "Bash", {}, "toolu_refused")).toEqual(
      {},
    );
    expect(
      await hook("PostToolUseFailure", "Bash", {}, "toolu_refused"),
    ).toEqual({});
    expect(settled).toEqual([
      ["toolu_ran", true],
      ["toolu_refused", false],
    ]);
  });
});
