import { describe, expect, test } from "bun:test";
import {
  AUTO_MODE_ALLOW_RULE_LIMITS,
  BUILTIN_TOOL_GROUPS,
  GITHUB_MCP_FIXED_TOOLS,
} from "@werft-ai/contracts";
import {
  handoffPart,
  sessionRoutinesPart,
  sessionStopWorkPart,
} from "@werft-ai/platform";
import { werftMcpParts } from "../apps/control-host/src/api/routes/extensions/builtin/werft-mcp.ts";
import { workerConfigFromEnv } from "../apps/worker/src/config.ts";
import { turnFilesDirectory } from "../apps/worker/src/turn-files.ts";
import { kubernetesConfigFromEnv } from "../packages/adapters/execution/kubernetes/src/config.ts";
import { checkoutDirOf } from "../packages/adapters/execution/kubernetes/src/specs.ts";
import { localDockerConfigFromEnv } from "../packages/adapters/execution/local-docker/src/config.ts";
import {
  liveAutoMode,
  sentSize,
} from "../packages/adapters/runtimes/claude/src/auto-mode.ts";
import { modeSettings } from "../packages/adapters/runtimes/claude/src/engine-settings.ts";
import {
  RULES_SIZE,
  rulesSize,
} from "../packages/adapters/runtimes/claude/src/workspace-permissions.ts";
import { trustedGitHubTools } from "../packages/platform/src/catalog/bindings.ts";
import { engineToolsConfigOf } from "../packages/platform/src/workers/worker-gateway-egress-record.ts";

// Whether all an owner may write still fits what the engine sends the judge,
// beside the most tools a session is allowed by name and its private
// repositories, in the folders each backend gives it. What the engine sends of
// it is in `owner-allow-rules.integration.test.ts`.

/** Read for nothing but the tools' names: no store is asked. */
const NO_STORES = {} as never;
const WERFT_TOOLS = [
  ...werftMcpParts({ version: "test" }, NO_STORES),
  handoffPart(NO_STORES),
  sessionRoutinesPart(NO_STORES),
  sessionStopWorkPart(NO_STORES),
]
  .flatMap((part) => part.tools ?? [])
  .map(({ name }) => `mcp__werft__${name}`);
const GITHUB_TOOLS = trustedGitHubTools(
  GITHUB_MCP_FIXED_TOOLS.map((name) => `mcp__github__${name}`),
);

/** The folders of a session whose backend starts its worker in these two. */
function foldersIn(homeDir: string, workspaceDir: string) {
  const { runtime } = workerConfigFromEnv({
    AWS_REGION: "ap-northeast-1",
    HOME: homeDir,
    S3_BUCKET: "sessions",
    WORKER_BOOTSTRAP_NONCE: "wln_test",
    WORKER_EGRESS_CREDENTIAL_URL: "http://egress-proxy:3129/",
    WORKER_EXECUTION_GENERATION: "1",
    WORKER_EXECUTION_ID: "exec-1",
    WORKER_GATEWAY_URL: "http://control-host:8080/",
    WORKER_OBJECT_PREFIX: "sessions/abc/",
    WORKER_PROVIDER_MAX_RETRIES: "2",
    WORKER_WORKSPACE_DIR: workspaceDir,
  });
  return {
    cwd: runtime.cwd,
    claudeConfigDir: runtime.claudeConfigDir,
    readableDirectories: [turnFilesDirectory(runtime.home)],
  };
}
/** With none of the settings an installation may change. */
const INSTALLATION = {
  AWS_REGION: "ap-northeast-1",
  EXECUTION_EGRESS_PROXY_URL: "http://egress-proxy:3128",
  S3_BUCKET: "sessions",
  WORKER_GATEWAY_URL: "http://control-host:8080",
  WORKER_IMAGE: "werft-worker:test",
};
const docker = localDockerConfigFromEnv(INSTALLATION);
const kubernetes = kubernetesConfigFromEnv(INSTALLATION, () => "agents");
const BACKENDS = {
  Docker: foldersIn(docker.homeDir, docker.workspaceDir),
  Kubernetes: foldersIn(kubernetes.homeDir, checkoutDirOf(kubernetes)),
};

