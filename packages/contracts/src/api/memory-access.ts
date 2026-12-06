import { z } from "zod";
import { memoryAccessSchema } from "../domain/memory.ts";

/**
 * An agent's own memory setting beside its workspace's ceiling: a turn gets
 * no more than the lower of the two.
 */
export const agentMemoryAccessResponseSchema = z
  .object({
    memory_access: memoryAccessSchema,
    workspace_ceiling: memoryAccessSchema,
  })
  .strict();

export const putAgentMemoryAccessRequestSchema = z
  .object({ memory_access: memoryAccessSchema })
  .strict();

export const memoryCeilingSchema = z
  .object({ access_ceiling: memoryAccessSchema })
  .strict();

export type AgentMemoryAccessResponse = z.infer<
  typeof agentMemoryAccessResponseSchema
>;
export type PutAgentMemoryAccessRequest = z.infer<
  typeof putAgentMemoryAccessRequestSchema
>;
export type MemoryCeiling = z.infer<typeof memoryCeilingSchema>;
