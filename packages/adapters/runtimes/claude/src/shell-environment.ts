import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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
 * Attached repositories share the workspace's one working tree, so the remote
 * its branch follows says whose values apply. History does not: repositories
 * may share it. A branch that follows no attached repository gets the start's
 * values, and so does a folder of another repository, a worktree or a
 * submodule.
 *
 * The shell reads the two files itself. This runs before every command,
 * unasked and in whatever folder the command runs in, so it starts no program.
 */
function valuesFile(
  workspace: string,
  start: string,
  attached: readonly { repositoryId: string; lines: string }[],
): string {
  if (attached.length === 0) return start;
  const own = attached.map(
    ({ repositoryId, lines }) => `(${quoted(repositoryId)})\n${lines};;\n`,
  );
  // Each pattern opens with a parenthesis: bash 3.2 ends `$(` at a bare one.
  return `case "$(
  exec 2>/dev/null
  at=$PWD
  until [ -z "$at" ] || [ -e "$at/.git" ]; do at=\${at%/*}; done
  [ "$at" -ef ${quoted(workspace)} ] || exit 0
  IFS= read -r head <${quoted(join(workspace, ".git/HEAD"))}
  section= remote=
  while IFS= read -r line; do
    case "$line" in
    ("["*) section=$line ;;
    ("\tremote = "*)
      [ "$section" = "[branch \\"\${head#ref: refs/heads/}\\"]" ] && remote=\${line#*= } ;;
    esac
  done <${quoted(join(workspace, ".git/config"))}
  printf %s "$remote"
)" in
${own.join("")}(*)
${start};;
esac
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
  config: Pick<
    ClaudeRuntimeConfig,
    "claudeConfigDir" | "commandsFile" | "cwd" | "shellEnvironment"
  >,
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
  const { commandsFile } = config;
  write(
    loader,
    [...(commandsFile === undefined ? [] : [commandsFile]), values]
      .map((file) => `if [ -r ${quoted(file)} ]; then . ${quoted(file)}; fi\n`)
      .join(""),
  );
  return {
    variables: { CLAUDE_ENV_FILE: loader },
    attach: (repositories) =>
      write(
        values,
        valuesFile(
          config.cwd,
          start,
          repositories.map(({ repositoryId, values }) => ({
            repositoryId,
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
) {
  return async () => {
    try {
      attach(await read());
      return {};
    } catch {
      return {
        hookSpecificOutput: {
          hookEventName: "PostToolUse" as const,
          additionalContext: VALUES_NOT_SET,
        },
      };
    }
  };
}
