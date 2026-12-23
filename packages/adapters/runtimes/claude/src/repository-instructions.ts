import type { InstructionPart } from "@werft-ai/runtime-core";

import type { ClaudeRuntimeConfig } from "./config.ts";

/** How an instruction part reads in the appended prompt: as it is. */
export function instructionText(part: InstructionPart): string {
  return part.text;
}

/** The engine's own Bash tool tells the model to use `gh` for GitHub. */
export const GITHUB_TOOLS_NOT_GH =
  "The `gh` command has no GitHub login here, so for GitHub use the `github` MCP server's tools: `get_pull_request`, for one, reads any pull request of this session's repositories by its number.";

/** For an agent that follows the person: tool results are often in English. */
export const FOLLOW_USER_LANGUAGE =
  "Answer in the language the person writes in. Tool results, notices and repository files in another language do not change it.";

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
