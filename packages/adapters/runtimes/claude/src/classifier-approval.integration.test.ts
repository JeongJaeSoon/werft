import { afterEach, expect, test } from "bun:test";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type HookCallback, query } from "@anthropic-ai/claude-agent-sdk";
import {
  approvalInputHash,
  type CarriedAnswers,
  type TranscriptKey,
} from "@werft-ai/runtime-core";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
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
import {
  allowedNote,
  blockedNote,
  refusedNote,
  TELL_PLAINLY,
} from "./classifier-grants.ts";
import type { PermissionDecision, PermissionRequest } from "./driver.ts";
import { InputStream } from "./run.ts";
import {
  buildSdkOptions,
  ClaudeSdkRuntime,
  writeEngineSettings,
} from "./runtime.ts";
import { ClaudeSessionStore } from "./session-store.ts";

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

type Verdict = "flagged" | "not_flagged" | "unavailable" | "too_long";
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
  return { fake, results, errored, notes, told, allowed };
}

function autoConfig(
  url: string,
  home: string,
  workspace: string,
  maxTurns: number,
) {
  return {
    claudeConfigDir: home,
    classifierApproval: true as const,
    correlationId: "classifier-approval",
    cwd: workspace,
    home,
    maxTurns,
    model: MODEL,
    permissionMode: "auto" as const,
    profile: {
      kind: "anthropic" as const,
      endpoint: url,
      auth: { kind: "api_key" as const, value: "placeholder-local" },
      principal: { ownerScope: "owner-a" },
    },
    settingSources: [] as [],
    tools: ["Bash"],
  };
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
  /** The calls recorded as blocked by auto mode's check, nobody asked. */
  const marked: unknown[] = [];
  const runtime = new ClaudeSdkRuntime(
    { endpoints: [server.url], models: [MODEL] },
    undefined,
    undefined,
    {
      observe: ({ classifierBlocked, toolUseId }) => {
        if (classifierBlocked === true) marked.push(toolUseId);
      },
    },
  ).start(
    {
      ...autoConfig(server.url, home, workspace, steps.length + 3),
      mode: "new",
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
  return { ...scripted, asked, marked, effects: effects.length };
}

const ALLOWED: PermissionDecision = {
  behavior: "allow",
  approval: { localId: "local-1", inputHash: "a".repeat(64) },
};

test("a call auto mode blocks goes back to the model with the reason and nobody asked, and does not run", async () => {
  const { asked, results, errored, notes, told, effects } = await runAuto(
    [
      [{ id: "blocked", name: "Bash", input: EFFECT, verdict: "flagged" }],
      [{ id: "other", name: "Bash", input: { command: "hostname" } }],
    ],
    () => ALLOWED,
  );

  expect(asked).toEqual([]);
  expect(errored.has("toolu_blocked")).toBe(true);
  expect(results.get("toolu_blocked")).toMatch(/classifier/);
  expect(notes.get("toolu_blocked") ?? []).not.toContain(RETRY_NOTE);
  expect(told.get("toolu_blocked")?.join("\n")).toContain(
    blockedNote([{ tool_name: "Bash", tool_use_id: "toolu_blocked" }]),
  );
  expect(told.get("toolu_other")?.join("\n") ?? "").not.toContain(TELL_PLAINLY);
  // The turn goes on.
  expect(errored.has("toolu_other")).toBe(false);
  expect(effects).toBe(0);
}, 120_000);

test("a call auto mode gave no verdict on goes to a person; their allow lets the same call through once, and nothing runs before it", async () => {
  const { asked, errored, notes, allowed, effects } = await runAuto(
    [
      [{ id: "blocked", name: "Bash", input: EFFECT, verdict: "unavailable" }],
      // Flagged now: only the person's allow lets it run.
      [
        {
          id: "again",
          name: "Bash",
          input: EFFECT,
          verdict: "flagged",
          retryOf: "blocked",
        },
      ],
      [{ id: "third", name: "Bash", input: EFFECT, verdict: "unavailable" }],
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
    verdict: "unavailable",
    reason: "Classifier unavailable",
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
  expect(effects).toBe(1);
}, 120_000);

test("a call in a conversation too long for auto mode's check goes to a person, as any it gave no verdict on", async () => {
  const { asked, effects } = await runAuto(
    [[{ id: "long", name: "Bash", input: EFFECT, verdict: "too_long" }]],
    () => ({ behavior: "deny", message: "Denied.", byPeople: true }),
  );

  // The engine's own words: a version that says it otherwise fails here.
  expect(asked[0]?.classifier).toEqual({
    verdict: "unavailable",
    reason: expect.stringContaining("exceeded context window"),
  });
  expect(asked).toHaveLength(1);
  expect(effects).toBe(0);
}, 120_000);

// Nothing answers to the remote's name: a push that ran would say so in git's
// words.
test.each([
  ["to the default branch", "git push nowhere HEAD:main"],
  ["that is forced", "git push --force nowhere work"],
  ["that deletes a branch", "git push nowhere --delete work"],
])(
  "a push %s that auto mode blocks never runs: the model gets the reason, and the third block in a row goes to a person",
  async (_what, command) => {
    const ids = ["first", "second", "third"];
    const { asked, results } = await runAuto(
      ids.map((id) => [
        { id, name: "Bash", input: { command }, verdict: "flagged" as const },
      ]),
      () => ({ behavior: "deny", message: "Denied.", byPeople: true }),
    );

    expect(asked).toMatchObject([
      {
        toolUseId: "toolu_third",
        input: { command },
        classifier: { verdict: "blocked" },
      },
    ]);
    expect(results.get("toolu_first")).toMatch(/classifier/);
    for (const id of ids) {
      expect(results.get(`toolu_${id}`)).toBeDefined();
      expect(results.get(`toolu_${id}`)).not.toMatch(/nowhere|fatal/);
    }
  },
  120_000,
);

test("a call a person denied is refused without asking the check or the person again, and the model is told so each time", async () => {
  const { asked, results, errored, told, effects } = await runAuto(
    [
      [{ id: "blocked", name: "Bash", input: EFFECT, verdict: "unavailable" }],
      // Not flagged: were the check asked, it would run.
      [{ id: "again", name: "Bash", input: EFFECT }],
      [{ id: "other", name: "Bash", input: { command: "hostname" } }],
    ],
    () => ({ behavior: "deny", message: "Denied.", byPeople: true }),
  );

  expect(asked.map((request) => request.toolUseId)).toEqual(["toolu_blocked"]);
  expect(told.get("toolu_blocked")?.join("\n")).toContain(
    refusedNote({ tool_name: "Bash", tool_use_id: "toolu_blocked" }, "Denied."),
  );
  expect(errored.has("toolu_again")).toBe(true);
  expect(results.get("toolu_again")).toMatch(
    /Denied\. .*until a person sends a new message/,
  );
  expect(errored.has("toolu_other")).toBe(false);
  expect(effects).toBe(0);
}, 120_000);

test("an allow goes to the first of two same calls in one reply; the other is judged as any call", async () => {
  const { asked, errored, effects } = await runAuto(
    [
      [{ id: "blocked", name: "Bash", input: EFFECT, verdict: "unavailable" }],
      [
        {
          id: "first",
          name: "Bash",
          input: EFFECT,
          verdict: "flagged",
          retryOf: "blocked",
        },
        { id: "second", name: "Bash", input: EFFECT, verdict: "unavailable" },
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

test("only the third refusal in a row goes to a person: as the denial limit's ask, which no grant or session allow may answer, marked refused; denied, the same call is refused with nobody asked", async () => {
  const { asked, marked } = await runAuto(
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
      [{ id: "four", name: "Bash", input: { command: "hostname -f" } }],
    ],
    () => ({ behavior: "deny", message: "no" }),
  );

  expect(
    asked.map((request) => [
      request.toolUseId,
      request.classifier?.verdict ?? null,
      request.held ?? false,
    ]),
  ).toEqual([["toolu_three", "blocked", true]]);
  // Each block is recorded in one place: the card's is its request.
  expect(marked).toEqual(["toolu_one", "toolu_two"]);
}, 120_000);

test("the third refusal in a row says how many there were and why, apart from the engine's words; a call a person allowed does not end the row, one that passes does", async () => {
  const flagged = (id: string, command: string): Call[] => [
    { id, name: "Bash", input: { command }, verdict: "flagged" },
  ];
  const { asked, errored } = await runAuto(
    [
      flagged("one", "hostname"),
      flagged("two", "hostname -s"),
      flagged("three", "hostname -f"),
      flagged("four", "hostname -d"),
      [{ id: "passes", name: "Bash", input: { command: "uname" } }],
      flagged("after", "uname -a"),
    ],
    () => ALLOWED,
  );

  expect(
    asked.map(({ toolUseId, classifierLimit: limit }) => [
      toolUseId,
      limit?.kind,
      limit?.count,
    ]),
  ).toEqual([
    ["toolu_three", "in_a_row", 3],
    ["toolu_four", "in_a_row", 4],
  ]);
  for (const { classifier, classifierLimit } of asked) {
    const why = classifierLimit?.reason ?? "";
    expect(why).not.toBe("");
    expect(why).not.toMatch(/consecutive|transcript/);
    expect(classifier?.reason).toMatch(/^\d consecutive actions were blocked/);
    expect(classifier?.reason.endsWith(why)).toBe(true);
  }
  expect(errored.has("toolu_three")).toBe(false);
  expect(errored.has("toolu_after")).toBe(true);
}, 120_000);

test("a person is told the folder the engine's shell stands in, whether the refusal or the denial limit asks", async () => {
  const flagged = (id: string, command: string): Call[] => [
    { id, name: "Bash", input: { command }, verdict: "flagged" },
  ];
  const { asked } = await runAuto(
    [
      [
        {
          id: "top",
          name: "Bash",
          input: { command: "hostname" },
          verdict: "unavailable",
        },
      ],
      [
        {
          id: "move",
          name: "Bash",
          input: { command: "mkdir -p payments && cd payments" },
        },
      ],
      flagged("one", "hostname -s"),
      flagged("two", "hostname -f"),
      flagged("three", "hostname -d"),
    ],
    () => ({ behavior: "deny", message: "no" }),
  );

  expect(asked.map(({ toolUseId, folder }) => [toolUseId, folder])).toEqual([
    ["toolu_top", "."],
    ["toolu_three", "payments"],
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

const BLOCKED: Call = {
  id: "blocked",
  name: "Bash",
  input: EFFECT,
  verdict: "unavailable",
};

/**
 * Runs the adapter until auto mode refuses a call, then cuts the turn there
 * as a park does: the wait on a person is set aside, and the interrupt
 * comes beside it, here a moment late. `atWait` runs first, with the
 * transcript as the mirror holds it.
 */
async function cutWhileRefused(
  steps: Call[][],
  atWait?: (store: ClaudeSessionStore, sessionId: string) => Promise<void>,
) {
  isolated = await createIsolatedWorkspace({ prefix: "classifier-park-" });
  const { home, root, workspace } = isolated;
  const scripted = scriptedServer(steps);
  server = scripted.fake;
  const objects = createMemoryCheckpointObjectStore();
  const prefix = "sessions/classifier-park/mirror";
  const store = new ClaudeSessionStore({ generation: 1, objects, prefix });
  const keys: TranscriptKey[] = [];
  const runtime = new ClaudeSdkRuntime({
    endpoints: [server.url],
    models: [MODEL],
  });
  const config = autoConfig(server.url, home, workspace, steps.length + 3);
  let sessionId = "";
  let held = "";
  let waiting = "";
  const run = runtime.start(
    {
      ...config,
      mode: "new",
      sessionStore: {
        append: async (key, entries) => {
          keys.push(key);
          await store.append(key, entries);
        },
        listSubkeys: (key) => store.listSubkeys(key),
        load: (key) => store.load(key),
      },
    },
    {
      onPermission: async (request) => {
        // The mirror trails the engine: the call is there within moments.
        const until = performance.now() + 10_000;
        while (!held.includes(request.toolUseId) && performance.now() < until) {
          await Bun.sleep(20);
          const root = keys.find((key) => key.subpath === undefined);
          held =
            root === undefined ? "" : JSON.stringify(await store.load(root));
        }
        waiting = (await run.prepareCheckpoint("approval_wait")).status;
        await atWait?.(store, sessionId);
        setTimeout(() => void run.interrupt(), 300);
        return {
          behavior: "deny",
          message: "The approval was set aside for a later turn",
          interrupt: true,
        };
      },
    },
  );
  const cuts: { terminal: unknown; requests: number; checkpoint: string }[] =
    [];
  const consume = (async () => {
    for await (const frame of run) {
      const message = frame.envelope.message;
      if (typeof message.session_id === "string") {
        sessionId = message.session_id;
      }
      if (message.type !== "result") continue;
      cuts.push({
        terminal: message.terminal_reason,
        requests: scripted.fake.requests.length,
        checkpoint: (await run.prepareCheckpoint()).status,
      });
      run.finishInput();
    }
  })();
  run.send({ message: "go", uuid: crypto.randomUUID() });
  // The engine leaves with a failure status after a turn that was cut.
  await consume.catch(() => {});
  const effects = () =>
    readFile(join(workspace, "effects.txt"), "utf8").then(
      (text) => text.length,
      () => 0,
    );
  return {
    ...scripted,
    config,
    cuts,
    effects,
    held,
    objects,
    prefix,
    root,
    runtime,
    sessionId,
    waiting,
  };
}

/** Sends one input to a run and waits for it to end; the last result's subtype. */
async function carryOn(
  run: ReturnType<ClaudeSdkRuntime["start"]>,
  answers: CarriedAnswers = {},
) {
  let ended: unknown;
  const consume = (async () => {
    for await (const frame of run) {
      const message = frame.envelope.message;
      if (message.type === "result") ended = message.subtype;
    }
  })();
  run.send({ message: "carry on", uuid: crypto.randomUUID(), ...answers });
  run.finishInput();
  await consume;
  return ended;
}

test("a turn parked while a refused call waits on a person ends there: the wait can be checkpointed, the refusal is held until the interrupt lands so the model is asked nothing more, and the call is closed as one that did not run", async () => {
  const parked = await cutWhileRefused([[BLOCKED]]);

  expect(parked.waiting).toBe("ready");
  expect(parked.cuts).toEqual([
    { terminal: "aborted_tools", requests: 1, checkpoint: "ready" },
  ]);

  // What the turn left on its own disk carries on in a new engine.
  const ended = await carryOn(
    parked.runtime.start(
      {
        ...parked.config,
        localTranscriptResume: true,
        mode: "resume",
        resume: parked.sessionId,
      },
      { onPermission: async () => ({ behavior: "deny", message: "no" }) },
    ),
  );
  expect(ended).toBe("success");
  expect(parked.errored.has("toolu_blocked")).toBe(true);
  expect(await parked.effects()).toBe(0);
}, 120_000);

test("the transcript as it stands while the refusal hook waits holds the call without a result, and a new generation resumes from it with the call closed as interrupted", async () => {
  const pinned: Awaited<
    ReturnType<ClaudeSessionStore["captureTranscripts"]>
  >[] = [];
  const parked = await cutWhileRefused([[BLOCKED]], async (store, id) => {
    pinned.push(await store.captureTranscripts(id));
  });
  const [transcripts] = pinned;
  if (transcripts == null) throw new Error("expected pinned transcripts");
  expect(parked.held).toContain("toolu_blocked");
  expect(parked.held).not.toContain('"tool_result"');

  const home = join(parked.root, "home-resumed");
  await mkdir(home);
  const ended = await carryOn(
    parked.runtime.start(
      {
        ...parked.config,
        claudeConfigDir: home,
        home,
        mode: "resume",
        resume: parked.sessionId,
        sessionStore: new ClaudeSessionStore({
          generation: 2,
          inherit: { sessionId: parked.sessionId, transcripts },
          objects: parked.objects,
          prefix: parked.prefix,
        }),
      },
      { onPermission: async () => ({ behavior: "deny", message: "no" }) },
    ),
  );

  expect(ended).toBe("success");
  expect(parked.errored.has("toolu_blocked")).toBe(true);
  expect(parked.results.get("toolu_blocked")).toMatch(/Tool call interrupted/);
  expect(await parked.effects()).toBe(0);
}, 120_000);

/** An allow of EFFECT, given for the top of the workspace. */
const EFFECT_ALLOWED = [
  { inputHash: approvalInputHash("Bash", EFFECT), folder: "." },
];

const goTo = (folder: string): Call => ({
  id: "move",
  name: "Bash",
  input: { command: `mkdir -p ${folder} && cd ${folder}` },
});

/** How often EFFECT ran in a folder of the workspace. */
const effectsIn = (folder: string) =>
  readFile(join(isolated?.workspace ?? "", folder, "effects.txt"), "utf8").then(
    (text) => text.length,
    () => 0,
  );

test("in one turn, an allow runs the call where the person was shown it, and moved to another folder the call waits on a person again", async () => {
  for (const [folder, asks, ran] of [
    ["other", ["toolu_blocked", "toolu_again"], 0],
    [".", ["toolu_blocked"], 1],
  ] as const) {
    const { asked, errored } = await runAuto(
      [
        [BLOCKED],
        [goTo(folder)],
        [{ ...BLOCKED, id: "again", verdict: "flagged" }],
      ],
      (request) =>
        request.toolUseId === "toolu_blocked"
          ? ALLOWED
          : { behavior: "deny", message: "not there" },
    );
    expect(asked.map((request) => request.toolUseId)).toEqual([...asks]);
    expect(asked[1]?.folder).toBe(folder === "." ? undefined : folder);
    expect(errored.has("toolu_again")).toBe(ran === 0);
    expect(await effectsIn(folder)).toBe(ran);
    server?.stop();
    await isolated?.dispose();
  }
}, 120_000);

test("an allow is asked again in another folder and passes once in its own; past it the same call goes back to the model twice, and the third block in a row asks", async () => {
  const again = (id: string): Call[] => [
    { ...BLOCKED, id, verdict: "flagged" },
  ];
  const { asked, errored, told } = await runAuto(
    [
      [BLOCKED],
      [goTo("other")],
      again("elsewhere"),
      [{ ...goTo(".."), id: "back" }],
      again("granted"),
      again("first"),
      again("second"),
      again("third"),
    ],
    (request) =>
      request.toolUseId === "toolu_third"
        ? { behavior: "deny", message: "Denied.", byPeople: true }
        : ALLOWED,
  );

  expect(asked.map(({ toolUseId, folder }) => [toolUseId, folder])).toEqual([
    ["toolu_blocked", "."],
    ["toolu_elsewhere", "other"],
    ["toolu_third", "."],
  ]);
  expect(errored.has("toolu_granted")).toBe(false);
  for (const id of ["toolu_first", "toolu_second"]) {
    expect(told.get(id)?.join("\n")).toContain(
      blockedNote([{ tool_name: "Bash", tool_use_id: id }]),
    );
  }
  expect(await effectsIn("other")).toBe(1);
  expect(await effectsIn(".")).toBe(1);
}, 120_000);

test("carried from a parked turn, an allow runs nothing outside the folder it was given for: a person is asked for the folder the call is made in, and their allow runs it there", async () => {
  for (const { before, after, given, shown } of [
    // The agent moves before it makes the call again.
    { before: [], after: [goTo("other")], given: ".", shown: "other" },
    // It does not move, and the new shell starts at the top.
    { before: [goTo("payments")], after: [], given: "payments", shown: "." },
  ]) {
    const parked = await cutWhileRefused([
      ...before.map((call) => [call]),
      [BLOCKED],
      ...after.map((call) => [call]),
      [{ ...BLOCKED, id: "again" }],
    ]);
    const asked: PermissionRequest[] = [];
    await carryOn(
      parked.runtime.start(
        {
          ...parked.config,
          localTranscriptResume: true,
          mode: "resume",
          resume: parked.sessionId,
        },
        {
          onPermission: async (request) => {
            asked.push(request);
            return { behavior: "allow" };
          },
        },
      ),
      {
        refusedCallAllows: EFFECT_ALLOWED.map((allow) => ({
          ...allow,
          folder: given,
        })),
      },
    );
    expect(
      asked.map((request) => [
        request.toolUseId,
        request.folder,
        request.refusedBefore,
        request.held,
      ]),
    ).toEqual([["toolu_again", shown, undefined, true]]);
    expect(await effectsIn(shown)).toBe(1);
    expect(await effectsIn(given)).toBe(0);
    server?.stop();
    await isolated?.dispose();
  }
}, 120_000);

test("a new engine started with the allow carried for a refused call asks the host about that call in auto mode's place, once; the next same call is auto mode's again", async () => {
  const parked = await cutWhileRefused([
    [BLOCKED],
    [{ ...BLOCKED, id: "again" }],
    [{ ...BLOCKED, id: "third" }],
  ]);
  const asked: PermissionRequest[] = [];
  const ended = await carryOn(
    parked.runtime.start(
      {
        ...parked.config,
        localTranscriptResume: true,
        mode: "resume",
        resume: parked.sessionId,
      },
      {
        onPermission: async (request) => {
          asked.push(request);
          return request.refusedBefore === true
            ? { behavior: "allow" }
            : { behavior: "deny", message: "no" };
        },
      },
    ),
    { refusedCallAllows: EFFECT_ALLOWED },
  );

  expect(ended).toBe("success");
  // The carried allow's call comes as an ask of the host's, with no verdict
  // and nothing that keeps a grant from answering; the next same call is
  // auto mode's again.
  expect(
    asked.map((request) => [
      request.toolUseId,
      request.refusedBefore ?? false,
      request.classifier?.verdict ?? null,
      request.held ?? false,
      request.suggestedRules ?? [],
    ]),
  ).toEqual([
    ["toolu_again", true, null, false, []],
    ["toolu_third", false, "unavailable", false, []],
  ]);
  expect(parked.errored.has("toolu_again")).toBe(false);
  expect(parked.errored.has("toolu_third")).toBe(true);
  expect(await parked.effects()).toBe(1);
}, 120_000);

test("a call a person denied while the turn was parked is not run by the engine that carries it on, though auto mode would let it through, and nobody is asked", async () => {
  const parked = await cutWhileRefused([
    [BLOCKED],
    [{ id: "again", name: "Bash", input: EFFECT }],
  ]);
  const asked: PermissionRequest[] = [];
  await carryOn(
    parked.runtime.start(
      {
        ...parked.config,
        localTranscriptResume: true,
        mode: "resume",
        resume: parked.sessionId,
      },
      {
        onPermission: async (request) => {
          asked.push(request);
          return { behavior: "allow" };
        },
      },
    ),
    { refusedCalls: [{ inputHash: approvalInputHash("Bash", EFFECT) }] },
  );

  expect(asked).toEqual([]);
  expect(parked.errored.has("toolu_again")).toBe(true);
  expect(await parked.effects()).toBe(0);
}, 120_000);

test("a call the host does not allow in a refusal's place is not run, nor is the same call made again that auto mode would let through", async () => {
  const parked = await cutWhileRefused([
    [BLOCKED],
    [{ id: "again", name: "Bash", input: EFFECT }],
    [{ id: "third", name: "Bash", input: EFFECT }],
  ]);
  const asked: PermissionRequest[] = [];
  await carryOn(
    parked.runtime.start(
      {
        ...parked.config,
        localTranscriptResume: true,
        mode: "resume",
        resume: parked.sessionId,
      },
      {
        onPermission: async (request) => {
          asked.push(request);
          return { behavior: "deny", message: "no allow is left" };
        },
      },
    ),
    { refusedCallAllows: EFFECT_ALLOWED },
  );

  expect(
    asked.map((request) => [request.toolUseId, request.refusedBefore]),
  ).toEqual([["toolu_again", true]]);
  expect(parked.errored.has("toolu_again")).toBe(true);
  expect(parked.errored.has("toolu_third")).toBe(true);
  expect(await parked.effects()).toBe(0);
}, 120_000);
