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
import { sentSize } from "../packages/adapters/runtimes/claude/src/auto-mode.ts";
import { modeSettings } from "../packages/adapters/runtimes/claude/src/engine-settings.ts";
import {
  RULES_SIZE,
  rulesSize,
} from "../packages/adapters/runtimes/claude/src/workspace-permissions.ts";
import { trustedGitHubTools } from "../packages/platform/src/catalog/bindings.ts";

// Whether all an owner may write still fits what the engine sends the judge,
// beside the most tools a session is allowed by name. What the engine sends of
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

const FOLDERS = {
  cwd: "/workspace",
  claudeConfigDir: "/home/bun/.claude",
  readableDirectories: ["/home/bun/attachments"],
};

/** What a session has left for the owners' rules, in bytes. */
function roomOf(session: { trusted: boolean; attached: boolean }): number {
  const settings = modeSettings({
    cwd: FOLDERS.cwd,
    permissionMode: "auto",
    ...session,
    allowedTools: [...WERFT_TOOLS, ...(session.trusted ? GITHUB_TOOLS : [])],
    resourceServer: "werft",
  });
  if (!("autoMode" in settings) || settings.autoMode === undefined) {
    throw new Error("not in auto mode");
  }
  return (
    RULES_SIZE - rulesSize(settings.permissions, settings.autoMode, FOLDERS)
  );
}

/** One place's rules at the limit, each as long as the others. */
function full(character: string, rows: number): string[] {
  const each = AUTO_MODE_ALLOW_RULE_LIMITS.total / rows / character.length;
  return Array.from({ length: rows }, () => character.repeat(each));
}

describe("both places full of allow rules, beside the most tools allowed by name", () => {
  for (const [session, kind] of [
    ["a session", { trusted: false, attached: false }],
    ["a session with GitHub", { trusted: true, attached: false }],
    ["a session attached to a thread", { trusted: false, attached: true }],
  ] as const) {
    for (const [name, character] of [
      ["Korean", "가"],
      ["Japanese", "あ"],
      ["emoji", "😀"],
      ["quotes", '"'],
      ["line ends", "\n"],
    ] as const) {
      test(`${session}, ${name}`, () => {
        const { count } = AUTO_MODE_ALLOW_RULE_LIMITS;
        for (const rows of [2, count]) {
          const rules = full(character, rows);
          const taken = [...rules, ...rules].reduce(
            (size, rule) => size + sentSize(rule) + 1,
            0,
          );
          expect(taken).toBeLessThanOrEqual(roomOf(kind));
        }
      });
    }
  }
});

test("the tools' names take no more room than those of the engine's test", () => {
  const there = Array.from(
    { length: 30 },
    () => "mcp__werft__tool_of_a_name_10",
  );
  expect(sentSize(WERFT_TOOLS)).toBeLessThanOrEqual(sentSize(there));
});
