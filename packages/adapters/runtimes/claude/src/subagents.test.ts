import { describe, expect, test } from "bun:test";
import type {
  RecalledSubagent,
  TranscriptMirror,
} from "@werft-ai/runtime-core";
import type { ClaudeRuntimeConfig } from "./config.ts";
import { MirrorProgress } from "./mirror-progress.ts";
import { buildSdkOptions } from "./runtime.ts";
import { SUBAGENT_MESSAGE_TOOL } from "./subagents.ts";
import { TurnLedger } from "./turn-ledger.ts";

/** What the engine says as it starts a subagent, or wakes one. */
const started = (
  id: string,
  call: string,
  { depth = 1, background = false } = {},
) => ({
  type: "system",
  subtype: "task_started",
  task_id: id,
  task_type: "local_agent",
  tool_use_id: call,
  spawn_depth: depth,
  is_backgrounded: background,
});
const live = (...ids: string[]) => ({
  type: "system",
  subtype: "background_tasks_changed",
  tasks: ids.map((id) => ({ task_id: id, task_type: "local_agent" })),
});
const ended = (id: string) => ({
  type: "system",
  subtype: "task_notification",
  task_id: id,
  status: "completed",
});

/** A turn whose main thread called each of `agents` and waits for them. */
function calling(...agents: string[]) {
  const ledger = new TurnLedger("s1");
  ledger.queued("input");
  for (const id of agents) {
    ledger.toolStarting(`call_${id}`);
    ledger.observe(started(id, `call_${id}`));
  }
  const waits = (id: string) => {
    ledger.toolStarting(`inner_${id}`);
    ledger.permissionStarting(`inner_${id}`, id);
  };
  return { ledger, waits };
}

describe("subagents whose calls wait on a person", () => {
  test("park and checkpoint once every one the main thread waits for does; one that still works holds both back", () => {
    const { ledger, waits } = calling("a", "b");
    waits("a");
    expect(ledger.parkable()).toEqual({ ok: false, reason: "tool_executing" });
    expect(ledger.prepareCheckpoint("approval_wait")).toMatchObject({
      reason: "tool_in_flight",
    });
    waits("b");
    expect(ledger.parkable()).toEqual({ ok: true, resume: "s1" });
    expect(ledger.prepareCheckpoint("approval_wait").status).toBe("ready");
  });

  test("another call of a waiting subagent still runs: neither", () => {
    const { ledger, waits } = calling("a");
    waits("a");
    ledger.toolStarting("inner_read");
    expect(ledger.parkable().ok).toBe(false);
    expect(ledger.prepareCheckpoint("approval_wait").status).toBe("rejected");
  });

  test("background ones are checkpointed beside the main thread's own wait and never parked; while the main thread goes on, neither", () => {
    const ledger = new TurnLedger("s1");
    ledger.queued("input");
    for (const id of ["a", "b"]) {
      ledger.observe(started(id, `call_${id}`, { background: true }));
    }
    ledger.observe(live("a", "b"));
    ledger.permissionStarting("inner_a", "a");
    ledger.permissionStarting("inner_b", "b");
    const background = {
      ok: false,
      reason: "tool_executing",
      background: true,
    } as const;
    expect(ledger.parkable()).toEqual(background);
    expect(ledger.prepareCheckpoint("approval_wait")).toMatchObject({
      reason: "background_writer",
    });
    ledger.permissionStarting("main");
    expect(ledger.parkable()).toEqual(background);
    expect(ledger.prepareCheckpoint("approval_wait").status).toBe("ready");
    ledger.permissionSettled("inner_b");
    expect(ledger.prepareCheckpoint("approval_wait")).toMatchObject({
      reason: "background_writer",
    });
  });

  test("one a subagent started cannot be woken from the main thread: neither", () => {
    const ledger = new TurnLedger("s1");
    ledger.queued("input");
    ledger.toolStarting("call_a");
    ledger.observe(started("a", "call_a"));
    ledger.toolStarting("call_b");
    ledger.observe(started("b", "call_b", { depth: 2 }));
    ledger.permissionStarting("inner_b", "b");
    expect(ledger.parkable().ok).toBe(false);
    expect(ledger.prepareCheckpoint("approval_wait").status).toBe("rejected");
  });
});

