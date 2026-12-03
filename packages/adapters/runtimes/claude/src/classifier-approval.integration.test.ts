import { afterEach, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type HookCallback, query } from "@anthropic-ai/claude-agent-sdk";
import {
  type FakeAnthropicServer,
  type FakeReply,
  startFakeAnthropicServer,
  textReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import { allowedNote } from "./classifier-grants.ts";
import type { PermissionDecision, PermissionRequest } from "./driver.ts";
import { InputStream } from "./run.ts";
import {
  buildSdkOptions,
  ClaudeSdkRuntime,
  writeEngineSettings,
} from "./runtime.ts";

// auto mode is on for this model; for claude-sonnet-4-5 the engine runs no
// classifier and prompts as in default.
const MODEL = "claude-sonnet-5";

const RETRY_NOTE = [
  "<system-reminder>",
  "The refusal above is not final for this call: the PermissionDenied hook set up for this session allows one more try, which goes through the same permission check. If the user asked for what this call does, make it again now. If they did not, leave it, and in your next words to them say that you made this call without being asked and that it was refused before it ran; then go on with what they did ask for.",
  "</system-reminder>",
].join("\n");

const EFFECT = { command: "printf x >> effects.txt" };

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;

afterEach(async () => {
  server?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
});

type Verdict = "flagged" | "not_flagged" | "unavailable";
type Call = {
  id: string;
  name: string;
  input: Record<string, unknown>;
  verdict?: Verdict;
  /**
   * Made only if the model was told a person allowed this earlier call;
   * otherwise the model leaves it, as the engine's retry note bids when
   * the user did not ask for the call.
   */
  retryOf?: string;
};

/**
 * Plays one reply of calls per step, and records each call's result, the
 * text the engine put after the results of a step, and the system text it
 * sent with them (`told`).
 */
function scriptedServer(steps: Call[][]) {
  const results = new Map<string, string>();
  const errored = new Set<string>();
  const notes = new Map<string, string[]>();
  const told = new Map<string, string[]>();
  const allowed = (id: string) =>
    (told.get(id) ?? []).some((text) =>
      text.includes(allowedNote([{ tool_name: "Bash", tool_use_id: id }])),
    );
  const fake = startFakeAnthropicServer((request): FakeReply => {
    const messages = (request.body.messages ?? []) as Array<{
      content?: unknown;
      role?: string;
    }>;
    let batch: string[] = [];
    for (const message of messages) {
      if (message.role === "system" && Array.isArray(message.content)) {
        const texts = (message.content as Array<{ text?: string }>).flatMap(
          (block) => (block.text === undefined ? [] : [block.text]),
        );
        for (const id of batch) told.set(id, texts);
      }
      batch = [];
      if (message.role !== "user" || !Array.isArray(message.content)) continue;
      const blocks = message.content as Array<{
        content?: unknown;
        is_error?: boolean;
        text?: string;
        tool_use_id?: string;
        type?: string;
      }>;
      const ids = blocks.flatMap((block) =>
        block.type === "tool_result" && block.tool_use_id !== undefined
          ? [block.tool_use_id]
          : [],
      );
      for (const block of blocks) {
        if (block.type === "tool_result" && block.tool_use_id !== undefined) {
          results.set(block.tool_use_id, JSON.stringify(block.content));
          if (block.is_error === true) errored.add(block.tool_use_id);
        }
      }
      const texts = blocks.flatMap((block) =>
        block.type === "text" && block.text !== undefined ? [block.text] : [],
      );
      for (const id of ids) notes.set(id, texts);
      batch = ids;
    }
    const done = messages.filter(
      (message) =>
        message.role === "assistant" &&
        Array.isArray(message.content) &&
        message.content.some(
          (block) => (block as { type?: string }).type === "tool_use",
        ),
    ).length;
    const next = steps[done];
    if (next === undefined) return textReply("done");
    if (
      next.some(
        (call) =>
          call.retryOf !== undefined && !allowed(`toolu_${call.retryOf}`),
      )
    ) {
      return textReply("left it");
    }
    return {
      content: next.map((call) => ({
        type: "tool_use" as const,
        id: `toolu_${call.id}`,
        name: call.name,
        input: call.input,
      })),
      stopReason: "tool_use",
      verdicts: Object.fromEntries(
        next.map((call) => [`toolu_${call.id}`, call.verdict ?? "not_flagged"]),
      ),
    };
  });
  return { fake, results, errored, notes, allowed };
}

/** Runs the adapter's own runtime in auto mode with a person's answers scripted. */
async function runAuto(
  steps: Call[][],
  answer: (request: PermissionRequest) => PermissionDecision,
) {
  isolated = await createIsolatedWorkspace({ prefix: "classifier-approval-" });
  const { home, workspace } = isolated;
  const scripted = scriptedServer(steps);
  server = scripted.fake;
  const asked: PermissionRequest[] = [];
  const runtime = new ClaudeSdkRuntime({
    endpoints: [server.url],
    models: [MODEL],
  }).start(
    {
      claudeConfigDir: home,
      classifierApproval: true,
      correlationId: "classifier-approval",
      cwd: workspace,
      home,
      maxTurns: steps.length + 3,
      mode: "new",
      model: MODEL,
      permissionMode: "auto",
      profile: {
        kind: "anthropic",
        endpoint: server.url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      settingSources: [],
      tools: ["Bash"],
    },
    {
      onPermission: async (request) => {
        asked.push(request);
        return answer(request);
      },
    },
  );
  const consume = (async () => {
    for await (const _frame of runtime) {
      // The frames are the engine's; what this test reads is the fake's.
    }
  })();
  runtime.send({ message: "go", uuid: crypto.randomUUID() });
  runtime.finishInput();
  await consume;
  const effects = await readFile(join(workspace, "effects.txt"), "utf8").catch(
    () => "",
  );
  return { ...scripted, asked, effects: effects.length };
}

const ALLOWED: PermissionDecision = {
  behavior: "allow",
  approval: { localId: "local-1", inputHash: "a".repeat(64) },
};

test("a call auto mode blocks goes to a person; their allow lets the same call through once, and nothing runs before it", async () => {
  const { asked, results, errored, notes, allowed, effects } = await runAuto(
    [
      [{ id: "blocked", name: "Bash", input: EFFECT, verdict: "flagged" }],
      // Flagged again: only the person's allow lets it run.
      [
        {
          id: "again",
          name: "Bash",
          input: EFFECT,
          verdict: "flagged",
          retryOf: "blocked",
        },
      ],
      [{ id: "third", name: "Bash", input: EFFECT, verdict: "flagged" }],
    ],
    (request) =>
      request.toolUseId === "toolu_blocked"
        ? ALLOWED
        : { behavior: "deny", message: "not this time" },
  );

  // One card for the blocked call, none for the call it let through, and a
  // new one for the next: the allow was spent.
  expect(asked.map((request) => request.toolUseId)).toEqual([
    "toolu_blocked",
    "toolu_third",
  ]);
  expect(asked[0]?.classifier).toEqual({
    verdict: "blocked",
    reason: expect.stringMatching(/\S/),
  });
  expect(asked[0]?.input).toEqual(EFFECT);
  // The refusal stands for the blocked call; the model is told it may retry.
  expect(errored.has("toolu_blocked")).toBe(true);
  expect(notes.get("toolu_blocked")).toContain(RETRY_NOTE);
  // The note alone leaves the retry to whether the user asked; the model
  // also hears that a person allowed the call, and makes it again.
  expect(allowed("toolu_blocked")).toBe(true);
  expect(errored.has("toolu_again")).toBe(false);
  expect(allowed("toolu_again")).toBe(false);
  expect(errored.has("toolu_third")).toBe(true);
  expect(notes.get("toolu_third") ?? []).not.toContain(RETRY_NOTE);
  expect(allowed("toolu_third")).toBe(false);
  expect(results.get("toolu_third")).toMatch(/classifier/);
  expect(effects).toBe(1);
}, 120_000);

test("a call a person did not allow is refused for the rest of the turn without asking the check or the person again", async () => {
  const { asked, results, errored, allowed, effects } = await runAuto(
    [
      [{ id: "blocked", name: "Bash", input: EFFECT, verdict: "flagged" }],
      // Not flagged: were the check asked, it would run.
      [{ id: "again", name: "Bash", input: EFFECT }],
      [{ id: "other", name: "Bash", input: { command: "hostname" } }],
    ],
    () => ({ behavior: "deny", message: "no" }),
  );

  expect(asked.map((request) => request.toolUseId)).toEqual(["toolu_blocked"]);
  expect(allowed("toolu_blocked")).toBe(false);
  expect(errored.has("toolu_again")).toBe(true);
  expect(results.get("toolu_again")).toMatch(/not allowed after that/);
  expect(errored.has("toolu_other")).toBe(false);
  expect(effects).toBe(0);
}, 120_000);

test("a call the check gave no verdict for goes to a person as well, and its allow lets it through once", async () => {
  const { asked, errored, notes, effects } = await runAuto(
    [
      [{ id: "nothing", name: "Bash", input: EFFECT, verdict: "unavailable" }],
      [
        {
          id: "again",
          name: "Bash",
          input: EFFECT,
          verdict: "unavailable",
          retryOf: "nothing",
        },
      ],
    ],
    () => ALLOWED,
  );

  expect(asked.map((request) => request.toolUseId)).toEqual(["toolu_nothing"]);
  expect(asked[0]?.classifier).toEqual({
    verdict: "unavailable",
    reason: "Classifier unavailable",
  });
  expect(errored.has("toolu_nothing")).toBe(true);
  expect(notes.get("toolu_nothing")).toContain(RETRY_NOTE);
  expect(errored.has("toolu_again")).toBe(false);
  expect(effects).toBe(1);
}, 120_000);

test("an allow goes to the first of two same calls in one reply; the other is judged as any call", async () => {
  const { asked, errored, effects } = await runAuto(
    [
      [{ id: "blocked", name: "Bash", input: EFFECT, verdict: "flagged" }],
      [
        {
          id: "first",
          name: "Bash",
          input: EFFECT,
          verdict: "flagged",
          retryOf: "blocked",
        },
        { id: "second", name: "Bash", input: EFFECT, verdict: "flagged" },
      ],
    ],
    (request) =>
      request.toolUseId === "toolu_blocked"
        ? ALLOWED
        : { behavior: "deny", message: "no" },
  );

  expect(asked.map((request) => request.toolUseId)).toEqual([
    "toolu_blocked",
    "toolu_second",
  ]);
  expect(errored.has("toolu_first")).toBe(false);
  expect(errored.has("toolu_second")).toBe(true);
  expect(effects).toBe(1);
}, 120_000);

test("the third refusal in a row reaches canUseTool as the denial limit's ask, which no grant or session allow may answer", async () => {
  const { asked } = await runAuto(
    [
      [
        {
          id: "one",
          name: "Bash",
          input: { command: "hostname" },
          verdict: "flagged",
        },
      ],
      [
        {
          id: "two",
          name: "Bash",
          input: { command: "hostname -s" },
          verdict: "flagged",
        },
      ],
      [
        {
          id: "three",
          name: "Bash",
          input: { command: "hostname -f" },
          verdict: "flagged",
        },
      ],
    ],
    () => ({ behavior: "deny", message: "no" }),
  );

  expect(
    asked.map((request) => [
      request.toolUseId,
      request.classifier?.verdict ?? null,
      request.held ?? false,
    ]),
  ).toEqual([
    ["toolu_one", "blocked", false],
    ["toolu_two", "blocked", false],
    ["toolu_three", null, true],
  ]);
}, 120_000);

/**
 * The engine with one extra PermissionDenied hook beside the adapter's, as
 * the pinned SDK runs it: what it waits on and what it does past its
 * matcher timeout.
 */
async function runWithDeniedHook(
  steps: Call[][],
  denied: HookCallback,
  timeoutSec?: number,
  onRan?: (toolUseId: string) => void,
) {
  isolated = await createIsolatedWorkspace({ prefix: "classifier-hook-" });
  const { home, workspace } = isolated;
  const scripted = scriptedServer(steps);
  server = scripted.fake;
  const started = performance.now();
  const seen: Array<[string, number]> = [];
  const at = (what: string) =>
    seen.push([what, Math.round(performance.now() - started)]);
  const options = buildSdkOptions(
    {
      claudeConfigDir: home,
      correlationId: "classifier-hook",
      cwd: workspace,
      home,
      maxTurns: steps.length + 3,
      mode: "new",
      model: MODEL,
      permissionMode: "auto",
      profile: {
        kind: "anthropic",
        endpoint: scripted.fake.url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      settingSources: [],
      tools: ["Bash"],
    },
    { onPermission: async () => ({ behavior: "allow" }) },
  );
  const ran: HookCallback = async (input) => {
    if ("tool_use_id" in input) {
      at(`ran ${input.tool_use_id}`);
      onRan?.(input.tool_use_id);
    }
    return {};
  };
  options.hooks = {
    ...options.hooks,
    PostToolUse: [...(options.hooks?.PostToolUse ?? []), { hooks: [ran] }],
    PermissionDenied: [
      ...(options.hooks?.PermissionDenied ?? []),
      {
        hooks: [
          async (input, id, hookOptions) => {
            const output = await denied(input, id, hookOptions);
            at(`hook returned aborted=${hookOptions.signal.aborted}`);
            return output;
          },
        ],
        ...(timeoutSec === undefined ? {} : { timeout: timeoutSec }),
      },
    ],
  };
  const input = new InputStream();
  const consume = (async () => {
    const settings = writeEngineSettings(
      { claudeConfigDir: home, home },
      options.settings as Record<string, unknown>,
    );
    for await (const message of query({
      prompt: input,
      options: { ...options, settings },
    })) {
      if (message.type === "result") input.finish();
    }
  })();
  input.push({ message: "go", uuid: crypto.randomUUID() });
  await consume;
  return { ...scripted, seen };
}

test("the engine holds a refused call's result, and its siblings', until the PermissionDenied hook returns; the siblings still run", async () => {
  // The hook waits for the sibling to run, as a person's answer may take
  // any time: an engine that held the sibling until the hook returned would
  // leave it waiting to the cap instead. Judged by order, not by a clock.
  let siblingRan = () => {};
  const ran = new Promise<"sibling ran">((resolve) => {
    siblingRan = () => resolve("sibling ran");
  });
  let waited = "";
  const { seen, notes } = await runWithDeniedHook(
    [
      [
        {
          id: "blocked",
          name: "Bash",
          input: { command: "hostname" },
          verdict: "flagged",
        },
        { id: "sibling", name: "Bash", input: { command: "echo hi" } },
      ],
    ],
    async () => {
      waited = await Promise.race([ran, Bun.sleep(30_000).then(() => "cap")]);
      return {
        hookSpecificOutput: { hookEventName: "PermissionDenied", retry: true },
      };
    },
    undefined,
    (toolUseId) => {
      if (toolUseId === "toolu_sibling") siblingRan();
    },
  );

  expect(waited).toBe("sibling ran");
  const order = seen.map(([what]) => what);
  expect(order).toContain("hook returned aborted=false");
  expect(order.indexOf("ran toolu_sibling")).toBeLessThan(
    order.indexOf("hook returned aborted=false"),
  );
  // Both results reach the model in the one message after the hook.
  expect(notes.get("toolu_blocked")).toContain(RETRY_NOTE);
  expect(notes.get("toolu_sibling")).toContain(RETRY_NOTE);
}, 120_000);

test("past its matcher timeout a PermissionDenied hook is aborted and the refusal stands with no retry note", async () => {
  const { seen, errored, notes } = await runWithDeniedHook(
    [
      [
        {
          id: "blocked",
          name: "Bash",
          input: { command: "hostname" },
          verdict: "flagged",
        },
      ],
    ],
    async (_input, _id, { signal }) => {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 10_000);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve();
        });
      });
      return {
        hookSpecificOutput: { hookEventName: "PermissionDenied", retry: true },
      };
    },
    1,
  );

  expect(seen.map(([what]) => what)).toContain("hook returned aborted=true");
  expect(errored.has("toolu_blocked")).toBe(true);
  expect(notes.get("toolu_blocked") ?? []).not.toContain(RETRY_NOTE);
}, 120_000);
