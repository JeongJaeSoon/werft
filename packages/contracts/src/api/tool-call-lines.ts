import { z } from "zod";

import {
  sessionIdSchema,
  timestampSchema,
  turnIdSchema,
} from "../shared/index.ts";

/**
 * What a tool call did, told apart without reading the engine's own input:
 * the session's runtime codec decides it from the tool's name and input.
 */
export const TOOL_CALL_KIND_VALUES = [
  "read",
  "edit",
  "run",
  "search",
  "web",
  "other",
] as const;
export const toolCallKindSchema = z.enum(TOOL_CALL_KIND_VALUES);
export type ToolCallKind = z.infer<typeof toolCallKindSchema>;

export const TOOL_CALL_TARGET_MAX = 200;

export const toolCallLineSchema = z.object({
  kind: toolCallKindSchema,
  name: z.string(),
  target: z.string().min(1).max(TOOL_CALL_TARGET_MAX).nullable(),
  is_error: z.boolean().nullable(),
  started_at: timestampSchema,
  duration_ms: z.number().int().nonnegative().nullable(),
});
export type ToolCallLine = z.infer<typeof toolCallLineSchema>;

export const listTurnToolCallsResponseSchema = z.object({
  session_id: sessionIdSchema,
  turn_id: turnIdSchema,
  items: z.array(toolCallLineSchema),
});
export type ListTurnToolCallsResponse = z.infer<
  typeof listTurnToolCallsResponseSchema
>;
