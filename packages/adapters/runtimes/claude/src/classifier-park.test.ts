import { describe, expect, test } from "bun:test";
import { approvalInputHash, type CarriedAnswers } from "@werft-ai/runtime-core";
import { allowedNote, blockedNote, TELL_PLAINLY } from "./classifier-grants.ts";
import type { ClaudeRuntimeConfig } from "./config.ts";
import type { PermissionDecision, PermissionRequest } from "./driver.ts";
import { buildSdkOptions } from "./runtime.ts";
import { TurnLedger } from "./turn-ledger.ts";

const INPUT = { command: "npm publish" };
const OFFERED = [{ toolName: "Bash", ruleContent: "npm publish" }];
const inputHash = approvalInputHash("Bash", INPUT);
const CARRIED_CALLS = [{ inputHash, folder: "." }];
const REFUSED_CALLS = [{ inputHash }];

/** The gates of a run whose first input brought `refusedCallAllows` and `refusedCalls`. */
function gates(
  {
    refusedCallAllows = [],
    refusedCalls = [],
    ...extra
  }: Partial<Omit<ClaudeRuntimeConfig, "mode" | "resume">> & CarriedAnswers,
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
  ledger.carryAnswers?.({ refusedCallAllows, refusedCalls });
  const hook = (
    event: "PreToolUse" | "PermissionDenied",
    id: string,
    signal = new AbortController().signal,
    extra: object = {},
  ) => {
    const callback = options.hooks?.[event]?.[0]?.hooks[0];
    if (callback === undefined) throw new Error(`${event} hook is required`);
    return callback(
      {
        hook_event_name: event,
        tool_name: "Bash",
        tool_input: INPUT,
        tool_use_id: id,
        cwd: "/workspace",
        reason: "Classifier unavailable",
        ...extra,
      } as never,
      id,
      { signal },
    );
  };
  const ask = (
    id: string,
    reason: object = {},
    tool = "Bash",
    input: Record<string, unknown> = INPUT,
  ) => {
    const canUseTool = options.canUseTool;
    if (canUseTool === undefined) throw new Error("canUseTool is required");
    return canUseTool(tool, input, {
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
      ...reason,
    } as Parameters<typeof canUseTool>[2]);
  };
  /** What the model is told with the results of these calls. */
  const batch = (...ids: string[]) => {
    const callback = options.hooks?.PostToolBatch?.[0]?.hooks[0];
    if (callback === undefined) throw new Error("PostToolBatch is required");
    return callback(
      {
        hook_event_name: "PostToolBatch",
        tool_calls: ids.map((id) => ({
          tool_name: "Bash",
          tool_use_id: id,
          tool_input: INPUT,
        })),
      } as never,
      undefined,
      { signal: new AbortController().signal },
    );
  };
  return { ask, batch, hook };
}

const asksInstead = {
  hookSpecificOutput: expect.objectContaining({ permissionDecision: "ask" }),
};
const refuses = {
  hookSpecificOutput: expect.objectContaining({ permissionDecision: "deny" }),
};

/** Ends the turn, or the engine's own answer when nothing was sent. */
const result = { type: "result", session_id: "s1" };

