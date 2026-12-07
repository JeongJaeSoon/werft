import { z } from "zod";

import { timestampSchema } from "../shared/index.ts";

/** How far back GET /v1/execution-queue looks, in seconds. */
export const EXECUTION_QUEUE_WINDOW_SEC = 3600;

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
  })
  .strict();
export type ExecutionQueueFlow = z.infer<typeof executionQueueFlowSchema>;
