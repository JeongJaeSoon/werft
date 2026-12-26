import type { LookAroundSource, LookAroundUnread } from "@werft-ai/contracts";
import type {
  LookAroundPlaceRead,
  LookAroundReadEvidence,
  LookAroundReadStore,
  RoutineDraftSource,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/** How long after a run its last requests and tool calls may still come in. */
const RECORDS_SETTLE_SEC = 30;
/**
 * How long a run waits for its tool calls to be counted. A run's proposals
 * wait for it no longer than `JUDGED_WITHIN_SEC` of look-around-posts.ts.
 */
const TOOL_RECORDS_WAIT_SEC = 100;
/** Past this, what a run could not read is no news any more. */
const JUDGED_WITHIN = "1 hour";

/**
 * The runs of the routine `r` that may still be judged or told of: those of
 * the last day, however many were started by hand, and its latest three
 * though they began before it.
 */
export const latestRuns = sql`(
  SELECT * FROM routine_runs latest WHERE latest.routine_id = r.id
    AND latest.scheduled_at >= least(now() - interval '1 day', coalesce((
      SELECT third.scheduled_at FROM routine_runs third
      WHERE third.routine_id = r.id
      ORDER BY third.scheduled_at DESC OFFSET 2 LIMIT 1), '-infinity')))`;

/**
 * Whether the next run may take a place that did not change since the ended
 * run `u` as looked at: `u` read every place, but for those it asked nothing
 * of and the channel was told so. One refused, failed or not known to be read
 * is looked at again until it is read. Not while `u` is still to be judged,
 * nor when it never was; one that ended before the routine's runs were judged
 * at all counts as it did then.
 */
export const leftNoPlaceToLookAt = sql`(CASE
  WHEN u.place_reads IS NOT NULL THEN NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(u.place_reads) AS place(kept)
    WHERE place.kept -> 'unread' IS DISTINCT FROM 'null'::jsonb
      AND (place.kept ->> 'unread', place.kept ->> 'told')
        IS DISTINCT FROM ('not_read', 'not_read'))
  ELSE u.ended_at <= now() - ${JUDGED_WITHIN}::interval AND NOT EXISTS (
    SELECT 1 FROM routine_runs judged
    WHERE judged.routine_id = u.routine_id AND judged.place_reads IS NOT NULL
      AND judged.scheduled_at < u.scheduled_at) END)`;

export function createPostgresLookAroundReads(
  db: Database,
): LookAroundReadStore {
  return {
    async unjudged(limit) {
      return rowsOf<{
        run_id: string;
        skipped: boolean;
        id: string;
        workspace_id: string;
        agent_id: string;
        sources: LookAroundSource[];
      }>(
        await db.execute(sql`
          SELECT rr.id AS run_id, rr.state = 'skipped' AS skipped, r.id,
            r.workspace_id, r.agent_id, r.sources
          FROM routines r JOIN LATERAL ${latestRuns} rr ON true
          WHERE r.kind = 'look_around' AND r.state <> 'deleted'
            AND rr.place_reads IS NULL
            AND (rr.state = 'ended' OR rr.reason = 'source_unreadable')
            AND rr.ended_at <= now() - ${RECORDS_SETTLE_SEC} * interval '1 second'
            AND rr.ended_at > now() - ${JUDGED_WITHIN}::interval
          ORDER BY rr.ended_at, rr.id LIMIT ${limit}`),
      ).map((row) => ({
        runId: row.run_id,
        skipped: row.skipped,
        routine: {
          id: row.id,
          workspaceId: row.workspace_id,
          agentId: row.agent_id,
          sources: row.sources,
        },
      }));
    },

    async evidence(runId) {
      const requests = rowsOf<{
        path: string;
        status: number | null;
        end_reason: string | null;
      }>(
        await db.execute(sql`
          SELECT DISTINCT e.path, e.status, e.end_reason
          FROM routine_runs rr
          JOIN egress_requests e ON e.session_id = rr.session_id
            AND e.allowed_at <= rr.ended_at
          WHERE rr.id = ${runId}::uuid AND e.method = 'GET'
            AND (e.host = 'api.github.com' OR e.identity = 'github_app')`),
      );
      const denied = rowsOf(
        await db.execute(sql`
          SELECT 1 FROM routine_runs rr
          JOIN egress_denials d ON d.session_id = rr.session_id
            AND d.created_at <= rr.ended_at
          WHERE rr.id = ${runId}::uuid AND d.method = 'GET'
            AND (d.host = 'api.github.com'
              OR d.connection_reason = 'github_unavailable')
          LIMIT 1`),
      );
      // `projectToolCalls` fills tool_calls later, and has read every event up
      // to `applied_through`. Read before the calls: those filled in between
      // are then read, not missed.
      const [records] = rowsOf<{
        state: LookAroundReadEvidence["toolRecords"];
      }>(
        await db.execute(sql`
          SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM events e
              WHERE e.session_id = rr.session_id
                AND e.type IN ('tool_use', 'tool_result')
                AND e.created_at <= rr.ended_at
                AND e.id > coalesce((SELECT applied_through
                  FROM tool_call_progress WHERE id = 1), 0)) THEN 'in'
            WHEN rr.ended_at > now()
              - ${TOOL_RECORDS_WAIT_SEC} * interval '1 second' THEN 'coming'
            ELSE 'late' END AS state
          FROM routine_runs rr WHERE rr.id = ${runId}::uuid`),
      );
      const tools = rowsOf<{ name: string; outcome: string }>(
        await db.execute(sql`
          SELECT DISTINCT c.name, c.outcome
          FROM routine_runs rr
          JOIN tool_calls c ON c.session_id = rr.session_id
            AND c.created_at <= rr.ended_at
          WHERE rr.id = ${runId}::uuid AND starts_with(c.name, 'mcp__')`),
      );
      const repositories = rowsOf<{ id: string }>(
        await db.execute(sql`
          SELECT s.repository_id AS id
          FROM routine_runs rr JOIN sessions s ON s.id = rr.session_id
          WHERE rr.id = ${runId}::uuid AND s.repository_id IS NOT NULL
          UNION
          SELECT a.repository_id FROM routine_runs rr
          JOIN session_repository_attachments a
            ON a.session_id = rr.session_id AND a.status = 'attached'
          WHERE rr.id = ${runId}::uuid`),
      );
      const channels = rowsOf<{
        source_id: string;
        channel_name: string | null;
        state: string;
        reason: LookAroundUnread | null;
      }>(
        await db.execute(sql`
          SELECT lc.source_id, lc.state, lc.reason,
            coalesce(lc.channel_name, (
              SELECT read.channel_name FROM routine_runs earlier
              JOIN look_around_channels read ON read.run_id = earlier.id
                AND read.channel_id = lc.channel_id
              WHERE earlier.routine_id = rr.routine_id
                AND read.channel_name IS NOT NULL
              ORDER BY earlier.scheduled_at DESC LIMIT 1)) AS channel_name
          FROM look_around_channels lc JOIN routine_runs rr ON rr.id = lc.run_id
          WHERE lc.run_id = ${runId}::uuid`),
      );
      return {
        repositories: repositories.map(({ id }) => id),
        readRefusedHere: denied.length > 0,
        requests: requests.map(({ path, status, end_reason }) => ({
          path,
          status,
          endReason: end_reason,
        })),
        tools,
        toolRecords: records?.state ?? "late",
        channels: channels.map((channel) => ({
          sourceId: channel.source_id,
          name: channel.channel_name,
          ...(channel.state === "read"
            ? { unread: null }
            : channel.state === "skipped"
              ? { unread: channel.reason ?? "unavailable" }
              : {}),
        })),
      } satisfies LookAroundReadEvidence;
    },

    async before(runId) {
      const [row] = rowsOf<{ place_reads: LookAroundPlaceRead[] }>(
        await db.execute(sql`
          SELECT earlier.place_reads FROM routine_runs rr
          JOIN routine_runs earlier ON earlier.routine_id = rr.routine_id
            AND earlier.scheduled_at < rr.scheduled_at
            AND earlier.place_reads IS NOT NULL
          WHERE rr.id = ${runId}::uuid
          ORDER BY earlier.scheduled_at DESC LIMIT 1`),
      );
      return row?.place_reads ?? null;
    },

    async toldOnCard(routine) {
      const [row] = rowsOf<{ sources: RoutineDraftSource[] | null }>(
        await db.execute(sql`
          SELECT draft -> 'sources' AS sources FROM routine_proposals
          WHERE routine_id = ${routine.id}::uuid LIMIT 1`),
      );
      return new Map(
        (row?.sources ?? []).flatMap((said) => {
          if (!("unread" in said) || said.unread === undefined) return [];
          const place = routine.sources.find(
            (source) =>
              source.kind === said.kind &&
              "repositoryId" in source &&
              source.repositoryId === said.repositoryId,
          );
          return place === undefined
            ? []
            : [
                [
                  place.id,
                  said.unread === "turned_off" ? "turned_off" : "refused",
                ] as const,
              ];
        }),
      );
    },

    async keep(runId, reads) {
      await db.execute(sql`
        UPDATE routine_runs SET place_reads = ${JSON.stringify(reads)}::jsonb
        WHERE id = ${runId}::uuid AND place_reads IS NULL`);
    },
  };
}
