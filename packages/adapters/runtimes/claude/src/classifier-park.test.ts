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
  ledger = new TurnLedger("s1"),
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
    ledger,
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

  test("the host refusing it leaves the call refused for the turn: made again, or beside the one it judges, the call never reaches auto mode", async () => {
    const { ask, hook } = gates(
      { classifierApproval: true, refusedCallAllows: CARRIED_CALLS },
      async () => ({ behavior: "deny", message: "no allow is left" }),
    );

    expect(await hook("PreToolUse", "toolu_1")).toEqual(asksInstead);
    expect(await hook("PreToolUse", "toolu_beside")).toEqual(refuses);
    expect((await ask("toolu_1"))?.behavior).toBe("deny");
    expect(await hook("PreToolUse", "toolu_again")).toEqual(refuses);
  });

  test("two such calls held at one admission guard: the host is asked about one, and the other is refused", async () => {
    const ledger = new TurnLedger("s1");
    const { hook } = gates(
      { classifierApproval: true, refusedCallAllows: CARRIED_CALLS },
      async () => ({ behavior: "allow" }),
      ledger,
    );
    let open = () => {};
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    ledger.holdAdmission(() => opened);
    const both = [hook("PreToolUse", "toolu_1"), hook("PreToolUse", "toolu_2")];
    await Bun.sleep(5);
    open();
    expect(await Promise.all(both)).toEqual([asksInstead, refuses]);
  });

  test("the engine refusing its call before the host is asked leaves the call refused too", async () => {
    const { hook } = gates(
      { classifierApproval: true, refusedCallAllows: CARRIED_CALLS },
      async () => ({ behavior: "allow" }),
    );
    expect(await hook("PreToolUse", "toolu_1")).toEqual(asksInstead);
    expect(await hook("PermissionDenied", "toolu_1")).toEqual({});
    expect(await hook("PreToolUse", "toolu_2")).toEqual(refuses);
  });

  test("refused by the host, the call is run by a new allow a person gives in a later turn", async () => {
    const ledger = new TurnLedger("s1");
    const approval = { localId: "local", inputHash: "a".repeat(64) };
    const { ask, hook } = gates(
      { classifierApproval: true, refusedCallAllows: CARRIED_CALLS },
      async (request) =>
        request.refusedBefore === true
          ? { behavior: "deny", message: "no allow is left" }
          : { behavior: "allow", approval },
      ledger,
    );
    await hook("PreToolUse", "toolu_1");
    await ask("toolu_1");
    expect(await hook("PreToolUse", "toolu_2")).toEqual(refuses);

    ledger.observe({ type: "result", session_id: "s1" });
    expect(await hook("PreToolUse", "toolu_3")).toEqual({});
    await hook("PermissionDenied", "toolu_3");
    expect(await hook("PreToolUse", "toolu_4")).toEqual(asksInstead);
    expect((await ask("toolu_4"))?.behavior).toBe("allow");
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
