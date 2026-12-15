import { z } from "zod";

import { timestampSchema } from "../shared/index.ts";

/** How far back GET /v1/execution-queue looks, in seconds. */
export const EXECUTION_QUEUE_WINDOW_SEC = 3600;

/** The step of `history`: one entry a minute. */
export const EXECUTION_QUEUE_HISTORY_MINUTE_SEC = 60;

const sampleSeriesSchema = z.array(z.number().int().nonnegative().nullable());

/**
 * The scheduler's samples, one entry a minute: entry i is the minute that
 * starts `i * minute_sec` after `from`, the last the current minute. null
 * is a minute no scheduling pass finished, never filled in. Absent from an
 * older server.
 */
const executionQueueHistorySchema = z
  .object({
    from: timestampSchema,
    minute_sec: z.literal(EXECUTION_QUEUE_HISTORY_MINUTE_SEC),
    /** Sessions waiting in the scheduler's line, as `GET /v1/limits` counts them. */
    sessions_in_line: sampleSeriesSchema,
    execution_slots_used: sampleSeriesSchema,
    execution_slot_limit: sampleSeriesSchema,
  })
  .strict();

/** How many of one agent's wait in a line, and since when the first. */
const agentLineWaitSchema = z
  .object({
    waiting: z.number().int().positive(),
    oldest_wait_sec: z.number().int().nonnegative(),
  })
  .strict();

/**
 * One agent's sessions waiting in the scheduler's line now, and its model
 * calls waiting in a provider's line; null where none waits. `agent` is null
 * for what no agent runs.
 */
const executionQueueAgentSchema = z
  .object({
    agent: z
      .object({
        id: z.uuid(),
        slug: z.string().min(1),
        name: z.string(),
      })
      .strict()
      .nullable(),
    seat_line: agentLineWaitSchema.nullable(),
    model_line: agentLineWaitSchema.nullable(),
  })
  .strict();
export type ExecutionQueueAgent = z.infer<typeof executionQueueAgentSchema>;

/**
 * GET /v1/execution-queue: how the execution queue moved over the last
 * `window_sec`. A figure with no turn behind it is null, never 0.
 */
export const executionQueueFlowSchema = z
  .object({
    window_sec: z.number().int().positive(),
    refreshed_at: timestampSchema,
    /** Turns a worker ran that ended in the window. */
    ended_turns: z.number().int().positive().nullable(),
    /**
     * The 95th percentile of how long the turns a worker took in the window
     * waited in line first, in milliseconds.
     */
    claim_wait_p95_ms: z.number().int().nonnegative().nullable(),
    history: executionQueueHistorySchema.optional(),
    /**
     * Only agents with something waiting in either line, the longest wait
     * first. Absent from an older server.
     */
    agents: z.array(executionQueueAgentSchema).optional(),
  })
  .strict();
export type ExecutionQueueFlow = z.infer<typeof executionQueueFlowSchema>;
