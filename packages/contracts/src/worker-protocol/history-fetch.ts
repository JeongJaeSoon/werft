import { z } from "zod";
import { workerScopeSchema } from "./worker-scope.ts";

// A restore tells that it is taking long to fetch history from the session's
// repositories, and that it stopped. Neither says which repository. A server
// older than the route answers 404, and the worker goes on without it.
export const historyFetchRequestSchema = workerScopeSchema
  .extend({ fetching: z.boolean() })
  .strict();
export const historyFetchResponseSchema = z.object({}).strict();
export const historyFetchRoute = {
  request: historyFetchRequestSchema,
  response: historyFetchResponseSchema,
};

export type HistoryFetchRequest = z.infer<typeof historyFetchRequestSchema>;
export type HistoryFetchResponse = z.infer<typeof historyFetchResponseSchema>;
