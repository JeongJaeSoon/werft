import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";

import { join } from "node:path";
import type { RepositoryEnvironment } from "@werft-ai/runtime-core";
import {
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  type FakePlatformMcp,
  startFakePlatformMcp,
} from "@werft-ai/testkit/fake-platform-mcp";
import { isolatedGit } from "@werft-ai/testkit/git";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";

import { remoteMcpRelay } from "./remote-mcp.ts";
import { ClaudeSdkRuntime, writeEngineSettings } from "./runtime.ts";
import {
  ATTACH_TOOL,
  shellEnvironmentPaths,
  startShellEnvironment,
} from "./shell-environment.ts";

const MODEL = "claude-sonnet-4-5";

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;
let platform: FakePlatformMcp | undefined;

afterEach(async () => {
  server?.stop();
  await platform?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
  platform = undefined;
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

/**
 * One turn of the pinned engine in a work tree that has `web` checked out and
 * the remotes `api`, `docs` and `bare`, whose model makes each call in order:
 * a shell command, or the attach call.
 */
async function attachScene(
  steps: readonly (string | typeof ATTACH_TOOL)[],
  repositoryEnvironments: () => Promise<readonly RepositoryEnvironment[]>,
) {
  isolated = await createIsolatedWorkspace({ prefix: "94s-3768-" });
  const { home, root, workspace } = isolated;
  const git = isolatedGit(() => home);
  for (const id of ["web", "api", "docs", "bare"]) {
    const at = id === "web" ? workspace : join(root, id);
    await mkdir(at, { recursive: true });
    await git(at, "init", "--quiet", "--initial-branch=main");
    await git(at, "commit", "--quiet", "--allow-empty", "-m", id);
    if (id !== "web") {
      await git(workspace, "remote", "add", id, at);
      await git(workspace, "fetch", "--quiet", id);
    }
  }
  const bearer = crypto.randomUUID();
  platform = startFakePlatformMcp({ bearer, tool: "attach_repository" });
  server = startFakeAnthropicServer((_request, index) => {
    const step = steps[index];
    if (step === undefined) return textReply("done");
    return step === ATTACH_TOOL
      ? toolReply(ATTACH_TOOL, {}, `toolu_${index}`)
      : toolReply("Bash", { command: step }, `toolu_${index}`);
  });
  const run = new ClaudeSdkRuntime({
    endpoints: [server.url],
    models: [MODEL],
  }).start(
    {
      claudeConfigDir: home,
      correlationId: "attach",
      cwd: workspace,
      home,
      maxTurns: steps.length + 2,
      identities: { mcpServers: { github: "binding-1" } },
      mcpServers: {
        github: remoteMcpRelay({
          name: "github",
          url: platform.url,
          token: bearer,
          tools: [ATTACH_TOOL],
          platform: true,
        }),
      },
      mode: "new",
      model: MODEL,
      profile: {
        kind: "anthropic",
        endpoint: server.url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      servedTools: [ATTACH_TOOL],
      settingSources: [],
      shellEnvironment: { STAGE: "of-web", WEB_ONLY: "web" },
      tools: ["Bash"],
    },
    {
      onPermission: async () => ({ behavior: "allow" }),
      repositoryEnvironments,
    },
  );
  const consume = (async () => {
    for await (const frame of run) {
      if (frame.envelope.message.type === "result") run.finishInput();
    }
  })();
  run.send({ message: "attach", uuid: crypto.randomUUID() });
  await consume;
  expect(platform.calls()).toBe(steps.filter((s) => s === ATTACH_TOOL).length);
  const [loader, values] = await Promise.all(
    Object.values(shellEnvironmentPaths({ claudeConfigDir: home })).map(
      (path) => readFile(path, "utf8"),
    ),
  );
  return {
    loader,
    values,
    requests: server.requests.map((request) => JSON.stringify(request.body)),
  };
}

const PROBE = `printf 'seen:%s,%s,%s;' "\${STAGE-unset}" "\${API_ONLY-unset}" "\${WEB_ONLY-unset}"`;
const seenIn = (request: string | undefined) =>
  [...(request ?? "").matchAll(/seen:([^;%]*);/g)].map(([, seen]) => seen);

// Holds the pinned engine to running what the values file says now, though it
// read the file it was given only once, before the attach.
test("an attached repository's values reach the commands run on its branches, and no other repository's do", async () => {
  const value = `it's ${crypto.randomUUID()}`;
  const { requests, loader } = await attachScene(
    [
      PROBE,
      ATTACH_TOOL,
      PROBE,
      "git switch --quiet -c api-work api/main",
      PROBE,
      "git switch --quiet -c docs-work docs/main",
      PROBE,
      "git switch --quiet -c bare-work bare/main",
      PROBE,
      "git switch --quiet main",
      PROBE,
    ],
    async () => [
      { repositoryId: "api", values: { STAGE: value, API_ONLY: "api" } },
      { repositoryId: "docs", values: { STAGE: "of-docs" } },
      { repositoryId: "bare", values: {} },
    ],
  );
  expect(seenIn(requests.at(-1))).toEqual([
    "of-web,unset,web",
    "of-web,unset,web",
    `${value},api,unset`,
    "of-docs,unset,unset",
    "unset,unset,unset",
    "of-web,unset,web",
  ]);
  // The one text the engine keeps holds no value.
  expect(loader).not.toContain(value);
  // Nor is the model told one: it saw them only in what the commands printed.
  expect(requests[2]).not.toContain(value);
  expect(requests[2]).not.toContain("could not set");
}, 90_000);

test("values that could not be fetched leave the start's in place, and the model is told to attach again", async () => {
  let asked = 0;
  const { requests } = await attachScene(
    [
      ATTACH_TOOL,
      "git switch --quiet -c api-work api/main",
      PROBE,
      ATTACH_TOOL,
      PROBE,
    ],
    async () => {
      asked += 1;
      if (asked === 1) throw new Error("no answer");
      return [{ repositoryId: "api", values: { STAGE: "of-api" } }];
    },
  );
  expect(requests[1]).toContain("could not set the environment variables");
  expect(seenIn(requests.at(-1))).toEqual([
    "of-web,unset,web",
    "of-api,unset,unset",
  ]);
}, 90_000);

/**
 * A workspace that started from `origin`, with two repositories attached that
 * share its history: `fork`, one commit ahead of it, and `next`, one ahead of
 * `fork`. `seen` is what a command run in a folder of it finds set; it also
 * fails the test when the shell itself said anything or ran git.
 */
async function sharedHistory() {
  isolated = await createIsolatedWorkspace({ prefix: "94s-3768-" });
  const { home, root, workspace } = isolated;
  const git = isolatedGit(() => home);
  const commit = (at: string, message: string) =>
    git(at, "commit", "--quiet", "--allow-empty", "-m", message);
  const source = join(root, "source");
  await mkdir(source);
  await git(source, "init", "--quiet", "--initial-branch=main");
  await commit(source, "first");
  await git(workspace, "init", "--quiet");
  for (const id of ["origin", "fork", "next"]) {
    if (id !== "origin") await commit(source, id);
    await git(source, "branch", id);
    await git(workspace, "remote", "add", id, source);
    await git(workspace, "fetch", "--quiet", id);
  }
  await git(workspace, "switch", "--quiet", "-c", "main", "origin/origin");

  const bin = join(root, "bin");
  const ranGit = join(root, "ran-git");
  await mkdir(bin);
  await writeFile(join(bin, "git"), `#!/bin/sh\n: >'${ranGit}'\n`, {
    mode: 0o755,
  });
  const config = {
    claudeConfigDir: home,
    cwd: workspace,
    shellEnvironment: { STAGE: "start" },
  };
  const { variables, attach } = startShellEnvironment(config, {});
  attach([
    { repositoryId: "fork", values: { STAGE: "fork" } },
    { repositoryId: "next", values: { STAGE: "next" } },
  ]);
  const seen = (at: string) => {
    const said = ["sh", "bash"].map((shell) => {
      const { stdout, stderr } = Bun.spawnSync(
        [
          Bun.which(shell) ?? shell,
          "-c",
          `. '${variables.CLAUDE_ENV_FILE}' && printf %s "$STAGE"`,
        ],
        { cwd: at, env: { PATH: bin } },
      );
      return `${stdout}${stderr}`;
    });
    expect(existsSync(ranGit)).toBe(false);
    expect(said[1]).toBe(said[0] ?? "");
    return said[0];
  };
  return { commit, git, seen, source, workspace };
}

test("repositories that share history keep their own values: a branch gets those of the one it follows", async () => {
  const { commit, git, seen, workspace } = await sharedHistory();
  expect(seen(workspace)).toBe("start");
  // The start repository's branches, one that follows none included.
  await git(workspace, "switch", "--quiet", "-c", "work");
  await commit(workspace, "work");
  expect(seen(workspace)).toBe("start");
  for (const id of ["fork", "next"]) {
    await git(
      workspace,
      "switch",
      "--quiet",
      "-c",
      `${id}/work`,
      `${id}/${id}`,
    );
    await commit(workspace, "work");
    expect(seen(workspace)).toBe(id);
  }
  // Nothing says whose these are, though they hold an attached commit.
  await git(workspace, "switch", "--quiet", "-c", "loose", "--no-track");
  expect(seen(workspace)).toBe("start");
  await git(workspace, "switch", "--quiet", "--detach", "fork/fork");
  expect(seen(workspace)).toBe("start");
  await git(workspace, "switch", "--quiet", "fork/work");
  expect(seen(workspace)).toBe("fork");
}, 60_000);

test("the shell environment runs no git, whatever folder a command runs in", async () => {
  const { git, seen, source, workspace } = await sharedHistory();
  await git(workspace, "switch", "--quiet", "-c", "work", "fork/fork");
  const [folder = "", bare = "", tree = "", module = ""] = [
    "a folder/deeper",
    "bare",
    "tree",
    "module",
  ].map((name) => join(workspace, name));
  await mkdir(folder, { recursive: true });
  await git(workspace, "init", "--quiet", "--bare", bare);
  await git(workspace, "worktree", "add", "--quiet", "-b", "other", tree);
  await git(
    workspace,
    ...["-c", "protocol.file.allow=always"],
    ...["submodule", "--quiet", "add", source, module],
  );
  // Folders of the workspace's own repository, whatever they look like.
  for (const at of [workspace, folder, bare]) expect(seen(at)).toBe("fork");
  // Other repositories, or another branch than the workspace's.
  for (const at of [tree, module, source]) expect(seen(at)).toBe("start");
}, 60_000);

test("a command finds what the worker put in front while the engine ran, and waits for it", async () => {
  isolated = await createIsolatedWorkspace({ prefix: "tool-commands-" });
  const { home, root, workspace } = isolated;
  const commandsFile = join(root, "commands.sh");
  const tools = join(root, "tools");
  const found = join(root, "found.txt");
  await mkdir(tools);
  await writeFile(join(tools, "scene-tool"), "#!/bin/sh\necho 22\n", {
    mode: 0o755,
  });
  const probe = `(scene-tool 2>/dev/null || echo none) >> '${found}'`;
  server = startFakeAnthropicServer((_request, index) =>
    index < 2
      ? toolReply("Bash", { command: probe }, `toolu_probe_${index}`)
      : textReply("done"),
  );
  let calls = 0;
  const run = new ClaudeSdkRuntime({
    endpoints: [server.url],
    models: [MODEL],
  }).start(
    {
      claudeConfigDir: home,
      commandsFile,
      correlationId: "commands",
      cwd: workspace,
      home,
      maxTurns: 4,
      mode: "new",
      model: MODEL,
      profile: {
        kind: "anthropic",
        endpoint: server.url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      tools: ["Bash"],
    },
    {
      onPermission: async () => ({ behavior: "allow" }),
      precheckTool: async () => {
        calls += 1;
        if (calls === 2) {
          await Bun.sleep(300);
          await writeFile(commandsFile, `export PATH='${tools}':"$PATH"\n`);
        }
        return null;
      },
    },
  );
  const consume = (async () => {
    for await (const frame of run) {
      if (frame.envelope.message.type === "result") run.finishInput();
    }
  })();
  run.send({ message: "probe", uuid: crypto.randomUUID() });
  await consume;
  expect(await readFile(found, "utf8")).toBe("none\n22\n");
}, 60_000);

test("the engine's file tools may not rewrite the shell values", async () => {
  isolated = await createIsolatedWorkspace({ prefix: "94s-3659-" });
  const settings = writeEngineSettings(
    {
      claudeConfigDir: isolated.home,
      commandsFile: join(isolated.home, "commands.sh"),
      home: isolated.home,
    },
    {},
  );
  const { permissions } = JSON.parse(await readFile(settings, "utf8"));
  expect(permissions.deny).toContain("Edit(~/commands.sh)");
  expect(permissions.deny).toContain("Edit(~/shell-environment.sh)");
  expect(permissions.deny).toContain("Edit(~/shell-environment-loader.sh)");
});

test("a name the engine already has is left to it, whichever repository gives it", async () => {
  isolated = await createIsolatedWorkspace({ prefix: "94s-3659-" });
  const config = {
    claudeConfigDir: isolated.home,
    cwd: isolated.workspace,
    shellEnvironment: { PATH: "/elsewhere", STAGE: "test" },
  };
  const { values } = shellEnvironmentPaths(config);
  const shell = startShellEnvironment(config, { PATH: "/bin" });
  expect(await readFile(values, "utf8")).toBe("export STAGE='test'\n");
  shell.attach([
    {
      repositoryId: "api",
      values: { PATH: "/elsewhere", STAGE: "api" },
    },
  ]);
  const attached = await readFile(values, "utf8");
  expect(attached).toContain("export STAGE='api'\n");
  expect(attached).not.toContain("/elsewhere");
  // Every start writes both anew: nothing stays of the last one's.
  startShellEnvironment({ ...config, shellEnvironment: {} }, {});
  expect(await readFile(values, "utf8")).toBe("");
});
