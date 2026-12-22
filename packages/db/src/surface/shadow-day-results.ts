import type {
  ShadowDayAgent,
  ShadowDayExample,
  ShadowDayResultStore,
} from "@werft-ai/platform";
import { and, desc, eq, gt, sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agents } from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { rowsOf } from "../statement-rows.ts";

type Span = Parameters<ShadowDayResultStore["tally"]>[0];

// The judgments with a result of the span, as the judgment review counts them:
// a voided record has no decision, and one waiting for its judge no result.
const judgedIn = (span: Span) => sql`
  j.workspace_id = ${span.workspaceId}::uuid
  AND j.agent_id = ${span.agentId}::uuid
  AND j.outcome IS NOT NULL AND j.outcome <> 'voided'
  AND j.judged_at >= ${span.startedAt.toISOString()}::timestamptz
  AND j.judged_at < ${span.endedAt.toISOString()}::timestamptz`;

/** An agent's first day as its admins read it afterwards. */
export function createPostgresShadowDayResultStore(
  db: Database,
): ShadowDayResultStore {
  return {
    now: () => dbNow(db),

    async agents(input): Promise<ShadowDayAgent[]> {
      const rows = await db
        .select({
          agentId: agents.id,
          name: agents.name,
          startedAt: agents.shadowDayStartedAt,
          endedAt: agents.shadowDayEndedAt,
        })
        .from(agents)
        .where(
          and(
            eq(agents.workspaceId, input.workspaceId),
            eq(agents.proactiveEnabled, true),
            eq(agents.conversationRollout, "on"),
            gt(
              agents.shadowDayEndedAt,
              new Date(input.now.getTime() - input.withinMs),
            ),
            notDeleted(agents),
          ),
        )
        .orderBy(desc(agents.shadowDayEndedAt), desc(agents.id));
      return rows.flatMap(({ startedAt, endedAt, ...agent }) =>
        startedAt === null || endedAt === null
          ? []
          : [{ ...agent, startedAt, endedAt }],
      );
    },

    async tally(span) {
      const [row] = rowsOf<{
        judged: number | string;
        would_speak: number | string;
      }>(
        await db.execute(sql`
          SELECT coalesce(sum(cardinality(j.refs)), 0) AS judged,
            count(*) FILTER (WHERE j.decision = 'speak') AS would_speak
          FROM conversation_judgments j
          WHERE ${judgedIn(span)}`),
      );
      return {
        judged: Number(row?.judged ?? 0),
        wouldSpeak: Number(row?.would_speak ?? 0),
      };
    },

    async examples(input): Promise<ShadowDayExample[]> {
      const rows = rowsOf<{
        channel_id: string;
        kind: ShadowDayExample["channelKind"];
        ts: string;
        judged_at: Date | string;
      }>(
        await db.execute(sql`
          SELECT j.slack_channel_id AS channel_id, b.surface_kind AS kind,
            coalesce(j.target_ts, j.refs[cardinality(j.refs)]) AS ts,
            j.judged_at
          FROM conversation_judgments j
          LEFT JOIN LATERAL (
            SELECT sb.surface_kind
            FROM surface_bindings sb
            WHERE sb.workspace_id = j.workspace_id
              AND sb.agent_id = j.agent_id AND sb.surface = 'slack'
              AND sb.revoked_at IS NULL
              AND sb.external_surface_id = j.slack_channel_id
            -- The newest live binding, as the judgment review reads it.
            ORDER BY sb.created_at DESC LIMIT 1
          ) b ON true
          WHERE ${judgedIn(input)} AND j.decision = 'speak'
          ORDER BY j.judged_at DESC, j.id DESC
          LIMIT ${input.limit}`),
      );
      return rows.map((row) => ({
        channelId: row.channel_id,
        channelKind: row.kind,
        ts: row.ts,
        judgedAt: new Date(row.judged_at),
      }));
    },
  };
}
