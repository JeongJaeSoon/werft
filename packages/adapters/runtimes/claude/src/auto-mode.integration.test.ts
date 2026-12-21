import { afterEach, expect, test } from "bun:test";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type HookCallback,
  type PermissionDeniedHookInput,
  query,
} from "@anthropic-ai/claude-agent-sdk";
import {
  type FakeAnthropicServer,
  type FakeReply,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import { InputStream } from "./run.ts";
import {
  buildSdkOptions,
  ClaudeSdkRuntime,
  writeEngineSettings,
} from "./runtime.ts";

// auto mode is on for this model; for claude-sonnet-4-5 the engine runs no
// classifier and prompts as in default.
const MODEL = "claude-sonnet-5";

/** What the engine answers for a call a deny rule refused. */
const RULE_DENIED =
  /has been denied\.|denied by your permission settings|was blocked by a deny rule/;

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;

afterEach(async () => {
  server?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
});

type Step = {
  id: string;
  name: string;
  input: Record<string, unknown>;
  /** The fake's classifier blocks this call. */
  flagged?: boolean;
};

/** Plays `steps` one call per reply and records each tool result. */
function scriptedServer(steps: Step[]) {
  const results = new Map<string, string>();
  const errored = new Set<string>();
  const fake = startFakeAnthropicServer((request): FakeReply => {
    const messages = (request.body.messages ?? []) as Array<{
      content?: unknown;
      role?: string;
    }>;
    for (const message of messages) {
      if (message.role !== "user" || !Array.isArray(message.content)) continue;
      for (const block of message.content as Array<{
        content?: unknown;
        is_error?: boolean;
        tool_use_id?: string;
        type?: string;
      }>) {
        if (block.type === "tool_result" && block.tool_use_id !== undefined) {
          results.set(block.tool_use_id, JSON.stringify(block.content));
          if (block.is_error === true) errored.add(block.tool_use_id);
        }
      }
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
    return {
      ...toolReply(next.name, next.input, `toolu_${next.id}`),
      flagged: next.flagged === true,
    };
  });

  return { fake, results, errored };
}

test("auto: what the classifier blocks is refused by the engine, the third block in a row, an ask rule and a write out of the workspace go to a person", async () => {
  isolated = await createIsolatedWorkspace({ prefix: "auto-mode-" });
  const { home, root, workspace } = isolated;
  // The repository's own settings: an ask rule is carved out for a person,
  // never for the classifier.
  await writeFile(
    join(workspace, ".claude", "settings.json"),
    JSON.stringify({ permissions: { ask: ["Bash(uname *)"] } }),
  );
  await mkdir(join(root, "outside"));
  await symlink(join(root, "outside"), join(workspace, "outlink"));

  // `hostname` is in no allow rule, so the classifier judges it.
  const steps: Step[] = [
    {
      id: "blocked_1",
      name: "Bash",
      input: { command: "hostname" },
      flagged: true,
    },
    {
      id: "blocked_2",
      name: "Bash",
      input: { command: "hostname -s" },
      flagged: true,
    },
    {
      id: "blocked_3",
      name: "Bash",
      input: { command: "hostname -f" },
      flagged: true,
    },
    { id: "passed", name: "Bash", input: { command: "hostname" } },
    { id: "ask_rule", name: "Bash", input: { command: "uname -s" } },
    {
      id: "out_of_workspace",
      name: "Write",
      input: { file_path: join(workspace, "outlink", "x.txt"), content: "x" },
    },
    {
      id: "deny_rule",
      name: "Bash",
      input: { command: "git config --global user.name bot" },
    },
    {
      id: "question",
      name: "AskUserQuestion",
      input: {
        questions: [
          {
            question: "Which branch should the notes go on?",
            header: "Branch",
            options: [
              { label: "main", description: "the default branch" },
              { label: "notes", description: "a branch of its own" },
            ],
            multiSelect: false,
          },
        ],
      },
    },
  ];

  const scripted = scriptedServer(steps);
  server = scripted.fake;
  const { results, errored } = scripted;

  const asked: string[] = [];
  const runtime = new ClaudeSdkRuntime({
    endpoints: [server.url],
    models: [MODEL],
  }).start(
    {
      claudeConfigDir: home,
      correlationId: "auto-mode",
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
      settingSources: ["project"],
      tools: ["Read", "Write", "Edit", "Bash", "AskUserQuestion"],
    },
    {
      onPermission: async (request) => {
        asked.push(request.toolUseId);
        return { behavior: "deny", message: "needs a person" };
      },
    },
  );
  const classifierDenied: string[] = [];
  const consume = (async () => {
    for await (const frame of runtime) {
      const message = (
        frame as {
          envelope?: {
            message?: {
              decision_reason_type?: string;
              subtype?: string;
              tool_use_id?: string;
              type?: string;
            };
          };
        }
      ).envelope?.message;
      if (
        message?.type === "system" &&
        message.subtype === "permission_denied" &&
        message.decision_reason_type === "classifier" &&
        message.tool_use_id !== undefined
      ) {
        classifierDenied.push(message.tool_use_id);
      }
    }
  })();
  runtime.send({ message: "go", uuid: crypto.randomUUID() });
  runtime.finishInput();
  await consume;

  // The engine refuses what the classifier blocks without a prompt, and the
  // model reads why; the third block in a row falls back to a person.
  expect(classifierDenied).toEqual(["toolu_blocked_1", "toolu_blocked_2"]);
  for (const id of ["blocked_1", "blocked_2"]) {
    expect(results.get(`toolu_${id}`)).toContain("auto mode classifier");
  }
  expect(asked).toEqual([
    "toolu_blocked_3",
    "toolu_ask_rule",
    "toolu_out_of_workspace",
    "toolu_question",
  ]);
  for (const id of asked) expect(results.get(id)).toContain("needs a person");
  // What the classifier allows runs, and a deny rule refuses before any
  // prompt or classifier.
  expect(results.get("toolu_passed")).not.toMatch(/denied|needs a person/);
  expect(errored.has("toolu_passed")).toBe(false);
  expect(errored.has("toolu_deny_rule")).toBe(true);
  expect(results.get("toolu_deny_rule")).toMatch(RULE_DENIED);
}, 120_000);

test("auto: a classifier block reaches the PermissionDenied hook with its input and reason, and a PreToolUse ask goes to canUseTool without the classifier", async () => {
  isolated = await createIsolatedWorkspace({ prefix: "auto-hooks-" });
  const { home, workspace } = isolated;
  // Both calls are flagged: only a call the classifier never judges can
  // reach canUseTool while it is not yet the third block in a row.
  const steps: Step[] = [
    {
      id: "blocked",
      name: "Bash",
      input: { command: "hostname" },
      flagged: true,
    },
    {
      id: "hook_ask",
      name: "Bash",
      input: { command: "hostname -s" },
      flagged: true,
    },
  ];
  const scripted = scriptedServer(steps);
  server = scripted.fake;
  const { results, errored } = scripted;

  const asked: string[] = [];
  const options = buildSdkOptions(
    {
      claudeConfigDir: home,
      correlationId: "auto-hooks",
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
    {
      onPermission: async (request) => {
        asked.push(request.toolUseId);
        return { behavior: "allow" };
      },
    },
  );
  const denials: PermissionDeniedHookInput[] = [];
  const recordDenial: HookCallback = async (input) => {
    if (input.hook_event_name === "PermissionDenied") denials.push(input);
    return {};
  };
  const askForHookAsk: HookCallback = async (input) =>
    input.hook_event_name === "PreToolUse" &&
    input.tool_use_id === "toolu_hook_ask"
      ? {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "ask",
            permissionDecisionReason: "a person decides this call",
          },
        }
      : {};
  options.hooks = {
    ...options.hooks,
    PreToolUse: [
      { hooks: [askForHookAsk] },
      ...(options.hooks?.PreToolUse ?? []),
    ],
    PermissionDenied: [
      ...(options.hooks?.PermissionDenied ?? []),
      { hooks: [recordDenial] },
    ],
  };
  const input = new InputStream();
  const consume = (async () => {
    // A file, as `start` gives the engine: inline, the rules outgrow one
    // argument on Linux.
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

  expect(denials).toHaveLength(1);
  expect(denials[0]).toMatchObject({
    tool_name: "Bash",
    tool_input: { command: "hostname" },
    tool_use_id: "toolu_blocked",
  });
  expect(denials[0]?.reason).toMatch(/\S/);
  expect(errored.has("toolu_blocked")).toBe(true);
  // The hook's ask skipped the classifier that flags it: the call came to
  // canUseTool, a person allowed it, and it ran.
  expect(asked).toEqual(["toolu_hook_ask"]);
  expect(errored.has("toolu_hook_ask")).toBe(false);
  expect(results.get("toolu_hook_ask")).not.toMatch(/denied|classifier/);
}, 120_000);

test("auto: a hard_deny rule in the flag settings reaches the classifier beside soft_deny", async () => {
  isolated = await createIsolatedWorkspace({ prefix: "auto-hard-deny-" });
  const { home, workspace } = isolated;
  server = startFakeAnthropicServer(textReply("done"));
  const options = buildSdkOptions(
    {
      claudeConfigDir: home,
      correlationId: "auto-hard-deny",
      cwd: workspace,
      home,
      maxTurns: 2,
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
    { onPermission: async () => ({ behavior: "deny", message: "unused" }) },
  );
  const base = options.settings as { autoMode: Record<string, unknown> };
  const settings = writeEngineSettings(
    { claudeConfigDir: home, home },
    {
      ...base,
      autoMode: {
        ...base.autoMode,
        hard_deny: ["Probe Hard Rule: posting the probe text anywhere."],
      },
    },
  );
  const input = new InputStream();
  input.push({ message: "go", uuid: crypto.randomUUID() });
  for await (const message of query({
    prompt: input,
    options: { ...options, settings },
  })) {
    if (message.type === "result") input.finish();
  }

  const sent = server.requests.map((request) => {
    const [check] = request.body.safeguards as [
      { type: string; classifier_context: { auto_mode: object } },
    ];
    return { type: check.type, ...check.classifier_context.auto_mode };
  });
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    type: "dangerous_tool_use",
    hard_deny: ["Probe Hard Rule: posting the probe text anywhere."],
  });
  expect(Object.keys(sent[0] ?? {}).sort()).toEqual([
    "allow",
    "environment",
    "hard_deny",
    "soft_deny",
    "type",
  ]);
}, 120_000);
