import { z } from "zod";
import {
  MEMORY_HARVEST_REFUSAL_CAUSE_VALUES,
  MEMORY_HARVEST_REFUSAL_REASON_VALUES,
  MEMORY_HARVEST_TURN_REFUSAL_VALUES,
  MEMORY_HELD_CAUSE_VALUES,
  MEMORY_TITLE_MAX_LENGTH,
} from "../domain/memory.ts";
import { pageSchema, paginationQuerySchema } from "../shared/ids.ts";
import { photoUrlSchema, timestampSchema } from "../shared/index.ts";

/**
 * What a harvest left out of an agent's memory folder, as its managers read it:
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

/** Who erased a revision's text: a person, by id and display name. */
export const memoryRevisionEraserSchema = z
  .object({ id: z.uuid(), name: z.string(), photo_url: photoUrlSchema })
  .strict();

/**
 * A revision of an agent's memory file kept outside its folder, as its
 * managers read it: never taken in, and never let in from here.
 */
export const memoryHeldRevisionItemSchema = z
  .object({
    document_id: z.uuid(),
    path: z.string().min(1).max(MEMORY_TITLE_MAX_LENGTH),
    revision: z.number().int().min(1),
    cause: z.enum(MEMORY_HELD_CAUSE_VALUES),
    /**
     * The session and turn whose harvest wrote it; null when none is named or
     * the caller may not see the session.
     */
    session_id: z.uuid().nullable(),
    turn_id: z.number().int().min(0).nullable(),
    created_at: timestampSchema,
    /**
     * When its text was erased and by whom; null while it has its text. Only
     * the person is null for one erased again after a restore from an older
     * backup. An api from before erasing leaves both out.
     */
    erased_at: timestampSchema.nullable().optional(),
    erased_by: memoryRevisionEraserSchema.nullable().optional(),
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

/** One held revision with its body, to be read; one at a time. Empty once erased. */
export const memoryHeldRevisionResponseSchema = memoryHeldRevisionItemSchema
  .extend({ body: z.string() })
  .strict();

export const eraseMemoryRevisionParamsSchema = memoryHeldRevisionParamsSchema;

/**
 * `details.reason_code` of a 503 BACKEND_UNAVAILABLE for an erasure that did
 * not happen: the object store refused the record that keeps it from being
 * undone by a restore. The text is as it was.
 */
export const MEMORY_DELETION_RECORD_NOT_WRITTEN = "deletion_record_not_written";

/**
 * The same, when it is not known whether the record was stored. The text is
 * there now, and the API's next start erases it if the record was stored.
 */
export const MEMORY_DELETION_RECORD_UNCONFIRMED = "deletion_record_unconfirmed";

/**
 * The revision whose text is gone: the first erasure's time and person,
 * however often it is asked. No person when it was erased again after a
 * restore from an older backup.
 */
export const eraseMemoryRevisionResponseSchema = z
  .object({
    document_id: z.uuid(),
    revision: z.number().int().min(1),
    erased_at: timestampSchema,
    erased_by: memoryRevisionEraserSchema.nullable(),
  })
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
export type MemoryRevisionEraser = z.infer<typeof memoryRevisionEraserSchema>;
export type EraseMemoryRevisionResponse = z.infer<
  typeof eraseMemoryRevisionResponseSchema
>;

export type MemoryHarvestRefusalItem = z.infer<
  typeof memoryHarvestRefusalItemSchema
>;
export type ListMemoryHarvestRefusalsQuery = z.infer<
  typeof listMemoryHarvestRefusalsQuerySchema
>;
export type ListMemoryHarvestRefusalsResponse = z.infer<
  typeof listMemoryHarvestRefusalsResponseSchema
>;
