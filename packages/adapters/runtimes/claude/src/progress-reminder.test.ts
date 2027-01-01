import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { TOLD_TOO_EARLY } from "./background-note.ts";
import {
  PROGRESS_REMINDER,
  PROGRESS_REMINDER_MS,
  PROGRESS_TOOL,
  STEP_REMINDER_MS,
  stepReminder,
} from "./progress-reminder.ts";
import { buildSdkOptions } from "./runtime.ts";
import { TurnLedger } from "./turn-ledger.ts";

const START = Date.UTC(2026, 0, 5, 9);
const MINUTE = 60_000;
let now = START;

const pass = (ms: number) => {
  now += ms;
  setSystemTime(new Date(now));
};

beforeEach(() => {
  now = START;
  setSystemTime(new Date(now));
});
afterEach(() => {
  setSystemTime();
});

function run(servedTools: string[] = [PROGRESS_TOOL]) {
  const ledger = new TurnLedger("s1");
  let waits = 0;
  const options = buildSdkOptions(
    {
      claudeConfigDir: "/tenant/config",
      correlationId: "progress-reminder",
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
      servedTools,
    },
    {
      onPermission: async () => {
        await Promise.resolve();
        pass(waits);
        return { behavior: "allow" as const };
      },
    },
    ledger,
    new AbortController(),
  );
  const signal = new AbortController().signal;
  const fire = (
    event: "PreToolUse" | "PostToolUse" | "PostToolBatch",
    input: object,
  ) => {
    const callback = options.hooks?.[event]?.[0]?.hooks[0];
    if (callback === undefined) throw new Error(`${event} hook is required`);
    return callback({ hook_event_name: event, ...input } as never, undefined, {
      signal,
    });
  };
  let calls = 0;
  /** One call that takes `ms`, and what the model is told with its result. */
  async function call(
    ms: number,
    {
      tool = "Bash",
      waited = 0,
      input = {},
      ...from
    }: {
      tool?: string;
      waited?: number;
      input?: object;
      agent_id?: string;
    } = {},
  ): Promise<string | undefined> {
    calls += 1;
    const one = {
      tool_name: tool,
      tool_input: input,
      tool_use_id: `call-${calls}`,
      ...from,
    };
    await fire("PreToolUse", one);
    if (waited > 0) {
      waits = waited;
      await options.canUseTool?.(tool, {}, {
        requestId: `request-${calls}`,
        signal,
        toolUseID: one.tool_use_id,
      } as never);
    }
    pass(ms);
    await fire("PostToolUse", one);
    const said = await fire("PostToolBatch", { tool_calls: [one], ...from });
    return (said as { hookSpecificOutput?: { additionalContext?: string } })
      .hookSpecificOutput?.additionalContext;
  }
  /** What the model is told with the result of a note that asks to tell now. */
  async function tellNow(): Promise<string | undefined> {
    calls += 1;
    const said = await fire("PostToolUse", {
      tool_name: PROGRESS_TOOL,
      tool_input: { tell_now: true },
      tool_use_id: `call-${calls}`,
    });
    return (said as { hookSpecificOutput?: { additionalContext?: string } })
      .hookSpecificOutput?.additionalContext;
  }
  return {
    call,
    tellNow,
    beginTurn: () => ledger.queued("a"),
    endTurn: () =>
      ledger.observe({ type: "result", session_id: "s1" } as never),
  };
}

test("work of a minute or a few hears nothing", async () => {
  const { call } = run();
  expect(await call(MINUTE)).toBeUndefined();
  expect(await call(PROGRESS_REMINDER_MS - MINUTE - 1)).toBeUndefined();
});

test("long work with no note written is told so, once in the time", async () => {
  const { call } = run();
  expect(await call(PROGRESS_REMINDER_MS)).toBe(PROGRESS_REMINDER);
  expect(await call(MINUTE)).toBeUndefined();
  expect(await call(PROGRESS_REMINDER_MS)).toBe(PROGRESS_REMINDER);
});

test("a note written starts the time again", async () => {
  const { call } = run();
  await call(PROGRESS_REMINDER_MS - 1);
  await call(0, { tool: PROGRESS_TOOL });
  expect(await call(PROGRESS_REMINDER_MS - 1)).toBeUndefined();
  expect(await call(1)).toBe(PROGRESS_REMINDER);
});

test("each turn has its own time", async () => {
  const { call, endTurn } = run();
  await call(PROGRESS_REMINDER_MS - 1);
  endTurn();
  pass(60 * MINUTE);
  expect(await call(MINUTE)).toBeUndefined();
});

test("waiting on a person is not work", async () => {
  const { call } = run();
  expect(await call(MINUTE, { waited: 60 * MINUTE })).toBeUndefined();
  expect(await call(PROGRESS_REMINDER_MS - MINUTE)).toBe(PROGRESS_REMINDER);
});

describe("the step the note shows", () => {
  const note = (...states: string[]) => ({
    tool: PROGRESS_TOOL,
    input: { steps: states.map((state) => ({ title: `is ${state}`, state })) },
  });
  const asks = expect.stringContaining('step 2 of 3 as under way: "is now"');

  test("is asked about once the work went on for long, and again as long after", async () => {
    const { call } = run();
    await call(0, note("done", "now", "left"));
    expect(await call(STEP_REMINDER_MS - 1)).toBeUndefined();
    expect(await call(1)).toEqual(asks);
    expect(await call(STEP_REMINDER_MS - 1)).toBeUndefined();
    expect(await call(1)).toEqual(asks);
  });

  test("is not asked about while a person is waited for, nor in the next turn", async () => {
    const { call, endTurn } = run();
    await call(0, note("done", "now", "left"));
    expect(
      await call(STEP_REMINDER_MS - 1, { waited: 60 * MINUTE }),
    ).toBeUndefined();
    expect(await call(1)).toEqual(asks);
    endTurn();
    expect(await call(STEP_REMINDER_MS)).toBeUndefined();
  });

  test("leaves the older reminder to come in its own time", async () => {
    const { call } = run();
    await call(0, note("done", "now", "left"));
    await call(PROGRESS_REMINDER_MS - 1);
    expect(await call(1)).toBe(PROGRESS_REMINDER);
  });

  test("is not asked about when every step is done, or there is one", () => {
    const step = { title: "Measure", state: "now" } as const;
    expect(stepReminder([{ ...step, state: "done" }])).toBeUndefined();
    expect(stepReminder([step])).toBeUndefined();
    expect(stepReminder([])).toBeUndefined();
  });
});

test("a subagent is not told, and the main thread still is", async () => {
  const { call } = run();
  expect(
    await call(PROGRESS_REMINDER_MS, { agent_id: "sub-1" }),
  ).toBeUndefined();
  expect(await call(0)).toBe(PROGRESS_REMINDER);
});

test("news told while a turn runs is said not to have been posted, and between turns is not", async () => {
  const { tellNow, beginTurn } = run();
  expect(await tellNow()).toBeUndefined();
  beginTurn();
  expect(await tellNow()).toBe(TOLD_TOO_EARLY);
});

test("a run without the tool hears nothing of it", async () => {
  const { call } = run([]);
  expect(await call(PROGRESS_REMINDER_MS)).toBeUndefined();
});
