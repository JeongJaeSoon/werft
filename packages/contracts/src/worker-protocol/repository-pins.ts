import { z } from "zod";
import { repositoryPinCommitSchema } from "../shared/index.ts";
import { workerScopeSchema } from "./worker-scope.ts";

// The commits a worker fetched the claim's unpinned additional repositories
// at, reported before its engine starts. The session keeps the first commit
// it ever records for a repository; the answer names the kept one for each
// reported repository, which the worker fetches instead when it differs.
// `restore_failed` names the pinned ones the worker could not fetch at
// their pin, for whatever reason: the session stops handing them out until
// the agent attaches them again. Called only by a worker that announced
// `repository_pins`.
export const REPOSITORY_PINS_MAX = 256;
const repositoryPinSchema = z
  .object({
    repository_id: z.string().min(1),
    commit: repositoryPinCommitSchema,
  })
  .strict();
export const repositoryPinsRequestSchema = workerScopeSchema
  .extend({
    pins: z.array(repositoryPinSchema).max(REPOSITORY_PINS_MAX),
    restore_failed: z
      .array(repositoryPinSchema)
      .max(REPOSITORY_PINS_MAX)
      .optional(),
  })
  .strict()
  .refine(
    (request) =>
      request.pins.length + (request.restore_failed?.length ?? 0) > 0,
    { message: "Report at least one pin or restore failure" },
  );
export const repositoryPinsResponseSchema = z
  .object({ pins: z.array(repositoryPinSchema).max(REPOSITORY_PINS_MAX) })
  .strict();
export type RepositoryPinsRequest = z.infer<typeof repositoryPinsRequestSchema>;
export type RepositoryPinsResponse = z.infer<
  typeof repositoryPinsResponseSchema
>;
