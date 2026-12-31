import { z } from "zod";
import { SESSION_STATE_VALUES } from "../domain/session-state.ts";
import {
  agentIdSchema,
  personSchema,
  sessionIdSchema,
  timestampSchema,
} from "../shared/index.ts";
import { sessionStatusSchema } from "./session.ts";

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

/** One agent's sessions in each live status now, whoever may read them. */
const agentSessionCountsSchema = z
  .object({
    running: z.number().int().nonnegative(),
    needs_input: z.number().int().nonnegative(),
    idle: z.number().int().nonnegative(),
  })
  .strict();

/**
 * One agent's sessions now, its sessions waiting in the scheduler's line, and
 * its model calls waiting in a provider's line; a line is null where none
 * waits. `agent` is null for what no agent runs.
 */
const executionQueueAgentSchema = z
  .object({
    agent: z
      .object({
        id: agentIdSchema,
        slug: z.string().min(1),
        name: z.string(),
      })
      .strict()
      .nullable(),
    /** Absent from an older server. */
    sessions: agentSessionCountsSchema.optional(),
    seat_line: agentLineWaitSchema.nullable(),
    model_line: agentLineWaitSchema.nullable(),
  })
  .strict();
export type ExecutionQueueAgent = z.infer<typeof executionQueueAgentSchema>;

/** A session that holds an execution slot now, one the caller may read. */
const seatSessionSchema = z
  .object({
    session_id: sessionIdSchema,
    /** Null for a session with no title, or whose title was withheld. */
    title: z.string().nullable(),
    agent: z
      .object({ id: agentIdSchema, name: z.string() })
      .strict()
      .nullable(),
    /** Null when no person started it, as a routine's run. */
    created_by: personSchema.nullable(),
    status: sessionStatusSchema,
    /** As a session's own `state`. Absent from an older server. */
    state: z.enum(SESSION_STATE_VALUES).optional(),
    /** When it took the slot it holds. */
    held_since: timestampSchema,
  })
  .strict();
export type SeatSession = z.infer<typeof seatSessionSchema>;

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
     * Every agent with a session running, waiting for an answer or idle, or
     * with something waiting in either line. The longest wait comes first,
     * then the most sessions running or waiting for an answer. Absent from an
     * older server; one from before `sessions` lists the waiting agents only.
     */
    agents: z.array(executionQueueAgentSchema).optional(),
    /**
     * The sessions holding a slot that the caller may read, the one that has
     * held its slot longest first. The others still count in `agents`. Absent
     * from an older server.
     */
    seat_sessions: z.array(seatSessionSchema).optional(),
  })
  .strict();
export type ExecutionQueueFlow = z.infer<typeof executionQueueFlowSchema>;