describe("answers an input brings for its own turn", () => {
  const classifierApproval = true;
  const denies = async (): Promise<PermissionDecision> => ({
    behavior: "deny",
    message: "no allow is left",
  });

  test("two parked turns carried on by one run: the second's allow is not gone with the first turn, and voided it leaves the call refused", async () => {
    const ledger = new TurnLedger("s1");
    const { ask, hook } = gates({ classifierApproval }, denies, ledger);
    // The first turn's own answers are about another call.
    ledger.carryAnswers?.({
      refusedCallAllows: [{ inputHash: "b".repeat(64), folder: "." }],
    });
    ledger.observe(result);
    ledger.carryAnswers?.({ refusedCallAllows: CARRIED_CALLS });

    expect(await hook("PreToolUse", "toolu_1")).toEqual(asksInstead);
    expect((await ask("toolu_1"))?.behavior).toBe("deny");
    expect(await hook("PreToolUse", "toolu_2")).toEqual(refuses);
    ledger.observe(result);
    // What the engine begins on its own after it is nobody's new word.
    expect(await hook("PreToolUse", "toolu_3")).toEqual(refuses);
    ledger.observe(result);
    ledger.carryAnswers?.({});
    expect(await hook("PreToolUse", "toolu_4")).toEqual({});
  });

  test("a call denied or left unanswered is refused with nobody asked, past the turn and in what the engine answers on its own, until an input brings none", async () => {
    const ledger = new TurnLedger("s1");
    const { hook } = gates(
      { classifierApproval, refusedCalls: REFUSED_CALLS },
      async () => {
        throw new Error("nobody is to be asked");
      },
      ledger,
    );
    expect(await hook("PreToolUse", "toolu_1")).toEqual(refuses);
    expect(await hook("PermissionDenied", "toolu_1")).toEqual({});
    ledger.observe(result);
    // A wakeup or a background task's end begins an answer.
    ledger.observe({ type: "assistant", session_id: "s1" });
    expect(await hook("PreToolUse", "toolu_2")).toEqual(refuses);
    ledger.observe(result);
    ledger.carryAnswers?.({ refusedCalls: REFUSED_CALLS });
    expect(await hook("PreToolUse", "toolu_3")).toEqual(refuses);
    ledger.observe(result);
    ledger.carryAnswers?.({});
    expect(await hook("PreToolUse", "toolu_4")).toEqual({});
  });

  test("a denial counts over an allow for the same call", async () => {
    const { hook } = gates(
      {
        classifierApproval,
        refusedCallAllows: CARRIED_CALLS,
        refusedCalls: REFUSED_CALLS,
      },
      async () => ({ behavior: "allow" }),
    );
    expect(await hook("PreToolUse", "toolu_1")).toEqual(refuses);
  });

  test("outlive an answer the engine was giving on its own as the input came, which ends only what was answered in it", async () => {
    for (const [answers, stands] of [
      [{ refusedCallAllows: CARRIED_CALLS }, asksInstead],
      [{ refusedCalls: REFUSED_CALLS }, refuses],
    ] as const) {
      const ledger = new TurnLedger("s1");
      const { hook } = gates({ classifierApproval }, denies, ledger);
      ledger.observe({ type: "assistant", session_id: "s1" });
      ledger.queued("input");
      ledger.carryAnswers?.(answers);
      ledger.observe(result);
      expect(await hook("PreToolUse", "toolu_1")).toEqual(stands);
    }
    const ledger = new TurnLedger("s1");
    const { hook } = gates({ classifierApproval }, denies, ledger);
    ledger.observe({ type: "assistant", session_id: "s1" });
    await hook("PermissionDenied", "toolu_1");
    expect(await hook("PreToolUse", "toolu_2")).toEqual(refuses);
    ledger.observe(result);
    expect(await hook("PreToolUse", "toolu_3")).toEqual({});
  });

  test("a voided allow stays refused past such an answer too", async () => {
    const ledger = new TurnLedger("s1");
    const { ask, hook } = gates({ classifierApproval }, denies, ledger);
    ledger.observe({ type: "assistant", session_id: "s1" });
    ledger.queued("input");
    ledger.carryAnswers?.({ refusedCallAllows: CARRIED_CALLS });
    await hook("PreToolUse", "toolu_1");
    await ask("toolu_1");
    ledger.observe(result);
    expect(await hook("PreToolUse", "toolu_2")).toEqual(refuses);
  });
});

