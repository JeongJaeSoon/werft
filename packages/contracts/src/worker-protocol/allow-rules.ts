import { z } from "zod";
import { workerScopeSchema } from "./worker-scope.ts";

// Asked as a turn starts. The server settles whose session it is, so the
// worker names neither its agent nor its workspace.
export const allowRulesRequestSchema = workerScopeSchema.strict();
// Auto mode's allow rules as the owners wrote them, the workspace's first. No
// limit here: the server keeps them to one, and the worker counts what it has
// room for.
export const allowRulesResponseSchema = z
  .object({ rules: z.array(z.string().min(1)) })
  .strict();
export const allowRulesRoute = {
  request: allowRulesRequestSchema,
  response: allowRulesResponseSchema,
};

export type AllowRulesRequest = z.infer<typeof allowRulesRequestSchema>;
export type AllowRulesResponse = z.infer<typeof allowRulesResponseSchema>;
