import type { LookAroundTargetKey } from "@werft-ai/contracts";
import type {
  LookAroundMarkDue,
  LookAroundMarkKey,
  LookAroundMarkStore,
} from "@werft-ai/platform";
import { and, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { lookAroundMarks } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

/** How long before a routine's time its marks are read. */
const READ_AHEAD = sql`interval '2 minutes'`;
/** How long one read serves every routine that compares it. */
const READ_EVERY = sql`interval '5 minutes'`;
/** Past this a mark says nothing: the api role stopped reading. */
const FRESH_FOR = sql`interval '10 minutes'`;

const keyIs = (key: LookAroundMarkKey) =>
  and(
    eq(lookAroundMarks.workspaceId, key.workspaceId),
    eq(lookAroundMarks.repositoryId, key.repositoryId),
    eq(lookAroundMarks.kind, key.kind),
  );

/** Keeps on the run a target it leaves to the next one, once. */
export async function noteUnreadTarget(
  db: Database,
  runId: string,
  target: LookAroundTargetKey,
): Promise<void> {
  await db.execute(sql`
    UPDATE routine_runs
    SET unread_targets = unread_targets || to_jsonb(${target}::text)
    WHERE id = ${runId}::uuid AND NOT unread_targets ? ${target}`);
}

export function createPostgresLookAroundMarks(
  db: Database,
): LookAroundMarkStore {
  return {
    due: async (limit) =>
      rowsOf<{
        workspace_id: string;
        repository_id: string;
        kind: LookAroundMarkDue["kind"];
        branch: string;
        agent_ids: string[];
      }>(
        await db.execute(sql`
          SELECT r.workspace_id, c.id AS repository_id, s.kind, c.branch,
            json_agg(DISTINCT r.agent_id) AS agent_ids
          FROM routines r
          CROSS JOIN LATERAL jsonb_to_recordset(r.sources)
            AS s(kind text, "repositoryId" text)
          JOIN catalog_repositories c
            ON c.id = s."repositoryId" AND c.removed_at IS NULL
          LEFT JOIN look_around_marks m ON m.workspace_id = r.workspace_id
            AND m.repository_id = c.id AND m.kind = s.kind
          WHERE r.state = 'on' AND r.kind = 'look_around'
            AND r.next_run_at <= now() + ${READ_AHEAD}
            AND (m.asked_at IS NULL OR m.asked_at <= now() - ${READ_EVERY})
          GROUP BY r.workspace_id, c.id, s.kind, c.branch
          ORDER BY min(r.next_run_at), c.id, s.kind
          LIMIT ${limit}`),
      ).map((row) => ({
        workspaceId: row.workspace_id,
        repositoryId: row.repository_id,
        kind: row.kind,
        branch: row.branch,
        agentIds: row.agent_ids,
      })),

    async claim(key) {
      const claimed = await db
        .insert(lookAroundMarks)
        .values({ ...key, askedAt: sql`now()` })
        .onConflictDoUpdate({
          target: [
            lookAroundMarks.workspaceId,
            lookAroundMarks.repositoryId,
            lookAroundMarks.kind,
          ],
          set: { askedAt: sql`now()` },
          setWhere: sql`${lookAroundMarks.askedAt} <= now() - ${READ_EVERY}`,
        })
        .returning({ kind: lookAroundMarks.kind });
      return claimed.length > 0;
    },

    async record(key, mark) {
      await db
        .update(lookAroundMarks)
        .set({ mark, readAt: sql`now()` })
        .where(keyIs(key));
    },

    async fresh(workspaceId, repositoryIds) {
      const rows = await db
        .select({
          repositoryId: lookAroundMarks.repositoryId,
          kind: lookAroundMarks.kind,
          mark: lookAroundMarks.mark,
        })
        .from(lookAroundMarks)
        .where(
          and(
            eq(lookAroundMarks.workspaceId, workspaceId),
            inArray(lookAroundMarks.repositoryId, [...repositoryIds]),
            isNotNull(lookAroundMarks.mark),
            gt(lookAroundMarks.readAt, sql`now() - ${FRESH_FOR}`),
          ),
        );
      return rows.flatMap(({ mark, ...of }) =>
        mark === null ? [] : [{ ...of, mark }],
      );
    },
  };
}
