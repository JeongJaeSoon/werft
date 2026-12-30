import { z } from "zod";
import { toldErrorSchema } from "../shared/told-error.ts";
import { workerScopeSchema } from "./worker-scope.ts";

/** As many as one report or one read carries. */
export const TOLD_ERRORS_MAX = 50;

/** What Werft stopped for the attempt while a command of its engine ran. */
export const toldErrorsRequestSchema = workerScopeSchema.extend({
  /** How long ago the command began; the server's clock counts back. */
  since_ms: z.number().int().min(0).max(86_400_000),
});
export type ToldErrorsRequest = z.infer<typeof toldErrorsRequestSchema>;
export const toldErrorsResponseSchema = z.object({
  errors: z.array(toldErrorSchema).max(TOLD_ERRORS_MAX),
});
export type ToldErrorsResponse = z.infer<typeof toldErrorsResponseSchema>;

export const toldErrorsRoute = {
  request: toldErrorsRequestSchema,
  response: toldErrorsResponseSchema,
} as const;
