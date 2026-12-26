import type { HideAsk } from "@werft-ai/contracts";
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

// What Slack reads as the ask (HIDE_WORDS), and the console's button.
const ASK_TO_HIDE = {
  ko: { words: "이 대화 숨겨 줘", button: "숨기기 부탁" },
  ja: { words: "この会話を非表示にして", button: "非表示を依頼" },
  en: { words: "hide this conversation", button: "Ask to hide" },
} as const satisfies Record<HideAsk["locale"], object>;

/**
 * No tool hides or deletes a conversation, and the engine alone names ways of
 * its own command line for it. One language's words are given: with several, a
 * small model quoted another's.
 */
export function hidingIsAskedFor(
  { locale, page }: HideAsk = { locale: "en", page: true },
): string {
  const { words, button } = ASK_TO_HIDE[locale];
  const onPage = page
    ? `, or presses ${button} on its page in the Werft console`
    : "";
  return `You cannot hide or delete a conversation, nor pass on a request to, and Werft gives you no tool that deletes a message: only a tool of another MCP server can. Never say that you hid or deleted something, or will, unless such a tool did it. Asked to without one, say so, and tell in the person's language how to ask for it: whoever started the conversation sends you \`${words}\` alone in its Slack thread${onPage}. An admin then hides it in Werft. What was posted in Slack stays there until it is deleted in Slack.`;
}

/**
 * The text appended to the engine's preset system prompt: the caller's own
 * addition first, then the words on hiding and on `gh`, then the agent's
 * instructions and the repository's, each under a heading that says where it
 * came from.
 */
export function systemPromptAppend(
  config: Pick<
    ClaudeRuntimeConfig,
    | "agentInstructions"
    | "appendSystemPrompt"
    | "hideAsk"
    | "mcpServers"
    | "repositoryClaudeMd"
  >,
): string {
  const instructions = config.repositoryClaudeMd?.contents ?? null;
  return [
    config.appendSystemPrompt,
    // Not part of `appendSystemPrompt`: a checkpoint is bound to that text.
    hidingIsAskedFor(config.hideAsk),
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
  ]
    .filter((part) => part !== undefined)
    .join("\n\n");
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
