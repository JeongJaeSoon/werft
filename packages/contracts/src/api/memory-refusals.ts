import { z } from "zod";
import {
  MEMORY_HARVEST_REFUSAL_CAUSE_VALUES,
  MEMORY_HARVEST_REFUSAL_REASON_VALUES,
  MEMORY_HARVEST_TURN_REFUSAL_VALUES,
  MEMORY_HELD_CAUSE_VALUES,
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
    /**
     * How a `size` refusal came; null for any other reason, and for a row
     * recorded before the cause was.
     */
    cause: z.enum(MEMORY_HARVEST_REFUSAL_CAUSE_VALUES).nullable(),
    first_at: timestampSchema,
    last_at: timestampSchema,
  })
  .strict();

export const listMemoryHarvestRefusalsQuerySchema = paginationQuerySchema;

export const listMemoryHarvestRefusalsResponseSchema = pageSchema(
  memoryHarvestRefusalItemSchema,
).strict();

/**
 * A revision of an agent's memory file kept outside its folder, as its
 * admins read it: never taken in, and never let in from here.
 */
export const memoryHeldRevisionItemSchema = z
  .object({
    document_id: z.uuid(),
    path: z.string().min(1).max(MEMORY_TITLE_MAX_LENGTH),
    revision: z.number().int().min(1),
    cause: z.enum(MEMORY_HELD_CAUSE_VALUES),
    /** The session and turn whose harvest wrote it; null when none is named. */
    session_id: z.uuid().nullable(),
    turn_id: z.number().int().min(0).nullable(),
    created_at: timestampSchema,
  })
  .strict();

export const listMemoryHeldRevisionsQuerySchema = paginationQuerySchema;

export const listMemoryHeldRevisionsResponseSchema = pageSchema(
  memoryHeldRevisionItemSchema,
).strict();

export const memoryHeldRevisionParamsSchema = z
  .object({
    id: z.uuid(),
    document_id: z.uuid(),
    revision: z.coerce.number().int().min(1).max(2_147_483_647),
  })
  .strict();

/** One held revision with its body, to be read; one at a time. */
export const memoryHeldRevisionResponseSchema = memoryHeldRevisionItemSchema
  .extend({ body: z.string() })
  .strict();

/**
 * How long the agent's index file is against what the engine loads of it;
 * null when the folder has none. Never its body.
 */
export const memoryIndexResponseSchema = z
  .object({
    index: z
      .object({
        bytes: z.number().int().min(0),
        /** Of the file with its ends trimmed, in UTF-16 code units. */
        length: z.number().int().min(0),
        lines: z.number().int().min(0),
        /** Past 200 lines or 24,000 of `length`: only its beginning is loaded. */
        over: z.boolean(),
      })
      .strict()
      .nullable(),
  })
  .strict();

export type MemoryHeldRevisionItem = z.infer<
  typeof memoryHeldRevisionItemSchema
>;
export type ListMemoryHeldRevisionsQuery = z.infer<
  typeof listMemoryHeldRevisionsQuerySchema
>;
export type ListMemoryHeldRevisionsResponse = z.infer<
  typeof listMemoryHeldRevisionsResponseSchema
>;
export type MemoryHeldRevisionResponse = z.infer<
  typeof memoryHeldRevisionResponseSchema
>;
export type MemoryIndexResponse = z.infer<typeof memoryIndexResponseSchema>;

export type MemoryHarvestRefusalItem = z.infer<
  typeof memoryHarvestRefusalItemSchema
>;
export type ListMemoryHarvestRefusalsQuery = z.infer<
  typeof listMemoryHarvestRefusalsQuerySchema
>;
export type ListMemoryHarvestRefusalsResponse = z.infer<
  typeof listMemoryHarvestRefusalsResponseSchema
>;
