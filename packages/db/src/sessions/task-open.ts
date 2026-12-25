import {
  taskClosingSchema,
  taskInterpretationSchema,
  taskRequestSchema,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";

/** What a task session's row holds of its task; nothing for any other. */
export function taskRecord(
  task: { interpretation: unknown; closing: unknown } | undefined,
) {
  if (task === undefined) return {};
  return {
    taskInterpretation: taskInterpretationSchema.parse(task.interpretation),
    taskClosing: taskClosingSchema.parse(task.closing),
  };
}

/**
 * Writes a task session's request: the requester's text, attached by
 * the server, and the input turn 1 took its message as. In the acceptance's
 * transaction, after that input is taken.
 */
export async function writeTaskRequest(
  tx: Database,
  input: {
    sessionId: string;
    /** The input its surface took the first turn's message as. */
    inputId: string | undefined;
    text: string;
  },
): Promise<void> {
  if (input.inputId === undefined) {
    throw new Error("a task session's message was not taken as an input");
  }
  const request = taskRequestSchema.parse({
    inputId: input.inputId,
    text: input.text,
  });
  await tx.execute(sql`
    UPDATE sessions SET task_request = ${JSON.stringify(request)}::jsonb
    WHERE id = ${input.sessionId}::uuid AND task_request IS NULL`);
}
