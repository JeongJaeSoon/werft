import { afterEach, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";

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

import {
  ClaudeSdkRuntime,
  shellEnvironmentFile,
  writeEngineSettings,
} from "./runtime.ts";

const MODEL = "claude-sonnet-4-5";

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;

afterEach(async () => {
  server?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
});

// Holds the pinned engine to reading the file before a Bash command and
// nowhere else.
test("shell values reach a Bash command, quoted as written, and not a hook or an MCP server", async () => {
  isolated = await createIsolatedWorkspace({ prefix: "94s-3659-" });
  const { home, root, workspace } = isolated;
  const value = 'it\'s $HOME `id` "as is"\nsecond line';
  const inBash = join(root, "bash.txt");
  const inHook = join(root, "hook.txt");
  const inMcp = join(root, "mcp.txt");
  const probe = (target: string) =>
    `printf %s "\${SCENE_FLAG-unset}" > '${target}'`;
  await mkdir(join(workspace, ".claude"), { recursive: true });
  await writeFile(
    join(workspace, ".claude", "settings.json"),
    JSON.stringify({
      hooks: {
        UserPromptSubmit: [
          { hooks: [{ type: "command", command: probe(inHook) }] },
        ],
      },
    }),
  );
  server = startFakeAnthropicServer((_request, index) =>
    index === 0
      ? toolReply("Bash", { command: probe(inBash) }, "toolu_probe")
      : textReply("done"),
  );

  const run = new ClaudeSdkRuntime({
    endpoints: [server.url],
    models: [MODEL],
  }).start(
    {
      claudeConfigDir: home,
      correlationId: "shell",
      cwd: workspace,
      home,
      maxTurns: 3,
      // Not a real server: it records its environment and exits.
      mcpServers: {
        probe: {
          type: "stdio",
          command: "/bin/sh",
          args: ["-c", probe(inMcp)],
        },
      },
      mode: "new",
      model: MODEL,
      profile: {
        kind: "anthropic",
        endpoint: server.url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      shellEnvironment: { SCENE_FLAG: value },
      settingSources: ["project"],
      tools: ["Bash"],
    },
    { onPermission: async () => ({ behavior: "allow" }) },
  );
  const consume = (async () => {
    for await (const frame of run) {
      if (frame.envelope.message.type === "result") run.finishInput();
    }
  })();
  run.send({ message: "probe", uuid: crypto.randomUUID() });
  await consume;

  expect(await readFile(inBash, "utf8")).toBe(value);
  expect(await readFile(inHook, "utf8")).toBe("unset");
  expect(await readFile(inMcp, "utf8")).toBe("unset");
}, 60_000);

test("the engine's file tools may not rewrite the shell values", async () => {
  isolated = await createIsolatedWorkspace({ prefix: "94s-3659-" });
  const config = { claudeConfigDir: isolated.home, home: isolated.home };
  const denied = async (shellEnvironment?: Record<string, string>) =>
    JSON.parse(
      await readFile(
        writeEngineSettings(
          { ...config, ...(shellEnvironment && { shellEnvironment }) },
          {},
        ),
        "utf8",
      ),
    ).permissions.deny as string[];
  const rule = "Edit(~/shell-environment.sh)";
  expect(await denied({ STAGE: "test" })).toContain(rule);
  expect(await denied()).not.toContain(rule);
});

test("a name the engine already has is left to it", async () => {
  isolated = await createIsolatedWorkspace({ prefix: "94s-3659-" });
  const config = {
    claudeConfigDir: isolated.home,
    shellEnvironment: { PATH: "/elsewhere", STAGE: "test" },
  };
  const added = shellEnvironmentFile(config, { PATH: "/bin" });
  expect(await readFile(added.CLAUDE_ENV_FILE ?? "", "utf8")).toBe(
    "export STAGE='test'\n",
  );
  expect(shellEnvironmentFile({ ...config, shellEnvironment: {} }, {})).toEqual(
    {},
  );
});