describe("a subagent's call that waits on a person", () => {
  test("keeps the run from parking while it waits, refused or held; the main thread's does not", async () => {
    const parkable: boolean[] = [];
    const ledger = new TurnLedger("s1");
    const { ask, hook } = gates(
      { classifierApproval: true },
      async () => {
        parkable.push(ledger.parkable().ok);
        return { behavior: "allow" };
      },
      ledger,
    );
    await hook("PermissionDenied", "toolu_1");
    await hook("PermissionDenied", "toolu_2", undefined, { agent_id: "a1" });
    await ask("toolu_3");
    await ask("toolu_4", { agentID: "a1" });
    expect(parkable).toEqual([true, false, true, false]);
    expect(ledger.parkable().ok).toBe(true);
  });
});

describe("the call auto mode hands to a person at its denial limit", () => {
  const LIMIT = {
    decisionReasonType: "classifier",
    decisionReason: "Looks risky",
  };

  test("is put to them as refused, with the engine's reason; any other held ask is not", async () => {
    const asked: PermissionRequest[] = [];
    const onPermission = async (request: PermissionRequest) => {
      asked.push(request);
      return { behavior: "allow" as const };
    };
    const { ask } = gates({ classifierApproval: true }, onPermission);
    await ask("toolu_1", LIMIT);
    await ask("toolu_2", { decisionReasonType: "safetyCheck" });
    // A server that takes no mark is sent none.
    await gates({}, onPermission).ask("toolu_3", LIMIT);
    expect(asked.map((request) => [request.held, request.classifier])).toEqual([
      [true, { verdict: "blocked", reason: "Looks risky" }],
      [true, undefined],
      [true, undefined],
    ]);
  });

  test("denied or left unanswered, the same call is refused for the turn; allowed, or set aside for a park, it is not", async () => {
    for (const [decision, stands] of [
      [{ behavior: "deny", message: "no" }, refuses],
      [{ behavior: "deny", message: "parked", interrupt: true }, {}],
      [{ behavior: "allow" }, {}],
    ] as const) {
      const { ask, hook } = gates(
        { classifierApproval: true },
        async () => decision,
      );
      await hook("PreToolUse", "toolu_1");
      await ask("toolu_1", LIMIT);
      expect(await hook("PreToolUse", "toolu_2")).toEqual(stands);
    }
  });
});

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
    ledger.carryAnswers?.({});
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

