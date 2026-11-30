import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ObservedToolDecision } from "@werft-ai/runtime-core";
import type { ClaudeRuntimeConfig } from "./config.ts";
import { buildSdkOptions, PERMISSION_PROMPT_REFUSED } from "./runtime.ts";

// The shell-line readers in runtime-core (asked-line.test.ts) are still
// wired here, but a permission prompt is refused before it reaches them.
const root = realpathSync(mkdtempSync(join(tmpdir(), "sandbox-answers-")));
const workspace = join(root, "workspace");
mkdirSync(join(workspace, "notes"), { recursive: true });
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The scene a person was asked about: a branch, then a workflow file. */
const OWNER =
  "git switch -c hello-actions sandbox/main && cat > .github/workflows/hello.yml <<'EOF'\nname: Hello\nEOF";
describe("the permission callback", () => {
  const configOf = (extra: Partial<ClaudeRuntimeConfig> = {}) =>
    ({
      claudeConfigDir: "/tenant/config",
      correlationId: "sandbox-answers",
      mode: "new",
      cwd: workspace,
      home: "/tenant/home",
      model: "primary",
      profile: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.com",
        auth: { kind: "api_key", value: "placeholder" },
        principal: { ownerScope: "owner-a" },
      },
      tools: ["Bash", "Write", "Edit", "AskUserQuestion"],
      ...extra,
    }) as ClaudeRuntimeConfig;

  /** One call as the engine makes it: the gate, the ask, then the run. */
  async function call(
    tool: string,
    input: Record<string, unknown>,
    extra: Partial<ClaudeRuntimeConfig> = {},
    shell: string | null = workspace,
  ) {
    let asked = 0;
    const observed: ObservedToolDecision[] = [];
    const options = buildSdkOptions(
      configOf(extra),
      {
        onPermission: async () => {
          asked += 1;
          return { behavior: "deny", message: "needs a person" };
        },
      },
      undefined,
      undefined,
      undefined,
      { observe: (decision) => observed.push(decision) },
    );
    const hook = async (event: "PreToolUse" | "PostToolUse") => {
      const callback = options.hooks?.[event]?.[0]?.hooks[0];
      if (callback === undefined) throw new Error(`${event} hook is required`);
      await callback(
        {
          hook_event_name: event,
          tool_name: tool,
          tool_input: input,
          tool_use_id: "tool-1",
          cwd: shell,
        } as never,
        "tool-1",
        { signal: new AbortController().signal },
      );
    };
    if (shell !== null) await hook("PreToolUse");
    const answer = await options.canUseTool?.(tool, input, {
      requestId: "request-1",
      signal: new AbortController().signal,
      toolUseID: "tool-1",
    } as never);
    if (answer?.behavior === "allow") await hook("PostToolUse");
    return {
      asked,
      behavior: answer?.behavior,
      message: answer?.behavior === "deny" ? answer.message : undefined,
      audit: observed.map(({ decision, basis }) => `${decision}:${basis}`),
    };
  }
  const bash = (
    command: string,
    extra: Partial<ClaudeRuntimeConfig> = {},
    shell: string | null = workspace,
    more: Record<string, unknown> = {},
  ) => call("Bash", { command, ...more }, extra, shell);
  const TEE = "echo alpha | tee notes/a.txt";
  const FORCED = "git status && git add -f notes/sample.txt";
  type Mode = Partial<ClaudeRuntimeConfig>;

  // Lines the readers used to let through, lines they kept for a person, and
  // paths either side of the workspace: the answer is the same for all.
  const PROMPTS: [string, (mode: Mode) => ReturnType<typeof call>][] = [
    ["a line the readers passed", (mode) => bash(OWNER, mode)],
    ["a tee inside the workspace", (mode) => bash(TEE, mode)],
    ["a network call", (mode) => bash("curl -s https://example.test", mode)],
    ["a part an ask rule named", (mode) => bash(FORCED, mode)],
    ["a secret path written", (mode) => bash("echo x > .env.local", mode)],
    [
      "a path outside the workspace",
      (mode) => bash("echo x > ../out.txt", mode),
    ],
    ["a call the gate never saw", (mode) => bash(TEE, mode, null)],
    [
      "a call that asks to leave the sandbox",
      (mode) => bash(TEE, mode, workspace, { dangerouslyDisableSandbox: true }),
    ],
    [
      "a file written inside the workspace",
      (mode) =>
        call(
          "Write",
          {
            file_path: join(workspace, ".vscode", "settings.json"),
            content: "x",
          },
          mode,
        ),
    ],
    [
      "a file written outside the workspace",
      (mode) =>
        call(
          "Write",
          { file_path: join(root, "outside.txt"), content: "x" },
          mode,
        ),
    ],
    [
      "a question with nothing to show",
      (mode) => call("AskUserQuestion", { questions: [] }, mode),
    ],
  ];

  for (const permissionMode of ["default", "auto"] as const) {
    test(`${permissionMode}: a permission prompt gets the same refusal, before any reader or person`, async () => {
      for (const [name, prompt] of PROMPTS) {
        expect([name, await prompt({ permissionMode })]).toEqual([
          name,
          {
            asked: 0,
            behavior: "deny",
            message: PERMISSION_PROMPT_REFUSED,
            audit: ["deny:hook_deny"],
          },
        ]);
      }
    });
  }

  test("a question still goes to a person", async () => {
    for (const permissionMode of ["default", "auto"] as const) {
      const result = await call(
        "AskUserQuestion",
        {
          questions: [
            { question: "Which branch?", options: [{ label: "main" }] },
          ],
        },
        { permissionMode },
      );
      expect(result).toEqual({
        asked: 1,
        behavior: "deny",
        message: "needs a person",
        audit: [],
      });
    }
  });
});
