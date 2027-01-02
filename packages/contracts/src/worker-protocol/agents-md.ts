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
 * What next-input's `input` tells the engine beside the turn's own `message`,
 * which stays as it is.
 */
export const turnToldFields = {
  /**
   * The agent's instructions changed since the session's previous turn. The
   * new text, or null when there are none now. The worker puts it ahead of
   * `message` for the engine.
   */
  preface: z.object({ agents_md: agentsMdSchema.nullable() }).optional(),
  /**
   * The time as the turn is handed out, in the zone its days are counted in.
   * A worker older than the field drops it, and the engine's own date, off its
   * machine's clock, is all the model has.
   */
  clock_note: z.string().min(1).max(1_024).optional(),
  /**
   * The memory files an earlier turn wrote that were not saved, by name, and
   * why. A session's commands can have given the names, so they go as the
   * engine's context and never in `message`. A worker older than the field
   * drops it.
   */
  memory_unsaved: z.string().min(1).optional(),
};
