import { type SQL, sql } from "drizzle-orm";
import { sessionPackageNotices } from "./schema.ts";

/**
 * Takes what a session's agent is to be told, for the beats in `beats` (rows
 * of session_id and attempt_id): each once, and again for a minute to the
 * attempt that was told, as an answer may be lost on its way.
 */
export const takePackageNotices = (beats: SQL): SQL => sql`
  UPDATE ${sessionPackageNotices} AS n SET
    told_attempt_id = b.attempt_id,
    told_at = COALESCE(n.told_at, clock_timestamp())
  FROM (${beats}) AS b
  WHERE n.session_id = b.session_id
    AND (n.told_at IS NULL OR (n.told_attempt_id = b.attempt_id
      AND n.told_at > clock_timestamp() - interval '1 minute'))
  RETURNING n.*`;

/** The rows `takePackageNotices` gave as `told`, for one session. */
export const packageNoticesOf = (sessionId: SQL): SQL => sql`
  SELECT jsonb_agg(jsonb_build_object('name', told.name,
      'version', told.version, 'severity', told.severity,
      'advisoryId', told.advisory_id, 'fixed', told.fixed)
    ORDER BY told.registry, told.name)
  FROM told WHERE told.session_id = ${sessionId}`;
