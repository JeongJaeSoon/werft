import { z } from "zod";

/** Who sees a session as it opens: its creator alone, or the workspace. */
export const NEW_SESSION_SHARE_SCOPE_VALUES = ["private", "workspace"] as const;
export const newSessionShareScopeSchema = z.enum(
  NEW_SESSION_SHARE_SCOPE_VALUES,
);
export type NewSessionShareScope = z.infer<typeof newSessionShareScopeSchema>;
