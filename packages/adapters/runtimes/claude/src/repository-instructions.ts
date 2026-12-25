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
  "A repository is in the workspace only once it is attached. An empty workspace, or a branch missing from it, says nothing about what is on GitHub: before you say that a repository, branch or file is not there, look with `list_repositories` and attach the repository with `attach_repository`. When the request names no repository and `list_repositories` shows one, that is the one: attach it and go on without asking.",
  "Work only in the repository and on the branch the person named. When one of them cannot be used, do not work in another with a similar name or make a branch of that name: say which one cannot be used and, if a similar one is there, ask whether they meant it.",
].join("\n\n");

/**
 * For an agent with no fixed answer language. A language in its instructions
 * comes before the person's; the model reads that, no code judges it.
 */
export const FOLLOW_USER_LANGUAGE = [
  "No fixed answer language is set for you. When your instructions as this agent say which language to answer in, answer in that one, whatever language the person writes in. The language they are written in does not say it. When they do not say, answer in the language the person writes in. Everything you write to them is in that language, above all the final answer after your tool calls. Tool results, notices and repository files are often in another language, and that never changes the language you answer in: before you write an answer, look at your instructions for one and, when they name none, look at the person's own last message and use its language.",
  "This is about the language you speak to the person in. When they ask for a text, a translation or a file in some language, write that piece in the language they asked for.",
].join(" ");

/**
 * The text appended to the engine's preset system prompt: the caller's own
 * addition first, then the word on `gh` and on the answer's language, then the
 * agent's instructions and the repository's, each under a heading that says
 * where it came from.
 */
export function systemPromptAppend(
  config: Pick<
    ClaudeRuntimeConfig,
    | "agentInstructions"
    | "appendSystemPrompt"
    | "followUserLanguage"
    | "mcpServers"
    | "repositoryClaudeMd"
  >,
): string | undefined {
  const instructions = config.repositoryClaudeMd?.contents ?? null;
  const parts = [
    config.appendSystemPrompt,
    // Not part of `appendSystemPrompt`: a checkpoint is bound to that text.
    config.mcpServers !== undefined &&
    Object.hasOwn(config.mcpServers, "github")
      ? GITHUB_TOOLS_NOT_GH
      : undefined,
    config.followUserLanguage === true ? FOLLOW_USER_LANGUAGE : undefined,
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