describe("the call that wakes a subagent", () => {
  const config: ClaudeRuntimeConfig = {
    claudeConfigDir: "/tenant/config",
    correlationId: "subagents",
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
    tools: ["Bash", "Agent"],
  };

  function gate(ledger = new TurnLedger("s1"), extra = {}) {
    const options = buildSdkOptions(
      { ...config, ...extra },
      { onPermission: async () => ({ behavior: "deny", message: "no" }) },
      ledger,
    );
    return {
      ledger,
      options,
      call: async (input: object, agent?: string) => {
        const before = options.hooks?.PreToolUse?.[0]?.hooks[0];
        if (before === undefined) throw new Error("no gate");
        const verdict = await before(
          {
            hook_event_name: "PreToolUse",
            tool_name: SUBAGENT_MESSAGE_TOOL,
            tool_use_id: "toolu_wake",
            tool_input: input,
            cwd: "/workspace",
            session_id: "s1",
            transcript_path: "",
            ...(agent === undefined ? {} : { agent_id: agent }),
          } as Parameters<typeof before>[0],
          "toolu_wake",
          { signal: new AbortController().signal },
        );
        return JSON.stringify(verdict).includes('"deny"')
          ? "refused"
          : "let past";
      },
    };
  }

  test("is given only to a run that starts subagents", () => {
    expect(gate().options.tools).toContain(SUBAGENT_MESSAGE_TOOL);
    for (const without of [
      { tools: ["Bash"] },
      { disallowedTools: ["Agent"] },
    ]) {
      expect(gate(undefined, without).options.tools).not.toContain(
        SUBAGENT_MESSAGE_TOOL,
      );
    }
  });

  test("goes out only to a subagent of this session, by its id, and only from the main thread", async () => {
    const { call, ledger } = gate();
    ledger.observe(started("a1", "call_a"));
    expect(await call({ to: "a1", message: "go on" })).toBe("let past");
    for (const elsewhere of [
      { to: "a2" },
      { to: "general-purpose" },
      { to: "main" },
      { to: "*" },
      { to: "uds:/tmp/another-session.sock" },
      { to: "bridge:another-session" },
      { to: "somebody@example.com" },
      { to: ["a1"] },
      {},
    ]) {
      expect(await call(elsewhere)).toBe("refused");
    }
    expect(await call({ to: "a1" }, "a1")).toBe("refused");
  });

  test("reaches one an earlier engine started, which only the resumed session's transcripts name", async () => {
    const { call, ledger } = gate();
    expect(await call({ to: "a1" })).toBe("refused");
    const mirror = new MirrorProgress(ledger.subagents).watch({
      append: async () => {},
      // As a store that wrote the transcripts to the engine's disk answers.
      load: async () => null,
      listSubkeys: async () => ["subagents/agent-a1", "other/agent-a3"],
    } satisfies TranscriptMirror);
    await mirror.load({ projectKey: "p", sessionId: "s1" });
    expect(await call({ to: "a1" })).toBe("let past");
    expect(await call({ to: "a3" })).toBe("refused");
  });

  test("reaches one the session's checkpoints left out only once its transcript is whole again, and says why where it is not", async () => {
    const asked: unknown[] = [];
    const answers: Record<string, () => Promise<RecalledSubagent>> = {
      back: async () => "carried",
      long: async () => "too_long",
      unread: () => Promise.reject(new Error("storage is away")),
      unwritten: async () => "unwritten",
      none: async () => "unknown",
    };
    const { subagents } = new TurnLedger("s1");
    const mirror = new MirrorProgress(subagents).watch({
      append: async () => {},
      load: async () => null,
      listSubkeys: async () => [],
      recallSubagent: async (key) => {
        asked.push(key);
        const answer = answers[key.subpath.replace("subagents/agent-", "")];
        return answer === undefined ? "unknown" : answer();
      },
    } satisfies TranscriptMirror);
    await mirror.load({ projectKey: "p", sessionId: "s1" });
    const why = async (to: string) =>
      (await subagents.refusalOf({ to }, undefined)) ?? "let past";

    expect(await why("back")).toBe("let past");
    expect(asked).toEqual([
      { projectKey: "p", sessionId: "s1", subpath: "subagents/agent-back" },
    ]);
    expect(await why("long")).toContain("too long to also hold");
    expect(await why("unread")).toContain("brought back from the storage");
    expect(await why("unwritten")).toContain("written to this worker's disk");
    expect(await why("none")).toContain("reaches only a subagent");
    // The same of those this process started itself.
    for (const id of ["long", "unread", "unwritten", "none"]) {
      subagents.observe(started(id, `call_${id}`) as never);
    }
    expect(await why("long")).toContain("too long to also hold");
    expect(await why("unread")).toContain("brought back from the storage");
    expect(await why("unwritten")).toContain("written to this worker's disk");
    expect(await why("none")).toBe("let past");
    // Nothing is looked for by what is no id.
    const before = asked.length;
    expect(await why("../../other")).toContain("reaches only a subagent");
    expect(asked).toHaveLength(before);
  });
});

