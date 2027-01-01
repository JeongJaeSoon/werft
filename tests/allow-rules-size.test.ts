import { describe, expect, test } from "bun:test";
import {
  AUTO_MODE_ALLOW_RULE_LIMITS,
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
import { sentSize } from "../packages/adapters/runtimes/claude/src/auto-mode.ts";
import { modeSettings } from "../packages/adapters/runtimes/claude/src/engine-settings.ts";
import {
  RULES_SIZE,
  rulesSize,
} from "../packages/adapters/runtimes/claude/src/workspace-permissions.ts";
import { trustedGitHubTools } from "../packages/platform/src/catalog/bindings.ts";
import { webToolsConfigOf } from "../packages/platform/src/workers/worker-gateway-egress-record.ts";

// Whether all an owner may write still fits what the engine sends the judge,
// beside the most tools a session is allowed by name, in the folders each
// backend gives it. What the engine sends of it is in
// `owner-allow-rules.integration.test.ts`.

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
};
const SESSIONS = {
  "a session": { trusted: false, attached: false },
  "a session with GitHub": { trusted: true, attached: false },
  "a session attached to a thread": { trusted: false, attached: true },
};

/** What a session has left for the owners' rules, in bytes. */
function roomOf(
  folders: (typeof BACKENDS)["Docker"],
  session: { trusted: boolean; attached: boolean },
  web: Parameters<typeof webToolsConfigOf>[0],
): number {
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
  const { ask, deny } = settings.permissions;
  const off = webToolsConfigOf(web, { permission_rules: true });
  return (
    RULES_SIZE -
    rulesSize(
      { ask, deny: [...deny, ...(off.disallowed_tools ?? [])] },
      settings.autoMode,
      folders,
    )
  );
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
        ])(`${session}, ${tools}, %s`, (_, character) => {
          const { count } = AUTO_MODE_ALLOW_RULE_LIMITS;
          for (const rows of [2, count]) {
            const rules = full(character, rows);
            const taken = [...rules, ...rules].reduce(
              (size, rule) => size + sentSize(rule) + 1,
              0,
            );
            expect(taken).toBeLessThanOrEqual(roomOf(folders, kind, web));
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
