import {
  type TaskClosedReason,
  type TaskClosing,
  type TaskInterpretation,
  type TaskRequest,
  taskClosedReasonSchema,
  taskClosingSchema,
  taskInterpretationSchema,
  taskRequestSchema,
} from "@werft-ai/contracts";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { CLOSING_ADMISSION_STATES } from "./status-sets.ts";

/** A session's task fields; each null on a session that is not a task. */
export type TaskFields = {
  request: TaskRequest | null;
  interpretation: TaskInterpretation | null;
  closing: TaskClosing | null;
  closedReason: TaskClosedReason | null;
};

/**
 * Records why the task closed, on a session already closing or closed. The
 * first reason stays, and the time it was recorded with it; returns false
 * when the session is missing, not closing, or has one.
 */
export async function recordTaskClosedReason(
  db: Database,
  sessionId: string,
  reason: TaskClosedReason,
): Promise<boolean> {
  const parsed = taskClosedReasonSchema.parse(reason);
  const written = await db
    .update(sessions)
    .set({ taskClosedReason: parsed, taskClosedAt: sql`now()` })
    .where(
      and(
        eq(sessions.id, sessionId),
        isNull(sessions.taskClosedReason),
        inArray(sessions.admissionState, CLOSING_ADMISSION_STATES),
      ),
    )
    .returning({ id: sessions.id });
  return written.length > 0;
}

/** The session's task fields, or null when there is no such session. */
export async function readTaskFields(
  db: Database,
  sessionId: string,
): Promise<TaskFields | null> {
  const [row] = await db
    .select({
      request: sessions.taskRequest,
      interpretation: sessions.taskInterpretation,
      closing: sessions.taskClosing,
      closedReason: sessions.taskClosedReason,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (!row) return null;
  return {
    request: taskRequestSchema.nullable().parse(row.request),
    interpretation: taskInterpretationSchema
      .nullable()
      .parse(row.interpretation),
    closing: taskClosingSchema.nullable().parse(row.closing),
    closedReason: taskClosedReasonSchema.nullable().parse(row.closedReason),
  };
}
