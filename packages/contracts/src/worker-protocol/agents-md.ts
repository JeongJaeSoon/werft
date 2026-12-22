import { z } from "zod";
import { agentsMdSchema } from "../shared/agent-card.ts";

/**
 * `runtime_config.agents_md`: the agent's instructions as its active release
 * holds them at the claim (a preview session's: its own release's), for the
 * system prompt. Only sent to a worker that announced `agents_md`, and not
 * part of any fingerprint: a change reaches a live attempt as a turn's
 * `preface`.
 */
export const claimAgentsMdSchema = agentsMdSchema.optional();

/**
 * `input.preface` of next-input: the agent's instructions changed since the
 * session's previous turn. The new text, or null when there are none now. The
 * worker puts it ahead of `message` for the engine; the turn's input stays as
 * it is.
 */
export const turnPrefaceSchema = z
  .object({ agents_md: agentsMdSchema.nullable() })
  .optional();
