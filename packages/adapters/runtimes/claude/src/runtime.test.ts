import { describe, expect, spyOn, test } from "bun:test";
import {
  closeSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  PERMISSION_MODE_VALUES,
  THREAD_POST_REQUEST_TOOL,
} from "@werft-ai/contracts";
import { agentError, agentErrorJson } from "@werft-ai/contracts/agent-error";
import {
  ATTACHED_PLATFORM_AUTO_MODE,
  PLATFORM_AUTO_MODE,
  platformAutoMode,
  TRUSTED_PLATFORM_AUTO_MODE,
} from "./auto-mode.ts";
import { BACKGROUND_ENDED } from "./background-note.ts";
import type { ClaudeRuntimeConfig } from "./config.ts";
import { engineGuardPath, waitForEngineGuard } from "./engine-guard.ts";
import { MirrorProgress } from "./mirror-progress.ts";
import { remoteMcpRelay } from "./remote-mcp.ts";
import {
  HIDING_IS_DONE_IN_THE_CONSOLE,
  MEMORY_SEEN_FROM_HERE,
  WHEN_SOMETHING_FAILS,
} from "./repository-instructions.ts";
import { ResumedHistory } from "./resumed-history.ts";
import { APPROVAL_BARRIER_MS, ClaudeSdkRun, InputStream } from "./run.ts";
import {
  buildSdkOptions,
  ClaudeSdkRuntime,
  devModsDenyRules,
  resolvePinnedClaudeExecutable,
  settingsFileDenyRules,
  writeEngineSettings,
} from "./runtime.ts";
import { TurnLedger } from "./turn-ledger.ts";
import { workspaceRules } from "./workspace-permissions.ts";

const config: ClaudeRuntimeConfig = {
  appendSystemPrompt: "platform rules",
  claudeConfigDir: "/tenant/config",
  correlationId: "sdk-options",
  mode: "new",
  cwd: "/tenant/workspace",
  home: "/tenant/home",
  model: "primary",
  profile: {
    kind: "anthropic",
    endpoint: "https://api.anthropic.com",
    auth: { kind: "api_key", value: "placeholder" },
    principal: { ownerScope: "owner-a" },
  },
  identities: { plugins: { "/tenant/plugin": "tenant-plugin@1" } },
  plugins: [{ type: "local", path: "/tenant/plugin" }],
  settingSources: ["project"],
  tools: ["Read"],
};

describe("Claude SDK run", () => {
  test("a send rejected by a closed input stream leaves the checkpoint state untouched", async () => {
    const run = new ClaudeSdkRun(
      "closed",
      new InputStream(),
      { interrupt: async () => undefined, close: () => undefined } as never,
      new AbortController(),
      ResumedHistory.empty(),
      new TurnLedger("resume-1"),
    );
    run.finishInput();
    expect(() => run.send({ message: "late", uuid: "late" })).toThrow(
      "Input stream is closed",
    );
    expect((await run.prepareCheckpoint()).status).toBe("ready");
    // It never reached the engine, so sending it again is not a duplicate.
    expect(await run.holdsInput("late")).toBe(false);
  });

  test("holds an input once it was sent, whether or not a result settled it", async () => {
    const run = new ClaudeSdkRun(
      "sent",
      new InputStream(),
      { interrupt: async () => undefined, close: () => undefined } as never,
      new AbortController(),
      ResumedHistory.empty(),
      new TurnLedger(),
    );
    expect(await run.holdsInput("first")).toBe(false);
    run.send({ message: "first", uuid: "first" });
    expect(await run.holdsInput("first")).toBe(true);
    expect(await run.holdsInput("second")).toBe(false);
  });

  test("the answers an input carries reach the turn's grants once it is sent, and never when it is not", () => {
    const carried: unknown[] = [];
    const ledger = new TurnLedger();
    ledger.carryAnswers = (answers) => carried.push(answers);
    const run = new ClaudeSdkRun(
      "carried",
      new InputStream(),
      { interrupt: async () => undefined, close: () => undefined } as never,
      new AbortController(),
      ResumedHistory.empty(),
      ledger,
    );
    const input = {
      message: "go on",
      uuid: "one",
      refusedCalls: [{ inputHash: "a" }],
    };
    run.send(input);
    run.finishInput();
    expect(() => run.send({ ...input, uuid: "late" })).toThrow();
    expect(carried).toEqual([input]);
  });

  test("stops each live shell task, or each subagent, one the engine refuses not holding the others", async () => {
    let asked: string[] = [];
    const ledger = new TurnLedger("s1");
    ledger.observe({
      type: "system",
      subtype: "background_tasks_changed",
      session_id: "s1",
      tasks: [
        { task_id: "ended", task_type: "local_bash" },
        { task_id: "live", task_type: "local_bash" },
        { task_id: "ended helper", task_type: "local_agent" },
        { task_id: "helper", task_type: "local_agent" },
      ],
    });
    const run = new ClaudeSdkRun(
      "stop",
      new InputStream(),
      {
        stopTask: async (id: string) => {
          asked.push(id);
          if (id.startsWith("ended")) throw new Error("no such task");
        },
      } as never,
      new AbortController(),
      ResumedHistory.empty(),
      ledger,
    );
    await run.stopShellTasks();
    expect(asked).toEqual(["ended", "live"]);
    asked = [];
    expect(await run.stopSubagents()).toBe(2);
    expect(asked).toEqual(["ended helper", "helper"]);
  });

  test("labels the init's tools with the relays' descriptions, read on init only", async () => {
    let asked = 0;
    const sdkQuery = {
      async *[Symbol.asyncIterator]() {
        yield {
          type: "system",
          subtype: "init",
          tools: ["Read", "mcp__docs__find"],
        };
        yield { type: "system", subtype: "status" };
      },
    };
    const run = new ClaudeSdkRun(
      "init",
      new InputStream(),
      sdkQuery as never,
      new AbortController(),
      ResumedHistory.empty(),
      new TurnLedger(),
      () => {
        asked += 1;
        return new Map([["mcp__docs__find", "Finds a page"]]);
      },
    );
    const data = [];
    for await (const frame of run.events()) {
      data.push(...frame.events.map((item) => item.data));
    }
    expect(asked).toBe(1);
    expect(data).toEqual([
      {
        type: "system",
        subtype: "init",
        tools: [
          { name: "Read" },
          { name: "mcp__docs__find", description: "Finds a page" },
        ],
      },
      { type: "system", subtype: "status" },
    ]);
  });
});

describe("Claude SDK run approval-wait checkpoint", () => {
  const key = { projectKey: "p", sessionId: "s1" };
  function mirrored(
    streamed: AsyncIterable<unknown> = (async function* () {})(),
  ) {
    const progress = new MirrorProgress();
    const store = progress.watch({
      append: async () => {},
      listSubkeys: async () => [],
      load: async () => null,
    });
    const ledger = new TurnLedger("s1");
    const run = new ClaudeSdkRun(
      "approval",
      new InputStream(),
      streamed as never,
      new AbortController(),
      ResumedHistory.empty(),
      ledger,
      () => new Map(),
      progress,
    );
    const write = (...blocks: Record<string, unknown>[]) =>
      store.append(key, [
        { type: "assistant", message: { content: blocks } },
      ] as never);
    return { ledger, run, write };
  }

  test("leases only once the mirror holds the waiting call and the results before it", async () => {
    const { ledger, run, write } = mirrored();
    expect(run.approvalCheckpoints).toBe(true);
    ledger.toolStarting("toolu_done");
    ledger.toolSettled("toolu_done");
    ledger.toolStarting("toolu_ask");
    ledger.permissionStarting("toolu_ask");
    expect(await run.prepareCheckpoint("approval_wait")).toMatchObject({
      reason: "turn_in_flight",
    });

    const leasing = run.leaseCheckpoint("approval_wait");
    let leased = false;
    void leasing.then(() => {
      leased = true;
    });
    await write({ type: "tool_use", id: "toolu_ask" });
    await Bun.sleep(40);
    expect(leased).toBe(false);
    await write({ type: "tool_result", tool_use_id: "toolu_done" });
    const grant = await leasing;
    expect(grant.preparation.status).toBe("ready");
    expect(ledger.toolStarting("toolu_next").allowed).toBe(false);
    grant.lease?.release();
  });

  test("waits past its time while the model's answer goes on, which the call is written after", async () => {
    const ended = Promise.withResolvers<void>();
    const part = (type: string) => ({
      type: "stream_event",
      parent_tool_use_id: null,
      event: { type },
    });
    const { ledger, run, write } = mirrored(
      (async function* () {
        yield part("message_start");
        // A subagent's answer ending is not this one's end.
        yield { ...part("message_stop"), parent_tool_use_id: "toolu_task" };
        await ended.promise;
        yield part("message_stop");
      })(),
    );
    const frames = run.events()[Symbol.asyncIterator]();
    await frames.next();
    await frames.next();
    ledger.toolStarting("toolu_ask");
    ledger.permissionStarting("toolu_ask");

    const leasing = run.leaseCheckpoint("approval_wait");
    await Bun.sleep(APPROVAL_BARRIER_MS + 200);
    ended.resolve();
    await frames.next();
    await write({ type: "tool_use", id: "toolu_ask" });
    const { lease } = await leasing;
    expect(lease).not.toBeNull();
    lease?.release();
  });

  test("two calls that wait together each get the lease, one after the other", async () => {
    const { ledger, run, write } = mirrored();
    for (const id of ["toolu_one", "toolu_two"]) {
      ledger.toolStarting(id);
      ledger.permissionStarting(id);
      await write({ type: "tool_use", id });
    }
    const first = await run.leaseCheckpoint("approval_wait");
    expect(first.lease).not.toBeNull();
    const second = run.leaseCheckpoint("approval_wait");
    await Bun.sleep(APPROVAL_BARRIER_MS + 200);
    first.lease?.release();
    expect((await second).lease).not.toBeNull();
  });

  test("gives up when the mirror never catches up", async () => {
    const { ledger, run } = mirrored();
    ledger.toolStarting("toolu_ask");
    ledger.permissionStarting("toolu_ask");
    const startedAt = performance.now();
    const grant = await run.leaseCheckpoint("approval_wait");
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(
      APPROVAL_BARRIER_MS - 50,
    );
    expect(grant).toMatchObject({
      lease: null,
      preparation: { reason: "turn_in_flight" },
    });
    expect(ledger.toolStarting("toolu_next").allowed).toBe(true);
  });

  test("a run without a mirror takes none", async () => {
    const run = new ClaudeSdkRun(
      "plain",
      new InputStream(),
      { interrupt: async () => undefined, close: () => undefined } as never,
      new AbortController(),
      ResumedHistory.empty(),
      new TurnLedger("s1"),
    );
    expect(run.approvalCheckpoints).toBe(false);
    expect((await run.leaseCheckpoint("approval_wait")).lease).toBeNull();
  });
});

