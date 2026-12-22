import { eq, isNotNull, or, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { emergencyStopHolds } from "../surface/emergency-stop-hold.ts";

export const pushStopped = sql<boolean>`coalesce(${or(
  eq(sessions.admissionState, "closed"),
  eq(sessions.admissionState, "stopping"),
  eq(sessions.admissionState, "stopped"),
  eq(sessions.admissionState, "paused"),
  eq(sessions.admissionState, "pausing"),
  isNotNull(sessions.adminStop),
  isNotNull(sessions.executionRevokedAt),
)}, false)`;

export async function sessionPushStopped(
  db: Database,
  sessionId: string,
  stopped: boolean,
): Promise<boolean> {
  return stopped || (await emergencyStopHolds(db, sessionId));
}
