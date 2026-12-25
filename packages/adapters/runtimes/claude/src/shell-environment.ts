import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
import { GITHUB_MCP_SERVER } from "@werft-ai/contracts";
import type { RepositoryEnvironment } from "@werft-ai/runtime-core";
import type { ClaudeRuntimeConfig } from "./config.ts";

export const ATTACH_TOOL = `mcp__${GITHUB_MCP_SERVER}__attach_repository`;

const VALUES_NOT_SET =
  "Werft could not set the environment variables of the attached repository. Call attach_repository again before you run any of its commands.";

type Values = Readonly<Record<string, string>>;

const quoted = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/** The file the engine reads, and the one with the values that it loads. */
export function shellEnvironmentPaths(
  config: Pick<ClaudeRuntimeConfig, "claudeConfigDir">,
) {
  return {
    loader: join(config.claudeConfigDir, "shell-environment-loader.sh"),
    values: join(config.claudeConfigDir, "shell-environment.sh"),
  };
}

function exportsOf(
  values: Values,
  engine: Readonly<Record<string, string | undefined>>,
): string {
  return Object.entries(values)
    .filter(([name]) => engine[name] === undefined)
    .map(([name, value]) => `export ${name}=${quoted(value)}\n`)
    .join("");
}

/**
 * Attached repositories share one working tree, so the branch checked out says
 * whose values apply: the remote it follows, or, for a branch that follows
 * none, the attached commit it grew from. Anywhere else the start's apply.
 */
function valuesFile(
  start: string,
  attached: readonly { repositoryId: string; commit: string; lines: string }[],
): string {
  if (attached.length === 0) return start;
  const grownFrom = attached.map(
    ({ repositoryId, commit }) =>
      `  *${quoted(commit)}*) werft_repository=${quoted(repositoryId)} ;;\n`,
  );
  const own = attached.map(
    ({ repositoryId, lines }) => `${quoted(repositoryId)})\n${lines};;\n`,
  );
  return `werft_repository=$(git config --get "branch.$(git symbolic-ref --quiet --short HEAD 2>/dev/null).remote" 2>/dev/null)
case "$werft_repository" in ''|.)
  werft_repository=
  case "$(git rev-list --max-count=1000 HEAD 2>/dev/null)" in
${grownFrom.join("")}  esac
esac
case "$werft_repository" in
${own.join("")}*)
${start};;
esac
unset werft_repository
`;
}

/**
 * The variables of the agent's Bash commands alone. The engine reads the file
 * `CLAUDE_ENV_FILE` names once and puts its text before every command, so the
 * text only loads a second file, which can change while the engine runs. Both
 * are written anew on every start. The commands run after the engine's own
 * variables are set, so a name already among them is left out.
 */
export function startShellEnvironment(
  config: Pick<ClaudeRuntimeConfig, "claudeConfigDir" | "shellEnvironment">,
  engine: Readonly<Record<string, string | undefined>>,
): {
  variables: { CLAUDE_ENV_FILE: string };
  attach(repositories: readonly RepositoryEnvironment[]): void;
} {
  const { loader, values } = shellEnvironmentPaths(config);
  const start = exportsOf(config.shellEnvironment ?? {}, engine);
  // Renamed into place: a command never loads half a file, and a link left at
  // the path is not followed.
  const write = (path: string, text: string) => {
    const next = `${path}.next`;
    rmSync(next, { force: true });
    writeFileSync(next, text, { flag: "wx", mode: 0o600 });
    renameSync(next, path);
  };
  mkdirSync(dirname(values), { recursive: true, mode: 0o700 });
  write(values, start);
  write(loader, `if [ -r ${quoted(values)} ]; then . ${quoted(values)}; fi\n`);
  return {
    variables: { CLAUDE_ENV_FILE: loader },
    attach: (repositories) =>
      write(
        values,
        valuesFile(
          start,
          repositories.map(({ repositoryId, commit, values }) => ({
            repositoryId,
            commit,
            lines: exportsOf(values, engine),
          })),
        ),
      ),
  };
}

/**
 * Runs after an `attach_repository` call. The model reads the call's answer
 * only once this returns, so the values are in place before the commands the
 * answer asks for.
 */
export function attachedValuesHook(
  read: () => Promise<readonly RepositoryEnvironment[]>,
  attach: (repositories: readonly RepositoryEnvironment[]) => void,
): HookCallback {
  return async () => {
    try {
      attach(await read());
      return {};
    } catch {
      return {
        hookSpecificOutput: {
          hookEventName: "PostToolUse",
          additionalContext: VALUES_NOT_SET,
        },
      };
    }
  };
}
