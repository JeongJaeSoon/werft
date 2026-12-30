import { CLOSING_ADMISSION_STATES } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import { attempts } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import type { SessionAlias } from "./session-fragments.ts";

/** How long a silent worker may take to be seen gone before anyone is told. */
export const SILENT_WORKER_MS = 15 * 60_000;

/**
 * When the worker bound to the session lost its lease, once that is
 * `SILENT_WORKER_MS` ago and nobody has seen it gone, which takes the binding
 * off; null otherwise, and for a session a person ended.
 */
export const silentSince = (session: SessionAlias) =>
  sql<Date | null>`(
  SELECT max(silent.ended_at) FROM attempts silent
  WHERE silent.execution_id = ${session}.execution_id
    AND silent.session_id = ${session}.id
    AND ${session}.admission_state NOT IN (${sqlLiterals(CLOSING_ADMISSION_STATES)})
  HAVING bool_and(silent.state = 'lost')
    AND max(silent.ended_at) <= ${DB_NOW} - ${SILENT_WORKER_MS / 1000} * interval '1 second')`.mapWith(
    attempts.endedAt,
  );

/** Whether its people were told of that: an ending of cause `handed_unconfirmed`. */
export const toldSilent = (session: SessionAlias) => sql`EXISTS (
  SELECT 1 FROM session_endings se WHERE se.session_id = ${session}.id
    AND se.gone_at IS NULL AND se.saved_at IS NULL AND se.work IS NULL
    AND se.told_at IS NOT NULL)`;
