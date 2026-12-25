import {
  FINAL_ADMISSION_STATES,
  HALTED_ADMISSION_STATES,
} from "@werft-ai/contracts";
import { eq, isNotNull, or, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import type { SessionHoldParticipation } from "./input-participation.ts";

export const pushStopped = sql<boolean>`coalesce(${or(
  ...[...FINAL_ADMISSION_STATES, ...HALTED_ADMISSION_STATES].map((state) =>
    eq(sessions.admissionState, state),
  ),
  isNotNull(sessions.adminStop),
  isNotNull(sessions.executionRevokedAt),
  isNotNull(sessions.sourceDeletedAt),
)}, false)`;

export async function sessionPushStopped(
  db: Database,
  sessionId: string,
  stopped: boolean,
  sessionHeld?: SessionHoldParticipation["sessionHeld"],
): Promise<boolean> {
  return stopped || (await sessionHeld?.(db, sessionId)) === true;
}
