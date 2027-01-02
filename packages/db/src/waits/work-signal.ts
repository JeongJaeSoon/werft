import type { GitHubPullRequestSignal } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { readOverNow, workSignalled } from "../github/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/** A read taking longer than its wait's lease is no longer under way. */
const READING = sql`k.reading_since > now() - interval '2 minutes'`;

/**
 * Has what a webhook told of read now: the waits of the session whose work
 * the pull request is. Many deliveries for one make one read, and one that
 * comes while it is read has it read once more after. Returns how many
 * sessions there were. Nothing is lost where the server stops here: the
 * wait is read in its own time all the same.
 */
export async function signalWork(
  db: Database,
  signal: GitHubPullRequestSignal & { workspaceIds: readonly string[] },
): Promise<number> {
  const list = (values: readonly (string | number)[]) =>
    sql.join(
      values.map((value) => sql`${value}`),
      sql`, `,
    );
  const { workspaceIds, repositoryId, pullRequestNumbers, headSha } = signal;
  if (workspaceIds.length === 0) return 0;
  const its = sql`k.ended_at IS NULL AND k.role = 'holder'
    AND k.workspace_id::text IN (${list(workspaceIds)})
    AND k.github_repository_id = ${repositoryId}
    AND (${pullRequestNumbers.length === 0 ? sql`false` : sql`k.pull_request_number IN (${list(pullRequestNumbers)})`}
      OR EXISTS (SELECT 1 FROM session_pushes p
        WHERE p.session_id = k.session_id AND p.repository_id = k.repository_id
          AND p.commit = ${headSha}))`;
  // Apart from the rows below: who saves a pull request locks its outcome first.
  if (signal.closed) await readOverNow(db, its);
  return db.transaction(async (tx) => {
    // The wait before its work, as a read of it locks them.
    const waits = rowsOf<{ id: string }>(
      await tx.execute(sql`
        SELECT w.id FROM agent_waits w
        JOIN github_work k ON k.session_id = w.session_id
          AND k.repository_id = w.repository_id
          AND (k.pull_request_number = w.pull_request_number
            OR w.commit_sha = ${headSha})
        WHERE ${its} AND w.state = 'waiting' AND w.next_check_at > now()
        ORDER BY w.id
        FOR UPDATE OF w`),
    );
    const works = await workSignalled(tx, its);
    if (waits.length > 0) {
      // Not one being read, whose lease this would end. A wait the agent
      // armed itself does not say whether it is, but by how soon it is due.
      await tx.execute(sql`
        UPDATE agent_waits w SET next_check_at = now()
        WHERE w.id::text IN (${list(waits.map(({ id }) => id))})
          AND CASE WHEN w.follows_reviews
            THEN NOT EXISTS (SELECT 1 FROM github_work k
              WHERE k.session_id = w.session_id
                AND k.repository_id = w.repository_id
                AND k.pull_request_number = w.pull_request_number
                AND k.ended_at IS NULL AND ${READING})
            ELSE w.next_check_at > now() + interval '2 minutes' END`);
    }
    return works;
  });
}
