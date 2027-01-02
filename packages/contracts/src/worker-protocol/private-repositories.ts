import { z } from "zod";
import { workerScopeSchema } from "./worker-scope.ts";

// Asked as a turn starts, after each `attach_repository` call and before each
// call that may write to a repository, for what auto mode judges by. The names
// end up in the judge's instructions, so they hold nothing but a name.
export const privateRepositoriesRequestSchema = workerScopeSchema
  .extend({
    /** Asks for `every`; an older worker does not, and its answer has none. */
    every: z.literal(true).optional(),
  })
  .strict();
// The session's repositories GitHub says are private. One left out is public,
// or could not be asked about.
export const privateRepositoriesResponseSchema = z
  .object({
    /** `<host>/<owner>/<name>` */
    repositories: z.array(
      z.string().regex(/^[a-z0-9.-]+(?::\d+)?\/[\w.-]+\/[\w.-]+$/),
    ),
    /**
     * Whether each one the session has or may still attach is private. Those
     * it may attach are in `repositories` too, in an answer that has this.
     */
    every: z.boolean().optional(),
  })
  .strict();
export const privateRepositoriesRoute = {
  request: privateRepositoriesRequestSchema,
  response: privateRepositoriesResponseSchema,
};

export type PrivateRepositoriesRequest = z.infer<
  typeof privateRepositoriesRequestSchema
>;
export type PrivateRepositoriesResponse = z.infer<
  typeof privateRepositoriesResponseSchema
>;
