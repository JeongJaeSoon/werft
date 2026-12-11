import { z } from "zod";

export const CARD_LEGACY_INSTRUCTIONS_MAX_LENGTH = 20_000;
export const AGENT_DESCRIPTION_MAX_LENGTH = 2_000;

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