const WEB_TOOLS = {
  "web search on": {},
  "web search off": { webSearchOff: true },
  "both web tools off": { webSearchOff: true, webFetchOff: true },
  "every built-in tool off": {
    builtinTools: { ask: [], block: Object.values(BUILTIN_TOOL_GROUPS).flat() },
  },
};
const SESSIONS = {
  // One attached to a thread too: its claim trusts no GitHub tool.
  "a session whose every tool is judged": { trusted: false },
  "a session with GitHub": { trusted: true },
};
/** Of an ordinary length, with their host 30 characters. */
const repositories = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    `github.com/acme-org/app-${i}-`.padEnd(30, "x"),
  );

/** What a session tells auto mode, and has left for what holds now, in bytes. */
function roomOf(
  folders: (typeof BACKENDS)["Docker"],
  session: { trusted: boolean },
  web: Parameters<typeof engineToolsConfigOf>[0],
) {
  const settings = modeSettings({
    cwd: folders.cwd,
    permissionMode: "auto",
    ...session,
    allowedTools: [...WERFT_TOOLS, ...(session.trusted ? GITHUB_TOOLS : [])],
    resourceServer: "werft",
  });
  if (!("autoMode" in settings) || settings.autoMode === undefined) {
    throw new Error("not in auto mode");
  }
  const { autoMode, permissions } = settings;
  const { ask, deny } = permissions;
  const off = engineToolsConfigOf(web, { permission_rules: true });
  const rules = { ask, deny: [...deny, ...(off.disallowed_tools ?? [])] };
  return { autoMode, room: RULES_SIZE - rulesSize(rules, autoMode, folders) };
}

/** One place's rules at the limit, each as long as the others. */
function full(character: string, rows: number): string[] {
  const each = AUTO_MODE_ALLOW_RULE_LIMITS.total / rows / character.length;
  return Array.from({ length: rows }, () => character.repeat(each));
}

for (const [backend, folders] of Object.entries(BACKENDS)) {
  describe(`both places full of allow rules, beside the most tools allowed by name, in ${backend}'s folders`, () => {
    for (const [session, kind] of Object.entries(SESSIONS)) {
      for (const [tools, web] of Object.entries(WEB_TOOLS)) {
        test.each([
          ["Korean", "가"],
          ["Japanese", "あ"],
          ["emoji", "😀"],
          ["quotes", '"'],
          ["line ends", "\n"],
        ])(`${session}, ${tools}, %s`, async (_, character) => {
          const { count } = AUTO_MODE_ALLOW_RULE_LIMITS;
          const { autoMode, room } = roomOf(folders, kind, web);
          for (const rows of [2, count]) {
            const rules = full(character, rows);
            const written = [...rules, ...rules];
            // The names go first, and the session's own, the first, last.
            for (const held of [29, 1_000]) {
              const names = repositories(held);
              const left = { rules: 0, names: 0 };
              let sent = autoMode;
              await liveAutoMode(
                { autoMode, room },
                undefined,
                {
                  allowRules: async () => written,
                  privateRepositories: async () => ({ names, every: true }),
                },
                async (told) => {
                  sent = told.autoMode;
                },
                {
                  allowRules: (without) => {
                    left.rules = without;
                  },
                  privateRepositories: (without) => {
                    left.names = without;
                  },
                },
              ).asInputStarts();
              expect(sent.allow).toEqual([...autoMode.allow, ...written]);
              expect(left.rules).toBe(0);
              const told = held - left.names;
              // With each refused by name, fewer repositories fit: the judge
              // then asks more, and is told of every rule all the same.
              expect(told).toBeGreaterThanOrEqual(
                "builtinTools" in web ? 20 : 29,
              );
              expect(sent.environment.at(-1)).toContain(
                names
                  .slice(0, told)
                  .map((name) => `\`${name}\``)
                  .join(", "),
              );
              expect(sent.environment.at(-1)?.split("`, `")).toHaveLength(told);
            }
          }
        });
      }
    }
  });
}

test("the folders of the engine's test are the longer ones a backend gives", () => {
  expect(BACKENDS.Kubernetes).toEqual({
    cwd: "/workspace/repo",
    claudeConfigDir: "/home/worker/.claude",
    readableDirectories: ["/home/worker/attachments"],
  });
  const lengthOf = (folders: object) => JSON.stringify(folders).length;
  expect(lengthOf(BACKENDS.Docker)).toBeLessThanOrEqual(
    lengthOf(BACKENDS.Kubernetes),
  );
});

test("the tools' names take no more room than those of the engine's test", () => {
  const there = Array.from(
    { length: 30 },
    () => "mcp__werft__tool_of_a_name_10",
  );
  expect(sentSize(WERFT_TOOLS)).toBeLessThanOrEqual(sentSize(there));
});
