import { readFileSync } from "node:fs";
import type { InstructionPart } from "@werft-ai/runtime-core";

import type { ClaudeRuntimeConfig } from "./config.ts";

/** How an instruction part reads in the appended prompt: as it is. */
export function instructionText(part: InstructionPart): string {
  return part.text;
}

/**
 * The engine's own Bash tool tells the model to use `gh` for GitHub, and an
 * empty workspace reads to it as a repository or branch that is not there.
 */
export const GITHUB_TOOLS_NOT_GH = [
  "The `gh` command writes nothing to GitHub here, so for GitHub use the `github` MCP server's tools: `get_pull_request`, for one, reads any pull request of this session's repositories by its number. To add commits to a branch the person named, run `git push` to that branch; `request_push` pushes to a new branch of its own, the one a pull request opens from.",
  "Werft checks every new commit for secrets before a push leaves for GitHub. When a push is refused because a commit holds one, being asked to push covers putting that right: take it out of the commits that are not on GitHub yet by the steps the refusal gives, have code read the value from its environment, push again, and then say what you changed. Ask only when you cannot take it out.",
  "A repository is in the workspace only once it is attached. An empty workspace, or a branch missing from it, says nothing about what is on GitHub: before you say that a repository, branch or file is not there, look with `list_repositories` and attach the repository with `attach_repository`. When the request names no repository and `list_repositories` shows one, that is the one: attach it and go on without asking.",
  "Work only in the repository and on the branch the person named. When one of them cannot be used, do not work in another with a similar name or make a branch of that name: say which one cannot be used and, if a similar one is there, ask whether they meant it.",
].join("\n\n");

/**
 * What the worker image carries for building and testing
 * (apps/worker/Dockerfile), and what stands between a session and more.
 */
export const SESSION_TOOLS = [
  "The commands installed here for building and testing are `git`, `curl`, `jq`, `make`, `gcc`, `g++`, Python 3 with `pip` and `venv`, Node.js with `npm` and `npx`, Bun, and Go. Run a repository's own tests with them before you say that they pass. There is no root and no `apt`: when the work needs a system package that is missing, say which one.",
  "`npm`, `pip` and `go` are already set to download from the public npm, PyPI and Go registries, so leave their registry settings as they are. A release only a few days old may be held back: pick an older one. When every download is refused, public package downloads are off for this agent, and an admin of the agent or of the workspace turns them on in the agent's settings.",
].join("\n\n");

/** Added where `/tmp` is mounted `noexec`: the Docker backend's workers. */
export const TMP_RUNS_NOTHING =
  "No program can be run from `/tmp` here, and no compiled module can be loaded from it. `pip` builds a package from source there, so a build that needs a compiled tool of its own (Cython, CMake, Ninja) fails with `Permission denied` or `failed to map segment`. That is the reason, not the package: use a release that ships a wheel, or run that one install with `TMPDIR=$HOME/.cache`.";

/** This process's mounts, which the engine it starts shares. */
export function mountsHere(): string {
  try {
    return readFileSync("/proc/self/mounts", "utf8");
  } catch {
    // Not Linux: no worker container.
    return "";
  }
}

/** Whether `/tmp` is a mount of its own that runs no program. */
function tmpRunsNothing(mounts: string): boolean {
  // The last mount on a path is the one seen there.
  const tmp = mounts
    .split("\n")
    .filter((line) => line.split(" ")[1] === "/tmp")
    .at(-1);
  return tmp?.split(" ")[3]?.split(",").includes("noexec") ?? false;
}

/**
 * The text appended to the engine's preset system prompt: the caller's own
 * addition first, then the words on the session's tools and on `gh`, then the
 * agent's instructions and the repository's, each under a heading that says
 * where it came from.
 */
export function systemPromptAppend(
  config: Pick<
    ClaudeRuntimeConfig,
    | "agentInstructions"
    | "appendSystemPrompt"
    | "mcpServers"
    | "repositoryClaudeMd"
  > &
    Partial<Pick<ClaudeRuntimeConfig, "tools">>,
  mounts = "",
): string | undefined {
  const instructions = config.repositoryClaudeMd?.contents ?? null;
  const shell = config.tools?.includes("Bash") === true;
  const parts = [
    config.appendSystemPrompt,
    // Not part of `appendSystemPrompt`: a checkpoint is bound to that text.
    shell ? SESSION_TOOLS : undefined,
    shell && tmpRunsNothing(mounts) ? TMP_RUNS_NOTHING : undefined,
    config.mcpServers !== undefined &&
    Object.hasOwn(config.mcpServers, "github")
      ? GITHUB_TOOLS_NOT_GH
      : undefined,
    config.agentInstructions === undefined
      ? undefined
      : `Your instructions as this agent (who you are, your role and tone, the work you take on and what you must not do):\n\n${config.agentInstructions}`,
    instructions === null || instructions.trim() === ""
      ? undefined
      : `Contents of the instruction file (AGENTS.md, else CLAUDE.md) at the root of the repository you are working in (project instructions checked into it):\n\n${instructions}`,
  ].filter((part): part is string => part !== undefined);
  return parts.length === 0 ? undefined : parts.join("\n\n");
}

/**
 * What a resume whose instruction file changed puts ahead of its first
 * input. The engine replays the system prompt it recorded, the old
 * instructions in it, so the new ones come with word that they win.
 */
export function instructionsChangedNotice(
  config: Pick<
    ClaudeRuntimeConfig,
    "instructionsChanged" | "mode" | "repositoryClaudeMd"
  >,
): string | undefined {
  if (
    config.mode !== "resume" ||
    config.instructionsChanged !== true ||
    config.repositoryClaudeMd === undefined
  ) {
    return undefined;
  }
  const instructions = config.repositoryClaudeMd.contents ?? "";
  const file =
    "The instruction file (AGENTS.md, else CLAUDE.md) of the repository you are working in";
  return instructions.trim() === ""
    ? `${file} was removed. Disregard the one you were given before.`
    : `${file} changed. This version replaces the one you were given before:\n\n${instructions}`;
}
