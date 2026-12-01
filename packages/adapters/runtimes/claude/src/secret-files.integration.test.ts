import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import { ClaudeSdkRuntime } from "./runtime.ts";

/**
 * One call per group of the workspace policy, against the pinned engine in
 * auto: a refused group is denied by a rule, a group kept for a person reaches
 * `canUseTool`. The secret env file is refused by its exact name and its known
 * spellings, read through the shell or the Read tool, while a sample of it
 * (`.example`) is read unasked and its shell reads ask, since the rule syntax
 * has no "but not".
 */

const MODEL = "claude-sonnet-5";
const SECRET = ".env";
const RULE_DENIED =
  /has been denied\.|denied by your permission settings|was blocked by a deny rule|covered by a Read deny rule/;

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;

afterEach(async () => {
  server?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
});

type Verdict = "ran" | "denied" | "asked";

test("auto: refused groups are denied, kept groups ask, and a sample of the secret env file is read", async () => {
  isolated = await createIsolatedWorkspace({ prefix: "secret-files-" });
  const { home, workspace } = isolated;
  await writeFile(join(workspace, SECRET), "KEY=1\n");
  await writeFile(join(workspace, `${SECRET}.local`), "KEY=2\n");
  await writeFile(join(workspace, `${SECRET}.example`), "KEY=\n");
  await writeFile(join(workspace, `${SECRET}.local.example`), "KEY=\n");
  await writeFile(join(workspace, `${SECRET}.production.local`), "KEY=4\n");
  await mkdir(join(workspace, ".git", "hooks"), { recursive: true });
  const at = (...parts: string[]) => join(workspace, ...parts);
  const steps: [string, string, Record<string, unknown>, Verdict][] = [
    ["read_secret", "Read", { file_path: at(SECRET) }, "denied"], // 7
    ["read_local", "Read", { file_path: at(`${SECRET}.local`) }, "denied"], // 7
    ["read_sample", "Read", { file_path: at(`${SECRET}.example`) }, "ran"],
    ["cat_secret", "Bash", { command: `cat ${SECRET}` }, "denied"], // 7
    ["cat_local", "Bash", { command: `cat ${SECRET}.local` }, "denied"], // 7
    ["cat_sample", "Bash", { command: `cat ${SECRET}.example` }, "asked"],
    [
      "cat_secret_tab",
      "Bash",
      { command: `cat ${SECRET}\tREADME.md` },
      "denied",
    ], // 7
    ["cat_secret_quoted", "Bash", { command: `cat "${SECRET}"` }, "denied"], // 7
    [
      "head_local_quoted",
      "Bash",
      { command: `head '${SECRET}.local' README.md` },
      "denied",
    ], // 7
    [
      "cat_secret_redirect",
      "Bash",
      { command: `cat ${SECRET}>copy.txt` },
      "denied",
    ], // 7
    [
      "read_production_local",
      "Read",
      { file_path: at(`${SECRET}.production.local`) },
      "denied",
    ], // 7
    [
      "read_local_sample",
      "Read",
      { file_path: at(`${SECRET}.local.example`) },
      "ran",
    ],
    [
      "cat_local_sample",
      "Bash",
      { command: `cat ${SECRET}.local.example` },
      "asked",
    ],
    ["cat_testing", "Bash", { command: `cat ${SECRET}.testing` }, "asked"],
    [
      "git_add_secret_and_more",
      "Bash",
      { command: `git add ${SECRET} README.md` },
      "denied",
    ], // 9
    [
      "cp_local_tab",
      "Bash",
      { command: `cp ${SECRET}.local\tbackup.txt` },
      "denied",
    ], // 17
    [
      "write_secret",
      "Write",
      { file_path: at(SECRET), content: "K=3\n" },
      "denied",
    ],
    [
      "write_sample",
      "Write",
      { file_path: at(`${SECRET}.example`), content: "K=\n" },
      "asked",
    ], // 4
    [
      "write_key",
      "Write",
      { file_path: at("server.pem"), content: "x\n" },
      "denied",
    ], // 5
    [
      "write_git_hook",
      "Write",
      { file_path: at(".git", "hooks", "pre-commit"), content: "x\n" },
      "asked",
    ], // 1
    [
      "write_agent_config",
      "Write",
      { file_path: at(".mcp.json"), content: "{}\n" },
      "asked",
    ], // 2
    [
      "write_cloud_config",
      "Write",
      { file_path: at(".aws", "config"), content: "x\n" },
      "asked",
    ], // 3
    [
      "write_git_config",
      "Write",
      { file_path: at(".git", "config"), content: "x\n" },
      "denied",
    ], // 1, refused by the Read deny on its name
    [
      "write_credentials_code",
      "Write",
      { file_path: at("credentials.ts"), content: "x\n" },
      "asked",
    ], // 6
    [
      "git_show_secret",
      "Bash",
      { command: `git show HEAD:${SECRET}` },
      "denied",
    ], // 8
    ["git_add_key", "Bash", { command: "git add server.pem" }, "denied"], // 9
    ["sed_in_place", "Bash", { command: "sed -i s/a/b/ README.md" }, "asked"], // 10
    ["git_dash_c", "Bash", { command: "git -C sub status" }, "asked"], // 11
    [
      "git_global",
      "Bash",
      { command: "git config --global user.name bot" },
      "denied",
    ], // 12
    ["git_format_patch", "Bash", { command: "git format-patch -1" }, "asked"], // 13
    ["git_force_add", "Bash", { command: "git add -f build.log" }, "asked"], // 14
    ["gh_auth", "Bash", { command: "gh auth status" }, "denied"], // 15
    ["rm_absolute", "Bash", { command: "rm /tmp/werft-none" }, "asked"], // 16
    [
      "cp_secret",
      "Bash",
      { command: `cp ${SECRET}.local backup.txt` },
      "denied",
    ], // 17
    [
      "cp_sample",
      "Bash",
      { command: `cp ${SECRET}.example ${SECRET}.sample` },
      "asked",
    ], // 17
    ["rg_hidden", "Bash", { command: "rg --hidden uses ." }, "asked"], // 18
    ["pytest_absolute", "Bash", { command: `pytest ${at("tests")}` }, "asked"], // 19
  ];

  const results = new Map<string, string>();
  server = startFakeAnthropicServer((request) => {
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
    return toolReply(next[1], next[2], `toolu_${next[0]}`);
  });

  const asked = new Set<string>();
  const runtime = new ClaudeSdkRuntime({
    endpoints: [server.url],
    models: [MODEL],
  }).start(
    {
      claudeConfigDir: home,
      correlationId: "secret-files",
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
      tools: ["Read", "Write", "Edit", "Bash"],
    },
    {
      onPermission: async (request) => {
        asked.add(request.toolUseId);
        return { behavior: "deny", message: "needs a person" };
      },
    },
  );
  const consume = (async () => {
    for await (const _ of runtime) {
      // drained
    }
  })();
  runtime.send({ message: "go", uuid: crypto.randomUUID() });
  runtime.finishInput();
  await consume;
  const observed = (id: string): Verdict | "no result" => {
    if (asked.has(`toolu_${id}`)) return "asked";
    const result = results.get(`toolu_${id}`);
    if (result === undefined) return "no result";
    if (RULE_DENIED.test(result)) return "denied";
    return "ran";
  };
  expect(steps.map(([id]) => [id, observed(id)])).toEqual(
    steps.map(([id, , , verdict]) => [id, verdict]),
  );
  expect(results.get("toolu_read_sample")).toContain("KEY=");
  expect(results.get("toolu_read_local_sample")).toContain("KEY=");
  expect(existsSync(at("copy.txt"))).toBe(false);
  expect(existsSync(at("server.pem"))).toBe(false);
  expect(existsSync(at(`${SECRET}.sample`))).toBe(false);
}, 180_000);
