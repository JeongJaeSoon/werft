import { z } from "zod";
import { toldErrorSchema } from "../shared/told-error.ts";
import { workerScopeSchema } from "./worker-scope.ts";

/** As many as one report carries, or one read that does not say how many. */
export const TOLD_ERRORS_MAX = 50;
/**
 * The most a read asks for: an install is told of each version left out of
 * each package it looks at, and the one it failed for may be told of early.
 */
export const TOLD_ERRORS_READ_MAX = 1_000;

/** What Werft stopped for the attempt while a command of its engine ran. */
export const toldErrorsRequestSchema = workerScopeSchema.extend({
  /** How long ago the command began; the server's clock counts back. */
  since_ms: z.number().int().min(0).max(86_400_000),
  /** An earlier worker does not say, and takes no more than one report's. */
  max: z.number().int().min(1).max(TOLD_ERRORS_READ_MAX).optional(),
});
export type ToldErrorsRequest = z.infer<typeof toldErrorsRequestSchema>;
export const toldErrorsResponseSchema = z.object({
  errors: z.array(toldErrorSchema).max(TOLD_ERRORS_READ_MAX),
});
export type ToldErrorsResponse = z.infer<typeof toldErrorsResponseSchema>;

export const toldErrorsRoute = {
  request: toldErrorsRequestSchema,
  response: toldErrorsResponseSchema,
} as const;