describe("Claude SDK input flush", () => {
  const settledNow = async (promise: Promise<void>) => {
    let settled = false;
    promise.then(() => {
      settled = true;
    });
    await Bun.sleep(0);
    return settled;
  };

  test("flushes only once the SDK asks past every pushed message", async () => {
    const input = new InputStream();
    const reader = input[Symbol.asyncIterator]();
    expect(await settledNow(input.flushed())).toBe(true);

    input.push({ message: "queued", uuid: "a" });
    const queued = input.flushed();
    expect(await settledNow(queued)).toBe(false);
    await reader.next();
    // Handed to the SDK, whose write comes before it asks again.
    expect(await settledNow(queued)).toBe(false);
    const waiting = reader.next();
    expect(await settledNow(queued)).toBe(true);

    input.push({ message: "straight to a waiting reader", uuid: "b" });
    expect((await waiting).value?.uuid).toBe("b");
    const handed = input.flushed();
    expect(await settledNow(handed)).toBe(false);
    void reader.next();
    expect(await settledNow(handed)).toBe(true);
  });

  test("an input's message is the user message's content as a bare string; with attachments it is one message of the text, then a named plain-text document each, in order", async () => {
    const input = new InputStream();
    const reader = input[Symbol.asyncIterator]();
    input.push({ message: "what is the status?", uuid: "a" });
    input.push({ message: "what is the status?", uuid: "b", attachments: [] });
    input.push({
      message: "what is the status?",
      uuid: "c",
      attachments: [
        { title: "read_thread — read again 12:03 UTC", text: '{"n":1}' },
        { title: "read_turns — read again 12:03 UTC", text: '{"n":2}' },
      ],
    });
    for (const uuid of ["a", "b"]) {
      expect((await reader.next()).value).toEqual({
        type: "user",
        message: { role: "user", content: "what is the status?" },
        parent_tool_use_id: null,
        uuid,
      });
    }
    const document = (title: string, data: string) => ({
      type: "document",
      source: { type: "text", media_type: "text/plain", data },
      title,
    });
    expect((await reader.next()).value).toEqual({
      type: "user",
      message: {
        role: "user",
        content: [
          { type: "text", text: "what is the status?" },
          document("read_thread — read again 12:03 UTC", '{"n":1}'),
          document("read_turns — read again 12:03 UTC", '{"n":2}'),
        ],
      },
      parent_tool_use_id: null,
      uuid: "c",
    });
  });

  test("a prelude goes ahead of the first input's text and its documents in one message, and only the first", async () => {
    const input = new InputStream("the instructions changed");
    const reader = input[Symbol.asyncIterator]();
    input.push({
      message: "what is the status?",
      uuid: "a",
      attachments: [
        { title: "read_thread — read again 12:03 UTC", text: "{}" },
      ],
    });
    input.push({ message: "and now?", uuid: "b" });
    expect((await reader.next()).value?.message.content).toEqual([
      { type: "text", text: "the instructions changed" },
      { type: "text", text: "what is the status?" },
      {
        type: "document",
        source: { type: "text", media_type: "text/plain", data: "{}" },
        title: "read_thread — read again 12:03 UTC",
      },
    ]);
    expect((await reader.next()).value?.message.content).toBe("and now?");
  });

  test("finishing the input still waits for what it queued", async () => {
    const input = new InputStream();
    const reader = input[Symbol.asyncIterator]();
    input.push({ message: "last", uuid: "a" });
    input.finish();
    const pending = input.flushed();
    expect(await settledNow(pending)).toBe(false);
    expect((await reader.next()).value?.uuid).toBe("a");
    expect((await reader.next()).done).toBe(true);
    expect(await settledNow(pending)).toBe(true);
  });

  test("an SDK that stops reading releases the wait", async () => {
    const input = new InputStream();
    input.push({ message: "never read", uuid: "a" });
    const pending = input.flushed();
    expect(await settledNow(pending)).toBe(false);
    input.abandon();
    expect(await settledNow(pending)).toBe(true);
    expect(await settledNow(input.flushed())).toBe(true);
  });
});

describe("Claude SDK run readiness", () => {
  test("ready waits for the resumed transcript and the engine's initialization, and rejects when the transcript is unreadable", async () => {
    let initialized: () => void = () => {};
    const initialization = new Promise<void>((resolve) => {
      initialized = resolve;
    });
    const history = ResumedHistory.fromLocalDisk(
      "/nonexistent/config",
      "/nonexistent/workspace",
      "missing-session",
    );
    const broken = new ClaudeSdkRun(
      "unreadable",
      new InputStream(),
      { initializationResult: () => initialization } as never,
      new AbortController(),
      history,
      new TurnLedger("missing-session"),
    );
    await expect(broken.ready()).rejects.toThrow("could not be read");

    const fresh = new ClaudeSdkRun(
      "fresh",
      new InputStream(),
      { initializationResult: () => initialization } as never,
      new AbortController(),
      ResumedHistory.empty(),
      new TurnLedger(),
    );
    let ready = false;
    const waiting = fresh.ready().then(() => {
      ready = true;
    });
    await Bun.sleep(5);
    expect(ready).toBe(false);
    initialized();
    await waiting;
    expect(ready).toBe(true);
  });
});

