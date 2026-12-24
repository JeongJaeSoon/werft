import { z } from "zod";
import { agentIdSchema } from "../shared/index.ts";

/** An agent that uses a skill, an MCP server or a repository. */
export const usingAgentSchema = z
  .object({ id: agentIdSchema, name: z.string() })
  .strict();
export type UsingAgent = z.infer<typeof usingAgentSchema>;