describe("an allow is for the folder the person was shown", () => {
  const approval = { localId: "local", inputHash: "a".repeat(64) };
  test.each([
    ["of the same turn", undefined],
    ["carried from a parked turn", CARRIED_CALLS],
    ["carried with no folder said", [{ inputHash }]],
    [
      "carried for a place outside the workspace",
      [{ inputHash, folder: null }],
    ],
  ])(
    "%s: made in another folder, the call waits on a person who is shown that one, and their allow runs it there",
    async (_how, refusedCallAllows) => {
      const asked: PermissionRequest[] = [];
      const { ask, hook } = gates(
        {
          classifierApproval: true,
          ...(refusedCallAllows === undefined ? {} : { refusedCallAllows }),
        },
        async (request) => {
          asked.push(request);
          return { behavior: "allow", approval };
        },
      );
      if (refusedCallAllows === undefined) {
        await hook("PermissionDenied", "toolu_first");
        asked.length = 0;
      }
      const there = { cwd: "/workspace/other" };
      expect(await hook("PreToolUse", "toolu_1", undefined, there)).toEqual(
        asksInstead,
      );
      expect((await ask("toolu_1"))?.behavior).toBe("allow");
      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatchObject({
        folder: "other",
        classifier: {
          verdict: "blocked",
          reason:
            "Auto mode refused this call before. The allow a person gave it then was not for this folder.",
        },
        held: true,
      });
      // Only the host's own allow would answer an ask marked so.
      expect(asked[0]?.refusedBefore).toBeUndefined();
      expect(asked[0]?.suggestedRules).toBeUndefined();
    },
  );

  test("denied there, the call is refused in both folders", async () => {
    const { ask, hook } = gates(
      { classifierApproval: true, refusedCallAllows: CARRIED_CALLS },
      async () => ({ behavior: "deny", message: "no", byPeople: true }),
    );
    await hook("PreToolUse", "toolu_1", undefined, { cwd: "/workspace/other" });
    expect((await ask("toolu_1"))?.behavior).toBe("deny");
    expect(await hook("PreToolUse", "toolu_2")).toEqual(refuses);
  });

  test("in the same folder the person is not asked again, and it runs once", async () => {
    const asked: string[] = [];
    const { ask, hook } = gates({ classifierApproval: true }, async (one) => {
      asked.push(one.toolUseId);
      return { behavior: "allow", approval };
    });
    const there = { cwd: "/workspace/other" };
    await hook("PermissionDenied", "toolu_1", undefined, there);
    expect(await hook("PreToolUse", "toolu_2", undefined, there)).toEqual(
      asksInstead,
    );
    expect((await ask("toolu_2"))?.behavior).toBe("allow");
    expect(asked).toEqual(["toolu_1"]);
    expect(await hook("PreToolUse", "toolu_3", undefined, there)).toEqual({});
  });

  test("a call no folder changes keeps its allow wherever it is made", async () => {
    const asked: string[] = [];
    const { ask, hook } = gates(
      { classifierApproval: true, tools: ["Read"] },
      async (one) => {
        asked.push(one.toolUseId);
        return { behavior: "allow", approval };
      },
    );
    const read = {
      tool_name: "Read",
      tool_input: { file_path: "/etc/hosts" },
    };
    await hook("PermissionDenied", "toolu_1", undefined, read);
    expect(
      await hook("PreToolUse", "toolu_2", undefined, {
        ...read,
        cwd: "/workspace/other",
      }),
    ).toEqual(asksInstead);
    expect((await ask("toolu_2", {}, "Read", read.tool_input))?.behavior).toBe(
      "allow",
    );
    expect(asked).toEqual(["toolu_1"]);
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

  const STANDS = `It was not run, and the same call stays refused until a person sends a new message. Do not make it again: if you still need it, tell them why and ask. ${TELL_PLAINLY}`;
  const DENIED = "The user denied this request without giving a reason.";
  const LATE = "No answer arrived within 300s";
  const byPeople = (message: string) => async () => ({
    behavior: "deny" as const,
    message,
    byPeople: true as const,
  });

  test.each([
    ["denied", DENIED],
    ["left unanswered", LATE],
  ])(
    "%s, the model is told so beside auto mode's refusal, and again when it repeats the call",
    async (_, said) => {
      const { batch, hook } = gates(
        { classifierApproval: true },
        byPeople(said),
      );
      await hook("PermissionDenied", "toolu_1");
      expect(await batch("toolu_other")).toEqual({});
      expect(await batch("toolu_1")).toEqual({
        hookSpecificOutput: {
          hookEventName: "PostToolBatch",
          additionalContext: `A person was asked about Bash (toolu_1) after auto mode refused it. ${said} ${STANDS}`,
        },
      });
      expect(await batch("toolu_1")).toEqual({});
      expect(await hook("PreToolUse", "toolu_2")).toEqual({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: `${said} ${STANDS}`,
        },
      });
    },
  );

  test("the calls auto mode blocked in a batch are told once, with how to speak of them; nobody is asked, and a batch without one is told nothing", async () => {
    const { batch, hook } = gates({ classifierApproval: true }, async () => {
      throw new Error("nobody is to be asked");
    });
    for (const id of ["toolu_1", "toolu_2"]) {
      await hook("PermissionDenied", id, undefined, {
        reason: "[Destructive] It publishes a package",
      });
    }
    expect(await batch("toolu_other")).toEqual({});
    expect(await batch("toolu_1", "toolu_other", "toolu_2")).toEqual({
      hookSpecificOutput: {
        hookEventName: "PostToolBatch",
        additionalContext: `Auto mode refused Bash (toolu_1), Bash (toolu_2). None of that ran. Look for another safe way to do what the user asked, and do not work around the refusal. ${TELL_PLAINLY}`,
      },
    });
    expect(await batch("toolu_1", "toolu_2")).toEqual({});
  });

  test("one allowed and one denied in the same batch are each told", async () => {
    const approval = { localId: "local", inputHash: "a".repeat(64) };
    const { batch, hook } = gates(
      { classifierApproval: true },
      async (request) =>
        request.toolUseId === "toolu_1"
          ? { behavior: "allow", approval }
          : byPeople(DENIED)(),
    );
    await hook("PermissionDenied", "toolu_1");
    await hook("PermissionDenied", "toolu_2", undefined, {
      tool_input: { command: "npm unpublish" },
    });
    expect(await batch("toolu_1", "toolu_2")).toEqual({
      hookSpecificOutput: {
        hookEventName: "PostToolBatch",
        additionalContext: `${allowedNote([{ tool_name: "Bash", tool_use_id: "toolu_1" }])}\n\nA person was asked about Bash (toolu_2) after auto mode refused it. ${DENIED} ${STANDS}`,
      },
    });
  });

  test("denied at the denial limit, the held call's own refusal says it, and the engine is given nothing else", async () => {
    const { ask, hook } = gates({ classifierApproval: true }, byPeople(DENIED));
    const limit = { decisionReasonType: "classifier" };
    expect(await ask("toolu_1", limit)).toEqual({
      behavior: "deny",
      message: `${DENIED} ${STANDS}`,
      toolUseID: "toolu_1",
    });
    expect(await hook("PreToolUse", "toolu_2")).toEqual(refuses);
    // An ordinary card's denial is no such refusal.
    const ordinary = gates({ classifierApproval: true }, byPeople(DENIED));
    expect(await ordinary.ask("toolu_1")).toEqual({
      behavior: "deny",
      message: DENIED,
      toolUseID: "toolu_1",
    });
    expect(await ordinary.hook("PreToolUse", "toolu_2")).toEqual({});
  });

  test.each([
    ["the main thread", {}],
    ["a subagent", { agent_id: "a1" }],
  ])(
    "asked by %s, is of that tool and input; another input or tool is judged as any",
    async (_, asker) => {
      const asked: string[] = [];
      const { hook } = gates(
        { classifierApproval: true, tools: ["Bash", "Monitor"] },
        async (request) => {
          asked.push(request.toolUseId);
          return byPeople(DENIED)();
        },
      );
      await hook("PermissionDenied", "toolu_1", undefined, asker);
      const made = (extra: object) =>
        hook("PreToolUse", crypto.randomUUID(), undefined, extra);
      for (const agent of [{}, { agent_id: "a1" }, { agent_id: "a2" }]) {
        expect(await made(agent)).toEqual(refuses);
        // One that was under way already asks nobody again.
        await hook("PermissionDenied", "toolu_2", undefined, agent);
      }
      expect(asked).toEqual(["toolu_1"]);
      expect(
        await made({ ...asker, tool_input: { command: "npm publish ." } }),
      ).toEqual({});
      expect(await made({ ...asker, tool_name: "Monitor" })).toEqual({});
    },
  );

  test("and an allow of the same call, asked about side by side: the later word counts", async () => {
    const approval = { localId: "local", inputHash: "a".repeat(64) };
    const answers = new Map<string, (decision: PermissionDecision) => void>();
    const answer = async (id: string, decision: PermissionDecision) => {
      answers.get(id)?.(decision);
      await Bun.sleep(1);
    };
    const both = () => {
      const run = gates(
        { classifierApproval: true },
        (request) =>
          new Promise((resolve) => answers.set(request.toolUseId, resolve)),
      );
      void run.hook("PermissionDenied", "main");
      void run.hook("PermissionDenied", "sub", undefined, { agent_id: "a1" });
      const made = (extra: object) =>
        run.hook("PreToolUse", crypto.randomUUID(), undefined, extra);
      return { ...run, made };
    };
    const allow = { behavior: "allow", approval } as const;
    const deny = await byPeople(DENIED)();

    const allowedLast = both();
    await answer("main", deny);
    await answer("sub", allow);
    expect(await allowedLast.made({})).toEqual(refuses);
    expect(await allowedLast.made({ agent_id: "a1" })).toEqual(asksInstead);
    expect(await allowedLast.made({ agent_id: "a1" })).toEqual(refuses);

    const deniedLast = both();
    await answer("sub", allow);
    await answer("main", deny);
    expect(await deniedLast.made({ agent_id: "a1" })).toEqual(refuses);
    expect(await deniedLast.made({})).toEqual(refuses);
  });

  test("is lifted by a person's allow alone", async () => {
    const { ask, hook } = gates(
      { classifierApproval: true },
      async (request) =>
        request.classifier === undefined
          ? { behavior: "allow" }
          : byPeople(DENIED)(),
    );
    await hook("PermissionDenied", "toolu_1");
    const sub = { agent_id: "a1" };
    expect(await hook("PreToolUse", "toolu_2", undefined, sub)).toEqual(
      refuses,
    );
    // An allow that is not the answer to a refused call lifts nothing.
    await ask("toolu_3", { agentID: "a1" });
    expect(await hook("PreToolUse", "toolu_4", undefined, sub)).toEqual(
      refuses,
    );
  });

  test("stands past its turn: through what the engine begins on its own and an input nobody new wrote, until one that brings none", async () => {
    const ledger = new TurnLedger("s1");
    const { hook } = gates(
      { classifierApproval: true },
      byPeople(LATE),
      ledger,
    );
    await hook("PermissionDenied", "toolu_1");
    ledger.observe(result);
    expect(await hook("PreToolUse", "toolu_2")).toEqual(refuses);
    // Another call's: what the run holds itself stands beside it.
    ledger.carryAnswers?.({ refusedCalls: [{ inputHash: "b".repeat(64) }] });
    expect(await hook("PreToolUse", "toolu_3")).toEqual(refuses);
    ledger.observe(result);
    ledger.carryAnswers?.({});
    expect(await hook("PreToolUse", "toolu_4")).toEqual({});
  });

  test("a person's message that comes while the engine answers on its own ends it only once that answer is over", async () => {
    const ledger = new TurnLedger("s1");
    const { hook } = gates(
      { classifierApproval: true },
      byPeople(DENIED),
      ledger,
    );
    await hook("PermissionDenied", "toolu_1");
    ledger.observe(result);
    ledger.observe({ type: "assistant", session_id: "s1" });
    ledger.queued("input");
    ledger.carryAnswers?.({});
    expect(await hook("PreToolUse", "toolu_2")).toEqual(refuses);
    ledger.observe(result);
    expect(await hook("PreToolUse", "toolu_3")).toEqual({});
    // Ended once: one denied in that person's turn stands after it.
    await hook("PermissionDenied", "toolu_3");
    ledger.observe(result);
    expect(await hook("PreToolUse", "toolu_4")).toEqual(refuses);
  });

  describe("beside a person's message", () => {
    /** An answer under way, with one call each named by its command. */
    async function answering() {
      const ledger = new TurnLedger("s1");
      // A held ask waits until the test says no to it.
      const held = new Map<string, () => void>();
      const { hook } = gates(
        { classifierApproval: true },
        (request) =>
          request.toolUseId.startsWith("held")
            ? new Promise((resolve) => {
                held.set(request.toolUseId, () =>
                  resolve({
                    behavior: "deny",
                    message: DENIED,
                    byPeople: true,
                  }),
                );
              })
            : byPeople(DENIED)(),
        ledger,
      );
      const call = (command: string) => ({ tool_input: { command } });
      ledger.observe({ type: "assistant", session_id: "s1" });
      return {
        denied: (command: string) =>
          hook(
            "PermissionDenied",
            crypto.randomUUID(),
            undefined,
            call(command),
          ),
        /** Asks about the call now; the answer is given by the return. */
        asked(command: string) {
          const id = `held-${crypto.randomUUID()}`;
          const settled = hook(
            "PermissionDenied",
            id,
            undefined,
            call(command),
          );
          return async () => {
            held.get(id)?.();
            await settled;
          };
        },
        message(uuid: string) {
          ledger.queued(uuid);
          ledger.carryAnswers?.({});
        },
        ends: () => ledger.observe(result),
        stands: async (command: string) =>
          Object.keys(
            await hook(
              "PreToolUse",
              crypto.randomUUID(),
              undefined,
              call(command),
            ),
          ).length > 0,
      };
    }

    test("it stands or ends by when it was given (1)", async () => {
      const answer = await answering();
      await answer.denied("before");
      answer.message("input");
      await answer.denied("after");
      expect(await answer.stands("before")).toBe(true);
      expect(await answer.stands("after")).toBe(true);
      answer.ends();
      expect(await answer.stands("before")).toBe(false);
      expect(await answer.stands("after")).toBe(true);
      answer.ends();
      expect(await answer.stands("after")).toBe(true);
      answer.message("next");
      expect(await answer.stands("after")).toBe(false);
    });

    test("it stands or ends by when it was given (2)", async () => {
      const answer = await answering();
      const again = answer.asked("same");
      await answer.denied("same");
      answer.message("input");
      await again();
      answer.ends();
      expect(await answer.stands("same")).toBe(true);
    });

    test("it stands or ends by when it was given (3)", async () => {
      const answer = await answering();
      await answer.denied("before");
      answer.message("first");
      await answer.denied("between");
      answer.message("second");
      await answer.denied("after");
      answer.ends();
      expect(await answer.stands("before")).toBe(false);
      expect(await answer.stands("between")).toBe(false);
      expect(await answer.stands("after")).toBe(true);
    });
  });

  test("refused for the platform's own reasons, it ends with the turn and is not told as people's", async () => {
    const ledger = new TurnLedger("s1");
    const { batch, hook } = gates(
      { classifierApproval: true },
      async () => ({ behavior: "deny", message: "could not be registered" }),
      ledger,
    );
    await hook("PermissionDenied", "toolu_1");
    expect(await batch("toolu_1")).toEqual({
      hookSpecificOutput: {
        hookEventName: "PostToolBatch",
        additionalContext: blockedNote([
          { tool_name: "Bash", tool_use_id: "toolu_1" },
        ]),
      },
    });
    expect(await hook("PreToolUse", "toolu_2")).toEqual({
      hookSpecificOutput: expect.objectContaining({
        permissionDecisionReason: expect.stringContaining("in this turn"),
      }),
    });
    ledger.observe(result);
    expect(await hook("PreToolUse", "toolu_3")).toEqual({});
  });

  test("denied by that person returns at once and stands for the same call", async () => {
    const { hook } = gates({ classifierApproval: true }, async () => ({
      behavior: "deny",
      message: "no",
    }));
    expect(await hook("PermissionDenied", "toolu_1")).toEqual({});
    expect(await hook("PreToolUse", "toolu_2")).toEqual(refuses);
  });

  test("denied by that person, it stands though the same call made beside it is allowed later by an ordinary approval", async () => {
    let allow = () => {};
    const { ask, hook } = gates({ classifierApproval: true }, (request) =>
      request.classifier === undefined
        ? new Promise((resolve) => {
            allow = () => resolve({ behavior: "allow" });
          })
        : Promise.resolve({ behavior: "deny", message: "no" }),
    );
    await hook("PreToolUse", "toolu_1");
    await hook("PreToolUse", "toolu_2");
    const beside = ask("toolu_2");
    await hook("PermissionDenied", "toolu_1");
    allow();
    expect((await beside)?.behavior).toBe("allow");
    expect(await hook("PreToolUse", "toolu_3")).toEqual(refuses);
  });
});