describe("Claude SDK adapter options", () => {
  test("uses explicit Claude Code defaults without auto-allowing tools", () => {
    const options = buildSdkOptions(config, {
      onPermission: async () => ({
        behavior: "allow",
      }),
    });
    expect(options.permissionMode).toBe("default");
    expect(options.allowedTools).toBeUndefined();
    expect(options.tools).toEqual(["Read"]);
    expect(options.settingSources).toEqual(["project"]);
    expect(options.strictMcpConfig).toBe(true);
    expect(options.systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      append: `platform rules\n\n${HIDING_IS_DONE_IN_THE_CONSOLE}\n\n${WHEN_SOMETHING_FAILS}\n\n${MEMORY_SEEN_FROM_HERE}`,
      snapshot: true,
    });
    expect(options.plugins).toEqual([
      { type: "local", path: "/tenant/plugin", skipMcpDiscovery: true },
    ]);
    expect(options.pathToClaudeCodeExecutable).toBe(
      resolvePinnedClaudeExecutable(),
    );
  });

  test("passes a spending budget only when the caller sets one", () => {
    const allow = {
      onPermission: async () => ({ behavior: "allow" as const }),
    };
    expect(buildSdkOptions(config, allow)).not.toHaveProperty("maxBudgetUsd");
    expect(
      buildSdkOptions({ ...config, maxBudgetUsd: 2.5 }, allow).maxBudgetUsd,
    ).toBe(2.5);
    // The engine exits on 0; nothing left is the smallest budget it takes.
    expect(
      buildSdkOptions({ ...config, maxBudgetUsd: 0 }, allow).maxBudgetUsd,
    ).toBe(0.000001);
  });

  test("denies tools outside the server allowlist before the host callback", async () => {
    let callbackCount = 0;
    const options = buildSdkOptions(config, {
      onPermission: async () => {
        callbackCount += 1;
        return { behavior: "allow" };
      },
    });
    const canUseTool = options.canUseTool;
    if (canUseTool === undefined) throw new Error("canUseTool is required");
    const context = {
      requestId: "request-1",
      signal: new AbortController().signal,
      toolUseID: "tool-1",
    } as Parameters<typeof canUseTool>[2];
    expect(await canUseTool("Bash", { command: "pwd" }, context)).toEqual({
      behavior: "deny",
      message: expect.stringContaining("tool_not_given"),
      toolUseID: "tool-1",
    });
    expect(callbackCount).toBe(0);
    expect(
      await canUseTool("Read", { file_path: "README.md" }, context),
    ).toEqual({
      behavior: "allow",
      toolUseID: "tool-1",
    });
    expect(callbackCount).toBe(1);
  });

  test("canUseTool hands the host only the allow rules it may offer, and none when the engine proposed none", async () => {
    const seen: (readonly unknown[] | undefined)[] = [];
    const options = buildSdkOptions(config, {
      onPermission: async (request) => {
        seen.push(request.suggestedRules);
        return { behavior: "allow" };
      },
    });
    const canUseTool = options.canUseTool;
    if (canUseTool === undefined) throw new Error("canUseTool is required");
    const ask = (suggestions: unknown) =>
      canUseTool("Read", { file_path: "a" }, {
        requestId: "request-1",
        signal: new AbortController().signal,
        toolUseID: "tool-1",
        suggestions,
      } as Parameters<typeof canUseTool>[2]);

    await ask([
      {
        type: "addRules",
        behavior: "allow",
        destination: "projectSettings",
        rules: [{ toolName: "Read" }],
      },
      { type: "setMode", mode: "bypassPermissions", destination: "session" },
      {
        type: "replaceRules",
        behavior: "allow",
        destination: "session",
        rules: [{ toolName: "Read" }],
      },
    ]);
    await ask(undefined);
    expect(seen).toEqual([[{ toolName: "Read" }], undefined]);
  });

  test("canUseTool offers no session rule that misses the call or that the engine marks too broad", async () => {
    const seen: (readonly unknown[] | undefined)[] = [];
    const options = buildSdkOptions(
      { ...config, tools: ["Bash"] },
      {
        onPermission: async (request) => {
          seen.push(request.suggestedRules);
          return { behavior: "allow" };
        },
      },
    );
    const canUseTool = options.canUseTool;
    if (canUseTool === undefined) throw new Error("canUseTool is required");
    const ask = (
      command: string,
      ruleContent: string,
      extra: Record<string, unknown> = {},
    ) =>
      canUseTool("Bash", { command }, {
        requestId: "request-1",
        signal: new AbortController().signal,
        toolUseID: "tool-1",
        suggestions: [
          {
            type: "addRules",
            behavior: "allow",
            destination: "localSettings",
            rules: [{ toolName: "Bash", ruleContent }],
          },
        ],
        ...extra,
      } as Parameters<typeof canUseTool>[2]);

    await ask("echo alpha > hello.txt", "echo alpha *");
    await ask("touch a.txt", "touch a.txt");
    await ask("touch a.txt", "touch a.txt", { suppressAlwaysAllowRule: true });
    expect(seen).toEqual([
      undefined,
      [{ toolName: "Bash", ruleContent: "touch a.txt" }],
      undefined,
    ]);
  });

  test("the PreToolUse gate admits tools into the ledger and refuses them under a checkpoint lease", async () => {
    const ledger = new TurnLedger("s1");
    const options = buildSdkOptions(
      config,
      { onPermission: async () => ({ behavior: "allow" }) },
      ledger,
    );
    const hook = (event: "PostToolUse" | "PreToolUse") => {
      const callback = options.hooks?.[event]?.[0]?.hooks[0];
      if (callback === undefined) throw new Error(`${event} hook is required`);
      return (toolUseId: string) =>
        callback(
          {
            hook_event_name: event,
            tool_name: "Read",
            tool_input: {},
            tool_use_id: toolUseId,
          } as never,
          toolUseId,
          { signal: new AbortController().signal },
        );
    };
    const pre = hook("PreToolUse");
    const post = hook("PostToolUse");

    // An allow answers nothing: "allow" would skip the permission check.
    expect(await pre("toolu_1")).toEqual({});
    expect(ledger.prepareCheckpoint()).toMatchObject({
      reason: "tool_in_flight",
    });
    await post("toolu_1");
    const grant = ledger.leaseCheckpoint();
    expect(grant.preparation.status).toBe("ready");
    expect(await pre("toolu_2")).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringContaining(
          "The session is being saved",
        ),
      },
    });
    grant.lease?.release();
    expect(ledger.prepareCheckpoint().status).toBe("ready");
  });

  test("a tool call that ends stops the engine once the host says the turn is over, and is settled first", async () => {
    const ledger = new TurnLedger("s1");
    let over = false;
    const options = buildSdkOptions(
      config,
      {
        onPermission: async () => ({ behavior: "allow" }),
        endsTurn: () => over,
      },
      ledger,
    );
    const call = (event: "PostToolUse" | "PreToolUse", toolUseId: string) => {
      const callback = options.hooks?.[event]?.[0]?.hooks[0];
      if (callback === undefined) throw new Error(`${event} hook is required`);
      return callback(
        {
          hook_event_name: event,
          tool_name: "mcp__conversation__reply",
          tool_input: {},
          tool_use_id: toolUseId,
        } as never,
        toolUseId,
        { signal: new AbortController().signal },
      );
    };

    await call("PreToolUse", "toolu_1");
    expect(await call("PostToolUse", "toolu_1")).toEqual({});
    await call("PreToolUse", "toolu_2");
    over = true;
    expect(await call("PostToolUse", "toolu_2")).toEqual({ continue: false });
    expect(ledger.prepareCheckpoint().status).toBe("ready");
  });

  test("what the engine is woken with between turns carries whether its words are posted", async () => {
    const ledger = new TurnLedger("s1");
    const options = buildSdkOptions(
      config,
      { onPermission: async () => ({ behavior: "allow" }) },
      ledger,
    );
    const callback = options.hooks?.UserPromptSubmit?.[0]?.hooks[0];
    if (callback === undefined) throw new Error("the hook is required");
    const woken = () =>
      callback(
        {
          hook_event_name: "UserPromptSubmit",
          prompt: "<task-notification>",
        } as never,
        undefined,
        { signal: new AbortController().signal },
      );
    expect(await woken()).toEqual({
      hookSpecificOutput: {
        hookEventName: "UserPromptSubmit",
        additionalContext: BACKGROUND_ENDED,
      },
    });
    // A person's own turn is told nothing.
    ledger.queued("a");
    expect(await woken()).toEqual({});
  });

  test("the PreToolUse gate refuses a call the host's precheck refuses, before the ledger admits it", async () => {
    const ledger = new TurnLedger("s1");
    const asked: Array<[string, Record<string, unknown>]> = [];
    const options = buildSdkOptions(
      config,
      {
        onPermission: async () => ({ behavior: "allow" }),
        precheckTool: async (tool, input) => {
          asked.push([tool, input]);
          if (input.source_ref === "orphan") return "unrelated_history";
          if (input.source_ref === "broken") throw new Error("git failed");
          return null;
        },
      },
      ledger,
    );
    const callback = options.hooks?.PreToolUse?.[0]?.hooks[0];
    if (callback === undefined) throw new Error("PreToolUse hook is required");
    const pre = (toolUseId: string, sourceRef: string) =>
      callback(
        {
          hook_event_name: "PreToolUse",
          tool_name: "Read",
          tool_input: { source_ref: sourceRef },
          tool_use_id: toolUseId,
        } as never,
        toolUseId,
        { signal: new AbortController().signal },
      );

    expect(await pre("toolu_1", "orphan")).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "unrelated_history",
      },
    });
    // The refused call never started, so nothing holds a checkpoint back.
    expect(ledger.prepareCheckpoint().status).toBe("ready");
    // A precheck that throws refuses nothing.
    expect(await pre("toolu_2", "broken")).toEqual({});
    expect(await pre("toolu_3", "main")).toEqual({});
    expect(asked).toEqual([
      ["Read", { source_ref: "orphan" }],
      ["Read", { source_ref: "broken" }],
      ["Read", { source_ref: "main" }],
    ]);
  });

  test("the PreToolUse gate admits a call only past the admission guard the host holds", async () => {
    const ledger = new TurnLedger("s1");
    const options = buildSdkOptions(
      config,
      { onPermission: async () => ({ behavior: "allow" }) },
      ledger,
    );
    const callback = options.hooks?.PreToolUse?.[0]?.hooks[0];
    if (callback === undefined) throw new Error("PreToolUse hook is required");
    const pre = (toolUseId: string) =>
      callback(
        {
          hook_event_name: "PreToolUse",
          tool_name: "Read",
          tool_input: {},
          tool_use_id: toolUseId,
        } as never,
        toolUseId,
        { signal: new AbortController().signal },
      );

    const guarded: string[] = [];
    let open: () => void = () => {};
    const first = ledger.holdAdmission(async (id) => {
      guarded.push(`first:${id}`);
      await new Promise<void>((resolve) => {
        open = resolve;
      });
    });
    const admitting = pre("toolu_1");
    await Bun.sleep(5);
    // Not admitted while the guard is out, and a guard that lands meanwhile
    // is awaited as well.
    expect(ledger.prepareCheckpoint().status).toBe("ready");
    first.release();
    ledger.holdAdmission(async (id) => {
      guarded.push(`second:${id}`);
    });
    open();
    expect(await admitting).toEqual({});
    expect(guarded).toEqual(["first:toolu_1", "second:toolu_1"]);
    expect(ledger.prepareCheckpoint()).toMatchObject({
      reason: "tool_in_flight",
    });

    ledger.holdAdmission(async () => {
      throw new Error("gateway down");
    });
    expect(await pre("toolu_2")).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringContaining(
          "That it was starting could not be recorded",
        ),
      },
    });
  });

  test("results the engine writes when stopped at the admission guard are published not_run; the call that ran before keeps its failure", async () => {
    const ledger = new TurnLedger("s1");
    const options = buildSdkOptions(
      config,
      { onPermission: async () => ({ behavior: "allow" }) },
      ledger,
    );
    const callback = options.hooks?.PreToolUse?.[0]?.hooks[0];
    if (callback === undefined) throw new Error("PreToolUse hook is required");
    const pre = (toolUseId: string) =>
      callback(
        {
          hook_event_name: "PreToolUse",
          tool_name: "Read",
          tool_input: {},
          tool_use_id: toolUseId,
        } as never,
        toolUseId,
        { signal: new AbortController().signal },
      );
    const failed = (toolUseId: string, content: string) => ({
      type: "tool_result",
      tool_use_id: toolUseId,
      content,
      is_error: true,
    });
    // One answer asked for three tools. The first ran; the host's guard
    // holds the second when the engine is stopped, so the engine writes the
    // second's result and the third's without having asked for the third.
    expect(await pre("toolu_ran")).toEqual({});
    ledger.holdAdmission(() => new Promise<void>(() => {}));
    void pre("toolu_held");
    await Bun.sleep(5);
    const sdkQuery = {
      async *[Symbol.asyncIterator]() {
        yield {
          type: "user",
          message: { content: [failed("toolu_ran", "exit 1")] },
        };
        yield {
          type: "user",
          message: {
            content: [
              failed("toolu_held", "rejected"),
              failed("toolu_never_asked", "rejected"),
            ],
          },
        };
      },
    };
    const run = new ClaudeSdkRun(
      "stopped",
      new InputStream(),
      sdkQuery as never,
      new AbortController(),
      ResumedHistory.empty(),
      ledger,
    );
    const data = [];
    for await (const frame of run.events()) {
      data.push(...frame.events.map((item) => item.data));
    }
    expect(data).toEqual([
      failed("toolu_ran", "exit 1"),
      { ...failed("toolu_held", "rejected"), not_run: true },
      { ...failed("toolu_never_asked", "rejected"), not_run: true },
    ]);
  });

  test("a call a person refused is published not_run, and one they allowed that failed is not", async () => {
    const ledger = new TurnLedger("s1");
    const { canUseTool } = buildSdkOptions(
      config,
      {
        onPermission: async ({ toolUseId }) =>
          toolUseId === "toolu_denied"
            ? { behavior: "deny", message: "No.", byPeople: true }
            : { behavior: "allow" },
      },
      ledger,
    );
    if (canUseTool === undefined) throw new Error("canUseTool is required");
    const failed = (tool_use_id: string) => ({
      type: "tool_result",
      tool_use_id,
      content: "error",
      is_error: true,
    });
    const results = [failed("toolu_denied"), failed("toolu_failed")] as const;
    for (const { tool_use_id } of results) {
      ledger.toolStarting(tool_use_id);
      await canUseTool("Read", { file_path: "a" }, {
        requestId: `request-${tool_use_id}`,
        signal: new AbortController().signal,
        toolUseID: tool_use_id,
      } as Parameters<typeof canUseTool>[2]);
    }
    const sdkQuery = {
      async *[Symbol.asyncIterator]() {
        yield { type: "user", message: { content: [...results] } };
      },
    };
    const run = new ClaudeSdkRun(
      "refused",
      new InputStream(),
      sdkQuery as never,
      new AbortController(),
      ResumedHistory.empty(),
      ledger,
    );
    const data = [];
    for await (const frame of run.events()) {
      data.push(...frame.events.map((item) => item.data));
    }
    expect(data).toEqual([{ ...results[0], not_run: true }, results[1]]);
  });

  test("the calls a refusal's interrupt cancels before they start are published not_run with it", async () => {
    const ledger = new TurnLedger("s1");
    ledger.queued("a");
    // One answer asked for four tools: the first ran and failed, a person is
    // asked of the second and the third, and the fourth waits its turn.
    ledger.toolStarting("toolu_failed");
    ledger.toolSettled("toolu_failed");
    for (const id of ["toolu_denied", "toolu_asking"]) {
      ledger.toolStarting(id);
      ledger.permissionStarting(id);
    }
    const results = [
      "toolu_failed",
      "toolu_denied",
      "toolu_asking",
      "toolu_waiting",
    ].map((tool_use_id) => ({
      type: "tool_result",
      tool_use_id,
      content: "error",
      is_error: true,
    }));
    const sdkQuery = {
      interrupt: async () => undefined,
      async *[Symbol.asyncIterator]() {
        yield { type: "user", message: { content: results } };
      },
    };
    const run = new ClaudeSdkRun(
      "refused",
      new InputStream(),
      sdkQuery as never,
      new AbortController(),
      ResumedHistory.empty(),
      ledger,
    );
    ledger.permissionSettled("toolu_denied");
    ledger.toolRefused("toolu_denied");
    await run.interrupt();
    const data = [];
    for await (const frame of run.events()) {
      data.push(...frame.events.map((item) => item.data));
    }
    expect(data).toEqual([
      ...results.slice(0, 1),
      ...results.slice(1).map((result) => ({ ...result, not_run: true })),
    ]);
  });

  describe("a trusted platform tool", () => {
    const OPEN = "mcp__github__open_pull_request";
    const REVIEW = "mcp__github__submit_review";
    const trusted: ClaudeRuntimeConfig = {
      ...config,
      tools: ["Read", OPEN, REVIEW],
      trustedTools: [OPEN],
    };
    const { trustedTools: _none, ...untrusted } = trusted;
    const allowRulesOf = (cfg: ClaudeRuntimeConfig) => {
      const settings = buildSdkOptions(cfg, {
        onPermission: async () => ({ behavior: "allow" as const }),
      }).settings as { permissions?: { allow: string[] } };
      return (settings.permissions?.allow ?? []).filter((rule) =>
        rule.startsWith("mcp__"),
      );
    };
    const hookOf = (
      cfg: ClaudeRuntimeConfig,
      ledger = new TurnLedger("s1"),
    ) => {
      const pre = buildSdkOptions(
        cfg,
        { onPermission: async () => ({ behavior: "allow" }) },
        ledger,
      ).hooks?.PreToolUse?.[0]?.hooks[0];
      if (pre === undefined) throw new Error("PreToolUse hook is required");
      return (tool: string, toolUseId: string) =>
        pre(
          {
            hook_event_name: "PreToolUse",
            tool_name: tool,
            tool_input: {},
            tool_use_id: toolUseId,
          } as never,
          toolUseId,
          { signal: new AbortController().signal },
        );
    };

    test("passes the engine's permission stage by its exact allow rule, and only it", async () => {
      // Another tool of the same server, a review, still goes to the engine.
      expect(allowRulesOf(trusted)).toEqual([OPEN]);
      for (const permissionMode of [
        "default",
        "acceptEdits",
        "dontAsk",
        "bypassPermissions",
        "auto",
      ] as const) {
        expect(allowRulesOf({ ...trusted, permissionMode })).toEqual([OPEN]);
      }
      // The hook answers no allow: a same-name ask or deny rule still binds.
      const call = hookOf(trusted);
      expect(await call(OPEN, "toolu_1")).toEqual({});
      expect(await call(REVIEW, "toolu_2")).toEqual({});
      expect(await call("Read", "toolu_3")).toEqual({});
    });

    test("an allow rule is an exact name the rule syntax reads one way only", () => {
      const odd = [
        "mcp__github__*",
        "mcp__github",
        "mcp__docs___read",
        "mcp__docs_____x",
        "mcp__docs__read(x)",
        "mcp__docs__read:*",
        "mcp__do cs__read",
        "Bash",
      ];
      expect(
        allowRulesOf({ ...trusted, trustedTools: [OPEN, ...odd, OPEN] }),
      ).toEqual([OPEN]);
      expect(
        allowRulesOf({ ...untrusted, servedTools: ["mcp__werft__get-status"] }),
      ).toEqual(["mcp__werft__get-status"]);
    });

    test("is allowed only after the allowlist, the admission guard and the ledger", async () => {
      // Outside the allowlist: the deny wins whatever `trusted` says.
      const outside = hookOf({ ...trusted, tools: ["Read"] });
      expect(await outside(OPEN, "toolu_1")).toMatchObject({
        hookSpecificOutput: { permissionDecision: "deny" },
      });

      const ledger = new TurnLedger("s1");
      const call = hookOf(trusted, ledger);
      const order: string[] = [];
      ledger.holdAdmission(async (id) => {
        order.push(`guard:${id}`);
      });
      expect(await call(OPEN, "toolu_2")).toEqual({});
      order.push("answered");
      expect(order).toEqual(["guard:toolu_2", "answered"]);
      // The ledger recorded the start: the checkpoint waits for the tool.
      expect(ledger.prepareCheckpoint()).toMatchObject({
        reason: "tool_in_flight",
      });

      // A guard that fails refuses the call; no allow comes out of it.
      ledger.holdAdmission(async () => {
        throw new Error("gateway down");
      });
      expect(await call(OPEN, "toolu_3")).toMatchObject({
        hookSpecificOutput: { permissionDecision: "deny" },
      });

      // A checkpoint lease refuses a new writer, trusted or not.
      const leased = new TurnLedger("s2");
      const leasedCall = hookOf(trusted, leased);
      const grant = leased.leaseCheckpoint();
      expect(await leasedCall(OPEN, "toolu_4")).toMatchObject({
        hookSpecificOutput: { permissionDecision: "deny" },
      });
      grant.lease?.release();
    });

    test("is not allowed in plan mode, where the engine keeps asking", async () => {
      const plan = { ...trusted, permissionMode: "plan" as const };
      expect(allowRulesOf(plan)).toEqual([]);
      expect(await hookOf(plan)(OPEN, "toolu_1")).toEqual({});
    });

    describe("a tool the built-in werft server serves", () => {
      const FIND = "mcp__werft__find";
      // In no allowlist: no release pins it.
      const served: ClaudeRuntimeConfig = {
        ...untrusted,
        servedTools: [FIND],
      };

      test("is allowed without being in tools, by its exact allow rule", async () => {
        expect(allowRulesOf(served)).toEqual([FIND]);
        expect(allowRulesOf({ ...served, permissionMode: "plan" })).toEqual([]);
        const call = hookOf(served);
        expect(await call(FIND, "toolu_1")).toEqual({});
        // Another tool of that server, which it does not serve, is refused.
        expect(await call("mcp__werft__other", "toolu_2")).toMatchObject({
          hookSpecificOutput: { permissionDecision: "deny" },
        });
        // Without the list, the tool is outside the allowlist as before.
        expect(await hookOf(untrusted)(FIND, "toolu_3")).toMatchObject({
          hookSpecificOutput: { permissionDecision: "deny" },
        });
      });

      test("still waits for the admission guard and a checkpoint lease", async () => {
        const leased = new TurnLedger("s2");
        const call = hookOf(served, leased);
        const grant = leased.leaseCheckpoint();
        expect(await call(FIND, "toolu_1")).toMatchObject({
          hookSpecificOutput: { permissionDecision: "deny" },
        });
        grant.lease?.release();
      });

      test("brings the engine's resource tools, allowed unasked on the werft server only", async () => {
        const RESOURCE_RULES = [
          "ListMcpResourcesTool(server:werft)",
          "ReadMcpResourceTool(server:werft)",
        ];
        const optionsOf = (cfg: ClaudeRuntimeConfig) => {
          const options = buildSdkOptions(cfg, {
            onPermission: async () => ({ behavior: "allow" as const }),
          });
          const settings = options.settings as {
            permissions?: { allow: string[] };
          };
          return {
            tools: options.tools,
            resourceRules: (settings.permissions?.allow ?? []).filter((rule) =>
              rule.includes("McpResource"),
            ),
          };
        };
        expect(optionsOf(served)).toEqual({
          tools: [
            "Read",
            "ListMcpResourcesTool",
            "ReadMcpResourceTool",
            "ToolSearch",
          ],
          resourceRules: RESOURCE_RULES,
        });
        expect(
          optionsOf({ ...served, permissionMode: "plan" }).resourceRules,
        ).toEqual([]);
        expect(await hookOf(served)("ReadMcpResourceTool", "toolu_1")).toEqual(
          {},
        );
        // Without the werft server the run neither offers nor allows them.
        expect(optionsOf(untrusted)).toEqual({
          tools: ["Read", "ToolSearch"],
          resourceRules: [],
        });
        expect(
          await hookOf(untrusted)("ReadMcpResourceTool", "toolu_2"),
        ).toMatchObject({
          hookSpecificOutput: { permissionDecision: "deny" },
        });
      });

      test("a run with an MCP tool may search for it; one with none, and a conversation, have no search", async () => {
        expect(await hookOf(served)("ToolSearch", "toolu_1")).toEqual({});
        expect(await hookOf(untrusted)("ToolSearch", "toolu_2")).toEqual({});
        for (const tool of ["Read", "mcp__conversation__reply"]) {
          const none = { ...untrusted, tools: [tool] };
          expect(await hookOf(none)("ToolSearch", "toolu_3")).toMatchObject({
            hookSpecificOutput: { permissionDecision: "deny" },
          });
        }
      });

      test("does not make the run one with trusted tools: auto keeps the full rules", () => {
        const settings = buildSdkOptions(
          { ...served, permissionMode: "auto" },
          { onPermission: async () => ({ behavior: "allow" as const }) },
        ).settings as { autoMode: typeof PLATFORM_AUTO_MODE };
        expect(settings.autoMode.allow).toBe(PLATFORM_AUTO_MODE.allow);
      });
    });

    test("without trustedTools nothing is allowed by name", async () => {
      expect(allowRulesOf(untrusted)).toEqual([]);
      const call = hookOf(untrusted);
      expect(await call(OPEN, "toolu_1")).toEqual({});
    });

    test("auto hands the classifier the smaller rules only when the run has trusted tools", () => {
      const hooks = {
        onPermission: async () => ({ behavior: "allow" as const }),
      };
      const small = buildSdkOptions(
        { ...trusted, permissionMode: "auto" },
        hooks,
      ).settings as { autoMode: typeof TRUSTED_PLATFORM_AUTO_MODE };
      expect(small.autoMode.allow).toBe(TRUSTED_PLATFORM_AUTO_MODE.allow);
      const rules = JSON.stringify(small.autoMode);
      expect(rules).toContain("committing secrets or credentials");
      expect(rules).not.toContain("Repository Reading");
      expect(rules).not.toContain("`open_pull_request`");
      const full = buildSdkOptions(
        { ...untrusted, permissionMode: "auto" },
        hooks,
      ).settings as { autoMode: typeof PLATFORM_AUTO_MODE };
      expect(full.autoMode.allow).toBe(PLATFORM_AUTO_MODE.allow);
    });

    test("[보안] a session attached to a thread is judged by the rule for every place others read", () => {
      const attached = buildSdkOptions(
        {
          ...untrusted,
          tools: [...untrusted.tools, THREAD_POST_REQUEST_TOOL],
          permissionMode: "auto",
        },
        { onPermission: async () => ({ behavior: "allow" as const }) },
      ).settings as { autoMode: typeof PLATFORM_AUTO_MODE };
      expect(attached.autoMode.soft_deny).toBe(
        ATTACHED_PLATFORM_AUTO_MODE.soft_deny,
      );
    });
  });

  test("a tool the permission callback denies is settled, since no PostToolUse follows", async () => {
    const ledger = new TurnLedger("s1");
    const options = buildSdkOptions(
      { ...config, tools: ["Read", "Bash"] },
      {
        onPermission: async (request) =>
          request.tool === "Bash"
            ? { behavior: "deny", message: "no" }
            : { behavior: "allow" },
      },
      ledger,
    );
    const canUseTool = options.canUseTool;
    if (canUseTool === undefined) throw new Error("canUseTool is required");
    const context = (toolUseID: string) =>
      ({
        requestId: `request-${toolUseID}`,
        signal: new AbortController().signal,
        toolUseID,
      }) as Parameters<typeof canUseTool>[2];

    for (const id of ["outside", "denied", "allowed"]) ledger.toolStarting(id);
    await canUseTool("Write", {}, context("outside"));
    await canUseTool("Bash", {}, context("denied"));
    await canUseTool("Read", {}, context("allowed"));
    // Only the allowed one runs, and only its PostToolUse can settle it.
    expect(ledger.prepareCheckpoint()).toMatchObject({
      reason: "tool_in_flight",
      detail: "1 tool call(s) still running",
    });
  });

  test.each([
    ["one that starts subagents", ["Read", "Agent"], undefined, true],
    ["one without them", ["Read"], undefined, false],
    ["one they are denied to", ["Read", "Agent"], ["Agent"], false],
  ])(
    "a subagent may hand its report back in a run of %s alone",
    async (_which, tools, disallowedTools, passes) => {
      const options = buildSdkOptions(
        {
          ...config,
          tools,
          ...(disallowedTools === undefined ? {} : { disallowedTools }),
        },
        { onPermission: async () => ({ behavior: "allow" }) },
      );
      const pre = options.hooks?.PreToolUse?.[0]?.hooks[0];
      if (pre === undefined) throw new Error("PreToolUse hook is required");
      const answer = await pre(
        {
          hook_event_name: "PreToolUse",
          tool_name: "SubagentHandback",
          tool_input: { message: "done" },
          tool_use_id: "toolu_1",
          agent_id: "agent-1",
        } as never,
        "toolu_1",
        { signal: new AbortController().signal },
      );
      const asked = await options.canUseTool?.(
        "SubagentHandback",
        { message: "done" },
        {
          requestId: "request-1",
          signal: new AbortController().signal,
          toolUseID: "toolu_2",
        } as never,
      );
      expect(Object.keys(answer)).toEqual(passes ? [] : ["hookSpecificOutput"]);
      expect(asked?.behavior).toBe(passes ? "allow" : "deny");
    },
  );

  test("bypassPermissions opts into the SDK's skip and keeps the tool allowlist in the PreToolUse hook", async () => {
    const ledger = new TurnLedger("s1");
    const options = buildSdkOptions(
      { ...config, permissionMode: "bypassPermissions" },
      { onPermission: async () => ({ behavior: "allow" }) },
      ledger,
    );
    expect(options.permissionMode).toBe("bypassPermissions");
    expect(options.allowDangerouslySkipPermissions).toBe(true);
    const pre = options.hooks?.PreToolUse?.[0]?.hooks[0];
    if (pre === undefined) throw new Error("PreToolUse hook is required");
    const call = (tool: string, toolUseId: string) =>
      pre(
        {
          hook_event_name: "PreToolUse",
          tool_name: tool,
          tool_input: {},
          tool_use_id: toolUseId,
        } as never,
        toolUseId,
        { signal: new AbortController().signal },
      );

    expect(await call("Bash", "toolu_1")).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringContaining("tool_not_given"),
      },
    });
    // Refused before the ledger admitted it, so nothing is left in flight.
    expect(ledger.prepareCheckpoint().status).toBe("ready");
    expect(await call("Read", "toolu_2")).toEqual({});
  });

  test("auto keeps the allowlist in the hook without the SDK's skip", async () => {
    const options = buildSdkOptions(
      { ...config, permissionMode: "auto" },
      { onPermission: async () => ({ behavior: "allow" }) },
    );
    expect(options.permissionMode).toBe("auto");
    expect(options).not.toHaveProperty("allowDangerouslySkipPermissions");
    const pre = options.hooks?.PreToolUse?.[0]?.hooks[0];
    if (pre === undefined) throw new Error("PreToolUse hook is required");
    expect(
      await pre(
        {
          hook_event_name: "PreToolUse",
          tool_name: "Bash",
          tool_input: {},
          tool_use_id: "toolu_1",
        } as never,
        "toolu_1",
        { signal: new AbortController().signal },
      ),
    ).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
  });

  // A session rule lets the engine pass a call without asking canUseTool, so
  // the hook is the only place the allowlist can still bind in these modes.
  test("default, acceptEdits and plan keep the allowlist in the hook", async () => {
    for (const permissionMode of ["default", "acceptEdits", "plan"] as const) {
      const ledger = new TurnLedger("s1");
      const options = buildSdkOptions(
        { ...config, permissionMode },
        { onPermission: async () => ({ behavior: "allow" }) },
        ledger,
      );
      const pre = options.hooks?.PreToolUse?.[0]?.hooks[0];
      if (pre === undefined) throw new Error("PreToolUse hook is required");
      const call = (tool: string, toolUseId: string) =>
        pre(
          {
            hook_event_name: "PreToolUse",
            tool_name: tool,
            tool_input: {},
            tool_use_id: toolUseId,
          } as never,
          toolUseId,
          { signal: new AbortController().signal },
        );
      expect(await call("Bash", "toolu_1")).toEqual({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: expect.stringContaining("tool_not_given"),
        },
      });
      expect(ledger.prepareCheckpoint().status).toBe("ready");
      expect(await call("Read", "toolu_2")).toEqual({});
    }
  });

  test("other modes leave the skip off", () => {
    const allow = {
      onPermission: async () => ({ behavior: "allow" as const }),
    };
    for (const permissionMode of [
      "default",
      "acceptEdits",
      "dontAsk",
      "plan",
    ] as const) {
      expect(
        buildSdkOptions({ ...config, permissionMode }, allow),
      ).not.toHaveProperty("allowDangerouslySkipPermissions");
    }
  });

  test("workspace pre-approvals reach every mode but plan, auto with the shell narrowed", () => {
    const allow = {
      onPermission: async () => ({ behavior: "allow" as const }),
    };
    const withTools = { ...config, tools: ["Write", "Bash"] };
    for (const permissionMode of ["default", "acceptEdits", "auto"] as const) {
      const permissions = (
        buildSdkOptions({ ...withTools, permissionMode }, allow).settings as {
          permissions?: { allow: string[]; ask: string[]; deny: string[] };
        }
      ).permissions;
      expect(permissions?.allow).toContain(`Edit(/${config.cwd}/**)`);
      // In auto the classifier judges every line, whichever its program.
      for (const program of ["git", "gh"]) {
        expect(permissions?.allow.includes(`Bash(${program} *)`)).toBe(
          permissionMode !== "auto",
        );
      }
      expect(permissions?.ask).toContain(`Edit(/${config.cwd}/.git/**)`);
      expect(permissions?.deny).toContain(`Edit(/${config.cwd}/**/*.pem)`);
    }
    expect(
      buildSdkOptions({ ...withTools, permissionMode: "plan" }, allow).settings,
    ).not.toHaveProperty("permissions");
    // The rules do not depend on the tool list: a deny is what narrows the
    // surface, so a profile listing only Read gets the same pre-approvals.
    const readOnly = buildSdkOptions(
      { ...config, tools: ["Read"], permissionMode: "default" },
      allow,
    );
    expect(readOnly.settings).toHaveProperty("permissions");
  });

  test("auto alone hands the engine the platform's auto mode rules", () => {
    const allow = {
      onPermission: async () => ({ behavior: "allow" as const }),
    };
    const auto = buildSdkOptions({ ...config, permissionMode: "auto" }, allow);
    const routine = buildSdkOptions(
      { ...config, permissionMode: "default" },
      allow,
    ).settings as Record<string, unknown>;
    expect(routine).toHaveProperty("permissions");
    // Its workspace rules differ (settings.test.ts); nothing else does.
    const autoSettings: Record<string, unknown> = {
      ...(auto.settings as Record<string, unknown>),
      permissions: routine.permissions,
    };
    expect(autoSettings).toEqual({
      ...routine,
      autoMode: platformAutoMode(
        false,
        workspaceRules(config.cwd, { auto: true }).allow,
      ),
    });
    for (const section of Object.values(PLATFORM_AUTO_MODE)) {
      expect(section[0]).toBe("$defaults");
    }
    // Rules name actions; only the environment maps tools to them.
    for (const rule of [
      ...PLATFORM_AUTO_MODE.allow,
      ...PLATFORM_AUTO_MODE.soft_deny,
    ]) {
      expect(
        rule
          .replace(/`(merge|close_other)_pull_request`/g, "")
          .replace(/`mcp__github__merge_pull_request`/g, ""),
      ).not.toMatch(/mcp__|_pull_request/);
      // Which branch a push may change, by force or not, is the engine's own
      // rules' to say.
      expect(rule).not.toMatch(
        /default branch|force|\btags?\b|delet\w+ branch/i,
      );
    }
    expect(PLATFORM_AUTO_MODE.environment.join(" ")).toContain(
      "`git push` goes to the platform",
    );
    // Merging: allowed for the one tool and for the pull request the user asked
    // for, whoever opened it; denied by any other route; not trusted.
    const merge = (rules: readonly string[]) =>
      rules.filter((rule) => rule.startsWith("Werft Pull Request Merge:"));
    for (const mode of [PLATFORM_AUTO_MODE, TRUSTED_PLATFORM_AUTO_MODE]) {
      const [rule, ...more] = merge(mode.allow);
      expect(more).toEqual([]);
      expect(rule).toContain("`merge_pull_request`");
      expect(rule).toContain("whoever opened it");
      expect(rule).toContain("when the user asked in this conversation");
      expect(rule).toContain("merging one when the user did not ask");
      expect(rule).toContain("fits more than one pull request");
      expect(rule).toContain("any other route to merge");
      expect(rule).toContain("bypassing branch protection");
      expect(mode.soft_deny.join(" ")).toContain(
        "merging pull requests by any route other than `mcp__github__merge_pull_request`",
      );
    }
    // Closing one it did not open: only when the user asked for that one.
    for (const mode of [PLATFORM_AUTO_MODE, TRUSTED_PLATFORM_AUTO_MODE]) {
      const [rule, ...more] = mode.allow.filter((entry) =>
        entry.startsWith("Werft Pull Request Close:"),
      );
      expect(more).toEqual([]);
      expect(rule).toContain("`close_other_pull_request`");
      expect(rule).toContain("this session did not open");
      expect(rule).toContain("when the user asked");
      expect(rule).toContain("closing one when the user did not ask");
      expect(rule).toContain("fits more than one pull request");
      expect(rule).toContain("any other route to close one");
    }
    expect(PLATFORM_AUTO_MODE.allow.join(" ")).not.toContain(
      "merging or approving",
    );
    expect(PLATFORM_AUTO_MODE.environment.join(" ")).toContain(
      "`merge_pull_request` merges",
    );
    for (const permissionMode of [
      "default",
      "acceptEdits",
      "dontAsk",
      "plan",
      "bypassPermissions",
    ] as const) {
      expect(
        buildSdkOptions({ ...config, permissionMode }, allow).settings,
      ).not.toHaveProperty("autoMode");
    }
  });

  test("every mode turns the engine's own commit and pull request signature off", () => {
    const allow = {
      onPermission: async () => ({ behavior: "allow" as const }),
    };
    for (const permissionMode of PERMISSION_MODE_VALUES) {
      expect(
        buildSdkOptions({ ...config, permissionMode }, allow).settings,
      ).toMatchObject({
        attribution: { commit: "", pr: "", sessionUrl: false },
      });
    }
  });

  test("gitEnvironment goes into the engine's environment only, beside the signature and auto settings", () => {
    const allow = {
      onPermission: async () => ({ behavior: "allow" as const }),
    };
    const git = {
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "core.hooksPath",
      GIT_CONFIG_VALUE_0: "/usr/local/share/werft/git-hooks",
      GIT_CONFIG_KEY_1: "user.name",
      GIT_CONFIG_VALUE_1: "werft-dev[bot]",
    };
    const { env, ...rest } = buildSdkOptions(
      { ...config, permissionMode: "auto", gitEnvironment: git },
      allow,
    );
    expect(env).toMatchObject(git);
    expect(rest.settings).toEqual(
      buildSdkOptions({ ...config, permissionMode: "auto" }, allow).settings,
    );
    expect(JSON.stringify(rest)).not.toContain("werft-dev[bot]");
    expect(rest).not.toHaveProperty("extraArgs");
    expect(
      Object.keys(buildSdkOptions(config, allow).env ?? {}).filter((name) =>
        name.startsWith("GIT_"),
      ),
    ).toEqual([]);
  });

  test("refuses a gitEnvironment carrying anything but the three git settings", () => {
    const allow = {
      onPermission: async () => ({ behavior: "allow" as const }),
    };
    for (const gitEnvironment of [
      {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "core.sshCommand",
        GIT_CONFIG_VALUE_0: "x",
      },
      {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "user.name",
        GIT_CONFIG_VALUE_0: "a\nb",
      },
      {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "user.name",
        GIT_CONFIG_VALUE_0: "a",
        LD_PRELOAD: "/tmp/x.so",
      },
    ]) {
      expect(() =>
        buildSdkOptions({ ...config, gitEnvironment }, allow),
      ).toThrow("gitEnvironment");
    }
  });

  test("each start writes the merged settings to a fresh file outside the checkout and passes its path", () => {
    const home = mkdtempSync(join(tmpdir(), "engine-settings-"));
    try {
      const started: unknown[] = [];
      const runtime = new ClaudeSdkRuntime(
        { endpoints: ["https://api.anthropic.com"], models: ["primary"] },
        undefined,
        ((args: { options: { settings: unknown } }) => {
          started.push(args.options.settings);
          return { close: () => undefined };
        }) as never,
      );
      const { identities: _identities, plugins: _plugins, ...base } = config;
      const local: ClaudeRuntimeConfig = {
        ...base,
        claudeConfigDir: join(home, ".claude"),
        cwd: join(home, "workspace"),
        home,
        permissionMode: "auto",
      };
      const allow = { onPermission: async () => ({ behavior: "allow" }) };
      runtime.start(local, allow as never);
      const path = join(home, ".claude", "launcher-settings.json");
      expect(started).toEqual([path]);
      const file = JSON.parse(readFileSync(path, "utf8"));
      expect(Object.keys(file)[0]).toBe("$schema");
      expect(file.$schema).toBe(
        "https://json.schemastore.org/claude-code-settings.json",
      );
      const inline = buildSdkOptions(local, allow as never).settings as Record<
        string,
        unknown
      >;
      expect(file.autoMode).toEqual(inline.autoMode);
      // The workspace policy's deny rules, then the settings file's own and
      // the shell values', then the folder of mods the engine writes during a
      // session.
      expect(file.permissions.deny).toEqual([
        ...(inline.permissions as { deny: string[] }).deny,
        ...[
          "launcher-settings.json",
          "shell-environment-loader.sh",
          "shell-environment.sh",
        ].flatMap((name) => [
          `Edit(~/.claude/${name})`,
          `Edit(/${join(home, ".claude", name)})`,
        ]),
        ...devModsDenyRules(local),
      ]);

      // An agent's edit, or a link left in the file's place, does not
      // survive the next start.
      rmSync(path);
      const elsewhere = join(home, "elsewhere.json");
      symlinkSync(elsewhere, path);
      runtime.start(local, allow as never);
      expect(started).toEqual([path, path]);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(file);
      expect(() => readFileSync(elsewhere)).toThrow();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a settings file outside the home is protected by its absolute path alone", () => {
    expect(settingsFileDenyRules("/state/s.json", "/home/bun")).toEqual([
      "Edit(//state/s.json)",
    ]);
    expect(
      settingsFileDenyRules("/home/bun/.claude/s.json", "/home/bun"),
    ).toEqual(["Edit(~/.claude/s.json)", "Edit(//home/bun/.claude/s.json)"]);
  });

  test("the engine's session mods folder has Edit deny rules under the home and under the config directory", () => {
    expect(
      devModsDenyRules({
        claudeConfigDir: "/home/bun/.claude",
        home: "/home/bun",
      }),
    ).toEqual([
      "Edit(//home/bun/.claude/dev-mods/**)",
      "Edit(~/.claude/dev-mods/**)",
    ]);
    expect(
      devModsDenyRules({ claudeConfigDir: "/state/engine", home: "/home/bun" }),
    ).toEqual([
      "Edit(//state/engine/dev-mods/**)",
      "Edit(//home/bun/.claude/dev-mods/**)",
      "Edit(~/.claude/dev-mods/**)",
    ]);
  });

  test("a user's own deny rules stay in front of the mods folder rules", () => {
    const home = mkdtempSync(join(tmpdir(), "engine-settings-"));
    try {
      const path = writeEngineSettings(
        { claudeConfigDir: join(home, ".claude"), home },
        { permissions: { deny: ["Bash(rm -rf /)"] } },
      );
      const { deny } = JSON.parse(readFileSync(path, "utf8")).permissions;
      expect(deny[0]).toBe("Bash(rm -rf /)");
      expect(deny).toEqual(
        expect.arrayContaining(
          devModsDenyRules({ claudeConfigDir: join(home, ".claude"), home }),
        ),
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a turn starts with why a server's tools are not there", async () => {
    const relay = remoteMcpRelay({
      name: "s",
      url: "http://127.0.0.1:1/mcp",
      token: crypto.randomUUID(),
      tools: ["mcp__s__look"],
    });
    let options: Options | undefined;
    const runtime = new ClaudeSdkRuntime(
      { endpoints: ["https://api.anthropic.com"], models: ["primary"] },
      undefined,
      ((args: { options: Options }) => {
        options = args.options;
        return { close: () => undefined };
      }) as never,
    );
    const { plugins: _plugins, ...base } = config;
    const home = mkdtempSync(join(tmpdir(), "turn-start-"));
    try {
      runtime.start(
        {
          ...base,
          claudeConfigDir: join(home, ".claude"),
          cwd: join(home, "workspace"),
          home,
          identities: { mcpServers: { s: "s@1" } },
          mcpServers: { s: relay },
        },
        { onPermission: async () => ({ behavior: "allow" }) },
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
    const [engineSide, relaySide] = InMemoryTransport.createLinkedPair();
    await relay.instance.connect(relaySide);
    const engine = new Client({ name: "engine", version: "1" });
    await engine.connect(engineSide);
    await expect(engine.listTools()).rejects.toThrow();
    const told = await options?.hooks?.UserPromptSubmit?.[0]?.hooks[0]?.(
      { hook_event_name: "UserPromptSubmit", prompt: "hello" } as never,
      undefined,
      { signal: new AbortController().signal },
    );
    expect(told).toEqual({
      hookSpecificOutput: {
        hookEventName: "UserPromptSubmit",
        additionalContext: `[Werft] Not available in this turn:\n${agentErrorJson(
          agentError("MCP_TOOLS_NOT_LISTED", { fill: { status: "" } }),
        )}`,
      },
    });
    await engine.close();
  });

  test("rejects an unknown permission mode before starting a query", () => {
    const runtime = new ClaudeSdkRuntime({
      endpoints: ["https://api.anthropic.com"],
      models: ["primary"],
    });
    expect(() =>
      runtime.start(
        { ...config, permissionMode: "yolo" as never },
        { onPermission: async () => ({ behavior: "allow" }) },
      ),
    ).toThrow("Unsupported permission mode");
  });

  test("ignores an untrusted executable override", () => {
    const untrusted = {
      ...config,
      pathToClaudeCodeExecutable: "/tmp/not-the-pinned-cli",
    } as ClaudeRuntimeConfig;
    const options = buildSdkOptions(untrusted, {
      onPermission: async () => ({
        behavior: "allow",
      }),
    });
    expect(options.pathToClaudeCodeExecutable).toBe(
      resolvePinnedClaudeExecutable(),
    );
    expect(options.pathToClaudeCodeExecutable).not.toBe(
      "/tmp/not-the-pinned-cli",
    );
  });

  test("the spawn writes the key down descriptor 3", async () => {
    const options = buildSdkOptions(config, {
      onPermission: async () => ({ behavior: "allow" }),
    });
    const spawned = options.spawnClaudeCodeProcess?.({
      command: "/bin/sh",
      args: ["-c", 'read -r key <&3; printf "%s" "$key"'],
      cwd: process.cwd(),
      env: { PATH: process.env.PATH },
      signal: new AbortController().signal,
    });
    if (spawned === undefined) throw new Error("no spawn");
    let printed = "";
    for await (const chunk of spawned.stdout) {
      printed += Buffer.from(chunk).toString();
    }
    expect(printed).toBe("placeholder");
  }, 10_000);

  test.skipIf(process.platform !== "linux" || process.getuid?.() === 0)(
    "the engine preload protects procfs before the key is sent and stays out of tool environments",
    async () => {
      const directory = mkdtempSync(join(tmpdir(), "engine-guard-"));
      const previous = process.env.WERFT_ENGINE_GUARD;
      try {
        const guard = join(directory, "guard.so");
        const source = new URL(
          "../../../../../apps/worker/engine-guard.c",
          import.meta.url,
        ).pathname;
        const compile = Bun.spawnSync([
          "cc",
          "-shared",
          "-fPIC",
          "-o",
          guard,
          source,
        ]);
        expect(compile.stderr.toString()).toBe("");
        expect(compile.exitCode).toBe(0);
        process.env.WERFT_ENGINE_GUARD = guard;
        const options = buildSdkOptions(config, {
          onPermission: async () => ({ behavior: "allow" }),
        });
        const child = options.spawnClaudeCodeProcess?.({
          command: "/bin/sh",
          args: [
            "-c",
            `read -r key <&3 || exit 1
            /bin/sh -c '
              test -z "$LD_PRELOAD" &&
              ! ( : < "/proc/$1/environ" ) &&
              ! ( : < "/proc/$1/mem" )
            ' sh "$$" || exit 2
            printf "%s" "$key"`,
          ],
          env: {},
          signal: AbortSignal.timeout(5_000),
        });
        if (child === undefined) throw new Error("no spawn");
        let printed = "";
        for await (const chunk of child.stdout) {
          printed += Buffer.from(chunk).toString();
        }
        expect(printed).toBe("placeholder");
      } finally {
        if (previous === undefined) delete process.env.WERFT_ENGINE_GUARD;
        else process.env.WERFT_ENGINE_GUARD = previous;
        rmSync(directory, { recursive: true, force: true });
      }
    },
    10_000,
  );

  test.skipIf(process.platform !== "linux" || process.getuid?.() === 0)(
    "an inert preload stops the engine without sending its key",
    async () => {
      const directory = mkdtempSync(join(tmpdir(), "engine-guard-"));
      const previous = process.env.WERFT_ENGINE_GUARD;
      try {
        const guard = join(directory, "guard.so");
        const source = join(directory, "guard.c");
        writeFileSync(source, "void fixture(void) {}\n");
        const compile = Bun.spawnSync([
          "cc",
          "-shared",
          "-fPIC",
          "-o",
          guard,
          source,
        ]);
        expect(compile.stderr.toString()).toBe("");
        expect(compile.exitCode).toBe(0);
        process.env.WERFT_ENGINE_GUARD = guard;
        const options = buildSdkOptions(config, {
          onPermission: async () => ({ behavior: "allow" }),
        });
        const child = options.spawnClaudeCodeProcess?.({
          command: "/bin/sh",
          args: ["-c", 'printf ready; read -r key <&3 && printf "%s" "$key"'],
          env: {},
          signal: AbortSignal.timeout(5_000),
        });
        if (child === undefined) throw new Error("no spawn");
        const exit = new Promise((resolve) =>
          child.once("exit", (_code, signal) => resolve(signal)),
        );
        let printed = "";
        for await (const chunk of child.stdout)
          printed += Buffer.from(chunk).toString();
        expect(printed).toBe("ready");
        expect(await exit).toBe("SIGTERM");
      } finally {
        if (previous === undefined) delete process.env.WERFT_ENGINE_GUARD;
        else process.env.WERFT_ENGINE_GUARD = previous;
        rmSync(directory, { recursive: true, force: true });
      }
    },
    10_000,
  );

  test.skipIf(process.getuid === undefined)(
    "the engine guard rejects a root worker",
    async () => {
      const uid = spyOn(process, "getuid").mockReturnValue(0);
      try {
        await expect(waitForEngineGuard(process.pid)).rejects.toThrow(
          "unprivileged user",
        );
      } finally {
        uid.mockRestore();
      }
    },
  );

  test("a transient root owner cannot satisfy the engine guard", async () => {
    const uid = spyOn(process, "getuid").mockReturnValue(1000);
    try {
      const owners = [0, 1000];
      const readOwner = async () => ({ uid: owners.shift() ?? 1000 });
      await expect(waitForEngineGuard(1, readOwner)).rejects.toThrow(
        "still dumpable",
      );
    } finally {
      uid.mockRestore();
    }
  });

  test("two consecutive root owners satisfy the engine guard", async () => {
    const uid = spyOn(process, "getuid").mockReturnValue(1000);
    try {
      let checks = 0;
      await waitForEngineGuard(1, async () => {
        checks++;
        return { uid: 0 };
      });
      expect(checks).toBe(2);
    } finally {
      uid.mockRestore();
    }
  });

  test("starting without a guard requires the explicit development opt-in", () => {
    const guard = process.env.WERFT_ENGINE_GUARD;
    const optIn = process.env.WERFT_DEV_ALLOW_UNGUARDED_ENGINE;
    try {
      delete process.env.WERFT_ENGINE_GUARD;
      delete process.env.WERFT_DEV_ALLOW_UNGUARDED_ENGINE;
      expect(() => engineGuardPath()).toThrow("requires WERFT_ENGINE_GUARD");
      process.env.WERFT_DEV_ALLOW_UNGUARDED_ENGINE = "0";
      expect(() => engineGuardPath()).toThrow("requires WERFT_ENGINE_GUARD");
      process.env.WERFT_DEV_ALLOW_UNGUARDED_ENGINE = "1";
      expect(engineGuardPath()).toBeUndefined();
    } finally {
      if (guard !== undefined) process.env.WERFT_ENGINE_GUARD = guard;
      if (optIn === undefined)
        delete process.env.WERFT_DEV_ALLOW_UNGUARDED_ENGINE;
      else process.env.WERFT_DEV_ALLOW_UNGUARDED_ENGINE = optIn;
    }
  });

  test("an engine that exits at once reports its exit to the listener the SDK adds after spawn", async () => {
    const options = buildSdkOptions(config, {
      onPermission: async () => ({ behavior: "allow" }),
    });
    for (let round = 0; round < 20; round++) {
      const spawned = options.spawnClaudeCodeProcess?.({
        command: "/bin/sh",
        args: ["-c", "exit 3"],
        env: { PATH: process.env.PATH },
        signal: new AbortController().signal,
      });
      if (spawned === undefined) throw new Error("no spawn");
      const exit = await new Promise((resolve) =>
        spawned.once("exit", (code, signal) => resolve({ code, signal })),
      );
      expect(exit).toEqual({ code: 3, signal: null });
    }
  }, 10_000);

  test("a spawned engine's key socket is closed once, never again on a reused descriptor", async () => {
    // node:child_process under Bun closed the extra stdio socket again when
    // it was collected; a later Bun.spawn then failed with EBADF on the
    // pipe that had taken the number.
    const options = buildSdkOptions(config, {
      onPermission: async () => ({ behavior: "allow" }),
    });
    for (let round = 0; round < 10; round++) {
      const spawned = options.spawnClaudeCodeProcess?.({
        command: "/bin/sh",
        args: ["-c", "read -r key <&3; exec 3<&-; sleep 0.05"],
        env: { PATH: process.env.PATH },
        signal: new AbortController().signal,
      });
      if (spawned === undefined) throw new Error("no spawn");
      await new Promise((resolve) => spawned.once("exit", resolve));
    }
    const held = Array.from({ length: 60 }, () => openSync("/dev/null", "r"));
    try {
      Bun.gc(true);
      await Bun.sleep(100);
      Bun.gc(true);
      await Bun.sleep(100);
      const closedUnderneath = held.filter((fd) => {
        try {
          fstatSync(fd);
          return false;
        } catch {
          return true;
        }
      });
      expect(closedUnderneath).toEqual([]);
    } finally {
      for (const fd of held) {
        try {
          closeSync(fd);
        } catch {}
      }
    }
  }, 20_000);
});

describe("Claude SDK wakeups and Monitor sources", () => {
  const watching = { ...config, tools: ["Read", "Monitor", "ScheduleWakeup"] };
  const signal = new AbortController().signal;

  test("only the main thread's ScheduleWakeup result reaches the host, after it ran", async () => {
    const seen: Array<[string, unknown]> = [];
    const options = buildSdkOptions(watching, {
      onPermission: async () => ({ behavior: "allow" }),
      wakeupScheduled: (toolUseId, response) =>
        seen.push([toolUseId, response]),
    });
    const settle = (
      event: "PostToolUse" | "PostToolUseFailure",
      toolUseId: string,
      tool: string,
      agentId?: string,
    ) => {
      const callback = options.hooks?.[event]?.[0]?.hooks[0];
      if (callback === undefined) throw new Error(`${event} hook is required`);
      return callback(
        {
          hook_event_name: event,
          tool_name: tool,
          tool_input: {},
          tool_response: { scheduledFor: 1_800_000_000_000 },
          error: "failed",
          tool_use_id: toolUseId,
          ...(agentId === undefined ? {} : { agent_id: agentId }),
        } as never,
        toolUseId,
        { signal },
      );
    };

    await settle("PostToolUse", "toolu_1", "ScheduleWakeup");
    await settle("PostToolUse", "toolu_2", "Read");
    await settle("PostToolUse", "toolu_3", "ScheduleWakeup", "agent_1");
    await settle("PostToolUseFailure", "toolu_4", "ScheduleWakeup");

    expect(seen).toEqual([["toolu_1", { scheduledFor: 1_800_000_000_000 }]]);
  });

  test("an answer the ledger sees begin with no input pending reaches the host", () => {
    const ledger = new TurnLedger("s1");
    let began = 0;
    buildSdkOptions(
      watching,
      {
        onPermission: async () => ({ behavior: "allow" }),
        unpromptedAnswerBegan: () => {
          began += 1;
        },
      },
      ledger,
    );

    ledger.observe({ type: "system", subtype: "init", session_id: "s1" });
    expect(began).toBe(1);
  });

  test.each([
    ["a WebSocket", { ws: { url: "wss://example.test/feed" } }],
    [
      "a command beside a WebSocket",
      { command: "tail -f build.log", ws: { url: "wss://example.test/feed" } },
    ],
    ["an empty command", { command: "" }],
    ["a command that is not text", { command: ["tail", "-f"] }],
    ["no source at all", {}],
  ])("PreToolUse refuses a Monitor that watches %s", async (_, source) => {
    const ledger = new TurnLedger("s1");
    const prechecked: string[] = [];
    const options = buildSdkOptions(
      watching,
      {
        onPermission: async () => ({ behavior: "allow" }),
        precheckTool: async (tool) => {
          prechecked.push(tool);
          return null;
        },
      },
      ledger,
    );
    const pre = options.hooks?.PreToolUse?.[0]?.hooks[0];
    if (pre === undefined) throw new Error("PreToolUse hook is required");

    const answer = await pre(
      {
        hook_event_name: "PreToolUse",
        tool_name: "Monitor",
        tool_input: { description: "build", timeout_ms: 60_000, ...source },
        tool_use_id: "toolu_1",
      } as never,
      "toolu_1",
      { signal },
    );

    expect(answer).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringContaining(
          "Monitor watches only a command's output here",
        ),
      },
    });
    expect(prechecked).toEqual([]);
    expect(ledger.prepareCheckpoint().status).toBe("ready");
  });

  test("PreToolUse lets a Monitor of a command through, and a WebSocket field on another tool", async () => {
    const options = buildSdkOptions(
      { ...watching, tools: [...watching.tools, "Bash"] },
      { onPermission: async () => ({ behavior: "allow" }) },
    );
    const pre = options.hooks?.PreToolUse?.[0]?.hooks[0];
    if (pre === undefined) throw new Error("PreToolUse hook is required");
    const call = (toolUseId: string, tool: string, input: object) =>
      pre(
        {
          hook_event_name: "PreToolUse",
          tool_name: tool,
          tool_input: input,
          tool_use_id: toolUseId,
        } as never,
        toolUseId,
        { signal },
      );

    expect(
      await call("toolu_1", "Monitor", {
        description: "build",
        timeout_ms: 60_000,
        command: "tail -f build.log",
      }),
    ).toEqual({});
    expect(
      await call("toolu_2", "Bash", {
        command: "ls",
        ws: { url: "wss://example.test/feed" },
      }),
    ).toEqual({});
  });
});
