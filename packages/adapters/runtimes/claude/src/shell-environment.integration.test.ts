import { afterEach, expect, test } from "bun:test";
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
  repositoryEnvironments: (
    commits: Record<string, string>,
  ) => Promise<readonly RepositoryEnvironment[]>,
) {
  isolated = await createIsolatedWorkspace({ prefix: "94s-3768-" });
  const { home, root, workspace } = isolated;
  const git = isolatedGit(() => home);
  const commits: Record<string, string> = {};
  for (const id of ["web", "api", "docs", "bare"]) {
    const at = id === "web" ? workspace : join(root, id);
    await mkdir(at, { recursive: true });
    await git(at, "init", "--quiet", "--initial-branch=main");
    await git(at, "commit", "--quiet", "--allow-empty", "-m", id);
    commits[id] = (await git(at, "rev-parse", "HEAD")).trim();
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
      repositoryEnvironments: () => repositoryEnvironments(commits),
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
      // A branch that follows no remote, with a commit of its own.
      "git switch --quiet -c api-next --no-track && git -c user.name=t -c user.email=t@example.test commit --quiet --allow-empty -m next",
      PROBE,
      "git switch --quiet -c docs-work docs/main",
      PROBE,
      "git switch --quiet --detach bare/main",
      PROBE,
      "git switch --quiet main",
      PROBE,
    ],
    async ({ api = "", docs = "", bare = "" }) => [
      {
        repositoryId: "api",
        commit: api,
        values: { STAGE: value, API_ONLY: "api" },
      },
      { repositoryId: "docs", commit: docs, values: { STAGE: "of-docs" } },
      { repositoryId: "bare", commit: bare, values: {} },
    ],
  );
  expect(seenIn(requests.at(-1))).toEqual([
    "of-web,unset,web",
    "of-web,unset,web",
    `${value},api,unset`,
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
    async ({ api = "" }) => {
      asked += 1;
      if (asked === 1) throw new Error("no answer");
      return [
        { repositoryId: "api", commit: api, values: { STAGE: "of-api" } },
      ];
    },
  );
  expect(requests[1]).toContain("could not set the environment variables");
  expect(seenIn(requests.at(-1))).toEqual([
    "of-web,unset,web",
    "of-api,unset,unset",
  ]);
}, 90_000);

test("the engine's file tools may not rewrite the shell values", async () => {
  isolated = await createIsolatedWorkspace({ prefix: "94s-3659-" });
  const settings = writeEngineSettings(
    { claudeConfigDir: isolated.home, home: isolated.home },
    {},
  );
  const { permissions } = JSON.parse(await readFile(settings, "utf8"));
  expect(permissions.deny).toContain("Edit(~/shell-environment.sh)");
  expect(permissions.deny).toContain("Edit(~/shell-environment-loader.sh)");
});

test("a name the engine already has is left to it, whichever repository gives it", async () => {
  isolated = await createIsolatedWorkspace({ prefix: "94s-3659-" });
  const config = {
    claudeConfigDir: isolated.home,
    shellEnvironment: { PATH: "/elsewhere", STAGE: "test" },
  };
  const { values } = shellEnvironmentPaths(config);
  const shell = startShellEnvironment(config, { PATH: "/bin" });
  expect(await readFile(values, "utf8")).toBe("export STAGE='test'\n");
  shell.attach([
    {
      repositoryId: "api",
      commit: "a".repeat(40),
      values: { PATH: "/elsewhere", STAGE: "api" },
    },
  ]);
  const attached = await readFile(values, "utf8");
  expect(attached).toContain("export STAGE='api'\n");
  expect(attached).not.toContain("/elsewhere");
  // Every start writes both anew: nothing stays of the last one's.
  startShellEnvironment({ claudeConfigDir: isolated.home }, {});
  expect(await readFile(values, "utf8")).toBe("");
});
