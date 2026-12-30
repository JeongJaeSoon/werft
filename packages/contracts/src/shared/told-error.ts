import { z } from "zod";
import { type AgentError, readAgentError } from "./agent-error.ts";

const agentErrorSchema = z.unknown().transform((value, context): AgentError => {
  const error = readAgentError(value);
  if (error !== null) return error;
  context.addIssue({ code: "custom", message: "not an agent's error" });
  return z.NEVER;
});

/** An error a session's agent was told of outside a tool's own answer. */
export const toldErrorSchema = z.object({
  error: agentErrorSchema,
  /**
   * What a command or its output calls what was stopped: a host, a package
   * and its version, a repository's route. It is about it when all are there.
   */
  names: z.array(z.string().min(1).max(512)).max(4),
});
export type ToldError = { error: AgentError; names: string[] };
