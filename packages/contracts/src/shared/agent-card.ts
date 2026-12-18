import { z } from "zod";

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

/**
 * The agent's own instructions: who it is, its role and tone, the work it
 * takes on and what it must not do. Build, test and coding rules stay in the
 * repository's AGENTS.md. A save refuses one that holds a secret's shape.
 */
export const agentsMdSchema = z
  .string()
  .min(1)
  // jsonb cannot hold NUL.
  .refine((text) => !text.includes("\u0000"), "agents_md must not contain NUL");
