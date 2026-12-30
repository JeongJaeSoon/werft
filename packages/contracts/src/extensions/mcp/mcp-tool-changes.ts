import { z } from "zod";

/**
 * Why a tool is off until a person turns it on: `new`, the server listed it
 * after its tools were first read; `now_writes`, it only read before, on a
 * server that lets only reading tools through; `now_reads`, it was off as one
 * that writes and the server now marks it read-only.
 */
export const mcpToolOffReasonSchema = z.enum([
  "new",
  "now_writes",
  "now_reads",
]);
export type McpToolOffReason = z.infer<typeof mcpToolOffReasonSchema>;

/** What reading a server's tools again found changed, by tool name. */
export const mcpToolChangesSchema = z
  .object({
    added: z.array(z.string()),
    now_writes: z.array(z.string()),
    now_reads: z.array(z.string()),
    removed: z.array(z.string()),
    /** The list was not read to its end: the one before it stays. */
    unfinished: z.literal(true).optional(),
  })
  .strict();
export type McpToolChanges = z.infer<typeof mcpToolChangesSchema>;

const changedCount = z.number().int().nonnegative();
/**
 * How the list a session was last given by the server differs from the one
 * read here, by number.
 */
export const mcpToolsUnreadSchema = z
  .object({
    added: changedCount,
    now_writes: changedCount,
    now_reads: changedCount,
    removed: changedCount,
  })
  .strict();
export type McpToolsUnread = z.infer<typeof mcpToolsUnreadSchema>;
