import { z } from "zod";
import {
  conversationFreshTextExcess,
  conversationInstructions,
  conversationInstructionsRoom,
} from "./conversation-bounds.ts";

export const CARD_LEGACY_INSTRUCTIONS_MAX_LENGTH = 20_000;
export const AGENT_DESCRIPTION_MAX_LENGTH = 2_000;
/**
 * A repository instruction file past this many UTF-8 bytes is refused: the
 * run does not start rather than get part of it. A floor that keeps a stray
 * file out of every prompt, not a size anyone should write to.
 */
export const REPOSITORY_INSTRUCTIONS_MAX_BYTES = 256 * 1024;
/**
 * Past this many UTF-16 code units (JS string length, as Claude Code counts a
 * CLAUDE.md) the release screen says the file costs every run more. Nothing
 * is refused.
 */
export const REPOSITORY_INSTRUCTIONS_WARN_LENGTH = 40_000;

const utf8 = new TextEncoder();

/**
 * The agent's own instructions: who it is, its role and tone, the work it
 * takes on and what it must not do. Build, test and coding rules stay in the
 * repository's AGENTS.md. Sized like that file: refused past
 * REPOSITORY_INSTRUCTIONS_MAX_BYTES, warned past
 * REPOSITORY_INSTRUCTIONS_WARN_LENGTH.
 */
export const agentsMdSchema = z
  .string()
  .min(1)
  // jsonb cannot hold NUL.
  .refine((text) => !text.includes("\u0000"), "agents_md must not contain NUL")
  .refine(
    (text) => utf8.encode(text).length <= REPOSITORY_INSTRUCTIONS_MAX_BYTES,
    `agents_md exceeds ${REPOSITORY_INSTRUCTIONS_MAX_BYTES} UTF-8 bytes`,
  );

export const AGENT_SAVE_WARNING_VALUES = [
  "agents_md_long",
  "agents_md_past_conversation_turn",
  "agents_md_secret_lines",
] as const;
export type AgentSaveWarning = (typeof AGENT_SAVE_WARNING_VALUES)[number];

/** What a save of these instructions warns about; nothing is refused. */
export function agentsMdWarnings(agentsMd = ""): AgentSaveWarning[] {
  const warnings: AgentSaveWarning[] = [];
  if (agentsMd.length > REPOSITORY_INSTRUCTIONS_WARN_LENGTH) {
    warnings.push("agents_md_long");
  }
  if (
    conversationFreshTextExcess(
      conversationInstructions(agentsMd),
      conversationInstructionsRoom(agentsMd),
    ) > 0
  ) {
    warnings.push("agents_md_past_conversation_turn");
  }
  return warnings;
}