describe("what a subagent starting is told of a pause", () => {
  function resumed() {
    const { subagents } = new TurnLedger("s1");
    subagents.transcript("subagents/agent-a1");
    return subagents;
  }

  test("one an earlier process left, once, in a turn that brought allows", () => {
    const subagents = resumed();
    subagents.carryAllows();
    expect(subagents.noteFor("a1")).toContain("not that person's answer");
    expect(subagents.noteFor("a1")).toBeUndefined();
  });

  test("nothing for a new one, or in a turn that brought no allow", () => {
    const subagents = resumed();
    expect(subagents.noteFor("a1")).toBeUndefined();
    subagents.carryAllows();
    expect(subagents.noteFor("a2")).toBeUndefined();
    subagents.turnEnded({ unprompted: false });
    expect(subagents.noteFor("a1")).toBeUndefined();
  });

  // Auto mode's check reads it as it judges the next call.
  test("it says nothing of a call being permitted", () => {
    const subagents = resumed();
    subagents.carryAllows();
    expect(subagents.noteFor("a1")).not.toMatch(/allow|permit|approv/i);
  });
});

describe("a woken subagent in a turn that brought allows", () => {
  const never = new AbortController().signal;
  const settled = async (wait: Promise<void>) =>
    Promise.race([wait.then(() => true), Bun.sleep(5).then(() => false)]);
  function woken({ allows = true } = {}) {
    const ledger = new TurnLedger("s1");
    ledger.queued("input");
    if (allows) ledger.subagents.carryAllows();
    ledger.observe(started("a", "call_wake", { background: true }));
    return ledger;
  }

  test("holds the call until its ask is answered, however long past the limit to ask", async () => {
    const ledger = woken();
    const wait = ledger.subagents.firstAnswer("a", never, 1);
    ledger.permissionStarting("inner", "a");
    expect(await settled(wait)).toBe(false);
    ledger.permissionSettled("inner");
    expect(await settled(wait)).toBe(true);
    // An answer that came before the hold began counts too.
    expect(await settled(ledger.subagents.firstAnswer("a", never))).toBe(true);
  });

  test.each([
    ["it ends", (ledger: TurnLedger) => ledger.observe(ended("a"))],
    [
      "the turn ends",
      (ledger: TurnLedger) =>
        ledger.observe({ type: "result", user_message_uuid: "input" }),
    ],
  ])("lets the call go once %s", async (_what, happens) => {
    const ledger = woken();
    const wait = ledger.subagents.firstAnswer("a", never);
    expect(await settled(wait)).toBe(false);
    happens(ledger);
    expect(await settled(wait)).toBe(true);
  });

  test("lets it go when it asks nothing in time, and when the call is stopped", async () => {
    await woken().subagents.firstAnswer("a", never, 1);
    const stop = new AbortController();
    const wait = woken().subagents.firstAnswer("a", stop.signal);
    stop.abort();
    expect(await settled(wait)).toBe(true);
  });

  test("holds nothing in a turn that brought none, nor in the turn after", async () => {
    const none = woken({ allows: false });
    expect(await settled(none.subagents.firstAnswer("a", never))).toBe(true);
    const after = woken();
    after.observe({ type: "result", user_message_uuid: "input" });
    after.queued("next");
    expect(await settled(after.subagents.firstAnswer("a", never))).toBe(true);
  });
});

test("the empty result an engine gives ahead of its first input is no turn's end; any result after that input began is", () => {
  const ledger = new TurnLedger("s1");
  const empty = { type: "result", num_turns: 0, is_error: false };
  expect(ledger.answersNothing(empty)).toBe(false);
  ledger.queued("input");
  ledger.observe({
    type: "command_lifecycle",
    command_uuid: "input",
    state: "queued",
  });
  expect(ledger.answersNothing(empty)).toBe(true);
  for (const other of [
    { ...empty, is_error: true },
    { ...empty, num_turns: 1 },
    { ...empty, user_message_uuid: "input" },
  ]) {
    expect(ledger.answersNothing(other)).toBe(false);
  }
  ledger.observe({
    type: "command_lifecycle",
    command_uuid: "input",
    state: "started",
  });
  expect(ledger.answersNothing(empty)).toBe(false);
});
