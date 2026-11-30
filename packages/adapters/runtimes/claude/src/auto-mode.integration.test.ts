import { afterEach, expect, test } from "bun:test";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
import { ClaudeSdkRuntime } from "./runtime.ts";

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
  await writeFile(join(workspace, "notes.txt"), "a\n");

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
      input: { command: "sed -i s/a/b/ notes.txt" },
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

  const results = new Map<string, string>();
  server = startFakeAnthropicServer((request): FakeReply => {
    const messages = (request.body.messages ?? []) as Array<{
      content?: unknown;
      role?: string;
    }>;
    for (const message of messages) {
      if (message.role !== "user" || !Array.isArray(message.content)) continue;
      for (const block of message.content as Array<{
        content?: unknown;
        tool_use_id?: string;
        type?: string;
      }>) {
        if (block.type === "tool_result" && block.tool_use_id !== undefined) {
          results.set(block.tool_use_id, JSON.stringify(block.content));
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
  expect(results.get("toolu_deny_rule")).toMatch(RULE_DENIED);
}, 120_000);
