import { z } from "zod";
import { INT4_MAX } from "../shared/index.ts";
import { workerScopeSchema } from "./worker-scope.ts";

/**
 * How a worker found its workspace: the workspace plan's actions that end
 * in a start (a refusal fails it instead).
 */
export const WORKER_START_KINDS = [
  "restore",
  "clone",
  "reuse",
  "recreate",
  "init",
  "keep",
] as const;
export const workerStartKindSchema = z.enum(WORKER_START_KINDS);
export type WorkerStartKind = z.infer<typeof workerStartKindSchema>;

const elapsedMsSchema = z.number().int().nonnegative().max(INT4_MAX);

// Sent once per attempt, after the engine first answered, for the startup
// metrics only: nothing waits on it, and a gateway older than the route
// (404) or one that refuses it changes nothing for the session.
// `workspace_ms`: from preparing the workspace to its restore and pinned
// repositories in place. `engine_ms`: from there to the engine's first
// answer. Both on the worker's monotonic clock.
export const startupReportRequestSchema = workerScopeSchema
  .extend({
    start_kind: workerStartKindSchema,
    workspace_ms: elapsedMsSchema,
    engine_ms: elapsedMsSchema,
  })
  .strict();
export type StartupReportRequest = z.infer<typeof startupReportRequestSchema>;

// `recorded` is false when the server keeps no startup totals.
export const startupReportResponseSchema = z
  .object({ recorded: z.boolean() })
  .strict();
export type StartupReportResponse = z.infer<typeof startupReportResponseSchema>;

export const startupReportRoute = {
  request: startupReportRequestSchema,
  response: startupReportResponseSchema,
} as const;

// A restore tells that it is taking long to fetch history from the session's
// repositories, and that it stopped. Neither says which repository. A server
// older than the route answers 404, and the worker goes on without it.
export const historyFetchRequestSchema = workerScopeSchema
  .extend({ fetching: z.boolean() })
  .strict();
export type HistoryFetchRequest = z.infer<typeof historyFetchRequestSchema>;

export const historyFetchResponseSchema = z.object({}).strict();
export type HistoryFetchResponse = z.infer<typeof historyFetchResponseSchema>;

export const historyFetchRoute = {
  request: historyFetchRequestSchema,
  response: historyFetchResponseSchema,
} as const;
