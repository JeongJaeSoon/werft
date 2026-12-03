import { z } from "zod";
import {
  MEMORY_HARVEST_REFUSAL_REASON_VALUES,
  MEMORY_HARVEST_TURN_REFUSAL_VALUES,
  MEMORY_TITLE_MAX_LENGTH,
} from "../domain/memory.ts";
import { pageSchema, paginationQuerySchema } from "../shared/ids.ts";
import { timestampSchema } from "../shared/index.ts";

/**
 * What a harvest left out of an agent's memory folder, as its admins read it:
 * the path as the refusal recorded it, never the body or its hash.
 */
export const memoryHarvestRefusalItemSchema = z
  .object({
    /** `(turn)` for a turn refused whole. */
    path: z.string().min(1).max(MEMORY_TITLE_MAX_LENGTH),
    reason: z.enum([
      ...MEMORY_HARVEST_REFUSAL_REASON_VALUES,
      ...MEMORY_HARVEST_TURN_REFUSAL_VALUES,
    ]),
    first_at: timestampSchema,
    last_at: timestampSchema,
  })
  .strict();

export const listMemoryHarvestRefusalsQuerySchema = paginationQuerySchema;

export const listMemoryHarvestRefusalsResponseSchema = pageSchema(
  memoryHarvestRefusalItemSchema,
).strict();

export type MemoryHarvestRefusalItem = z.infer<
  typeof memoryHarvestRefusalItemSchema
>;
export type ListMemoryHarvestRefusalsQuery = z.infer<
  typeof listMemoryHarvestRefusalsQuerySchema
>;
export type ListMemoryHarvestRefusalsResponse = z.infer<
  typeof listMemoryHarvestRefusalsResponseSchema
>;
