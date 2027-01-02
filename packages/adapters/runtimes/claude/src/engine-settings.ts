import { GITHUB_MCP_SERVER } from "@werft-ai/contracts";
import { z } from "zod";
import { platformAutoMode } from "./auto-mode.ts";
import planSettings from "./settings/plan.json" with { type: "json" };
import {
  type WorkspaceRules,
  workspaceRules,
} from "./workspace-permissions.ts";

/** Plan mode promises no side effects, so nothing is pre-approved there. */
const plan = z.object({}).strict().parse(planSettings);

/**
 * An `mcp__<server>__<tool>` name the engine's rule syntax reads one way
 * only: no wildcard or bracket, and no `_` at either end of a part or `__`
 * inside one, so `docs` + `_read` and `docs_` + `read` cannot meet.
 */
const EXACT_MCP_NAME =
  /^mcp__[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*__[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/;

/**
 * The tools the platform lets run without the engine's permission stage, as
 * exact allow rules. A name the rule syntax could read another way is left
 * out, so the engine judges that call as it judges any other.
 */
export function engineAllowedTools(names: Iterable<string>): string[] {
  return [...new Set(names)].filter((name) => EXACT_MCP_NAME.test(name));
}

export const isGitHubTool = (tool: string) =>
  tool.startsWith(`mcp__${GITHUB_MCP_SERVER}__`);

/**
 * The auto settings of a run whose GitHub tools pass by rule, apart by when
 * they are told; undefined for a run where none does. The engine adds what it
 * is told while it runs to what it was launched with and takes nothing of that
 * back, so it is launched with what holds either way.
 */
export function withdrawableGitHubTrust(
  trustedTools: readonly string[],
  settings: {
    permissions: WorkspaceRules;
    autoMode: ReturnType<typeof platformAutoMode>;
  },
) {
  const others = trustedTools.filter((tool) => !isGitHubTool(tool));
  if (others.length === trustedTools.length) return undefined;
  const { permissions, autoMode } = settings;
  const allow = permissions.allow.filter((rule) => !isGitHubTool(rule));
  const judged = platformAutoMode(others.length > 0, allow);
  return {
    launched: {
      permissions: { ...permissions, allow },
      autoMode: {
        ...judged,
        environment: judged.environment.filter((entry) =>
          autoMode.environment.includes(entry),
        ),
      },
    },
    trusted: {
      permissions: { allow: permissions.allow.filter(isGitHubTool) },
      autoMode,
    },
    /** Once its GitHub tools are judged as any other. */
    judged: { permissions: { allow: [] }, autoMode: judged },
  };
}

/** The engine's tools that list and read an MCP server's resources. */
export const MCP_RESOURCE_TOOLS = [
  "ListMcpResourcesTool",
  "ReadMcpResourceTool",
] as const;

/**
 * The engine's tool that loads an MCP tool's definition by name. Left out of
 * a run's built-in tools, the engine sends every definition in each request.
 */
export const TOOL_SEARCH_TOOL = "ToolSearch";

/**
 * Allow rules for those tools on one server: the engine matches a rule's
 * `server:` content against the call's `server` input, so a call naming
 * another server, or none, is judged as before.
 */
export function resourceAllowRules(server: string): string[] {
  return MCP_RESOURCE_TOOLS.map((tool) => `${tool}(server:${server})`);
}

/**
 * The rules the engine gets for a permission mode, next to its attribution:
 * the shared workspace policy's rules for every mode but plan, with the
 * platform's own tools (`allowedTools`) as exact allow rules after them and
 * then the resource tools on `resourceServer`, what auto's classifier is told
 * (`platformAutoMode`) beside them in auto, and `settings/plan.json` (nothing)
 * for plan.
 *
 * In auto no shell program is allowed, so the classifier judges the policy's
 * judged lines and the routine commands of its programs alike; an `ask` rule
 * still goes to a person, never to the classifier, and what a `deny` rule names
 * is refused before either. The engine skips the classifier for a file tool's
 * call it would allow in acceptEdits (a file edit inside the workspace); a
 * shell line that edits or makes a file there (`sed -i`, `mkdir`) is judged
 * like any other.
 *
 * An allow rule loses to a deny or ask rule of the same name, as every allow
 * does: the engine judges deny, then ask, then allow.
 */
export function modeSettings(input: {
  cwd: string;
  permissionMode: string | undefined;
  trusted: boolean;
  allowedTools: Iterable<string>;
  resourceServer?: string;
}) {
  if (input.permissionMode === "plan") return plan;
  const workspace = workspaceRules(input.cwd, {
    auto: input.permissionMode === "auto",
  });
  const rules = {
    ...workspace,
    allow: [
      ...workspace.allow,
      ...engineAllowedTools(input.allowedTools),
      ...(input.resourceServer === undefined
        ? []
        : resourceAllowRules(input.resourceServer)),
    ],
  };
  return {
    permissions: rules,
    ...(input.permissionMode === "auto"
      ? { autoMode: platformAutoMode(input.trusted, rules.allow) }
      : {}),
  };
}
