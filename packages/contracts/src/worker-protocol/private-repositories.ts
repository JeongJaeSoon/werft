import { z } from "zod";
import { workerScopeSchema } from "./worker-scope.ts";

// Asked as a turn starts and after each `attach_repository` call, for what
// auto mode judges by. The names end up in the judge's instructions, so they
// hold nothing but a name.
export const privateRepositoriesRequestSchema = workerScopeSchema.strict();
// The session's repositories GitHub just said are private. One left out is
// public, or could not be asked about.
export const privateRepositoriesResponseSchema = z
  .object({
    /** `<host>/<owner>/<name>` */
    repositories: z.array(
      z.string().regex(/^[a-z0-9.-]+(?::\d+)?\/[\w.-]+\/[\w.-]+$/),
    ),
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
