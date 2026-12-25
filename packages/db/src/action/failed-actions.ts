import { GITHUB_FAILURE_WORDS, githubFailureWhy } from "@werft-ai/contracts";
import { pushRefusalError } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * What goes ahead of a turn's input when a push or a pull request the
 * platform makes after a turn did not happen since the turn before this one
 * was handed out; null when none. The model asked for it in a turn that had
 * ended by then, so nothing else tells it. A redelivery reads the same.
 */
export async function failedActionsLine(
  tx: Database,
  turn: { sessionId: string; sequence: number },
): Promise<string | null> {
  const { sessionId, sequence } = turn;
  const failed = rowsOf<{
    action: string;
    repository_id: string;
    target_branch: string;
    reason: string | null;
    places: string[] | null;
  }>(
    await tx.execute(sql`
      WITH since AS (
        SELECT coalesce(max(delivery_started_at), '-infinity') AS at
        FROM turns WHERE session_id = ${sessionId} AND sequence < ${sequence}
      ), ended AS (
        SELECT 'push' AS action, repository_id, target_branch,
          coalesce(push_error ->> 'reason', push_error ->> 'refusal') AS reason,
          push_error -> 'files' AS places,
          coalesce(finished_at, decided_at) AS at
        FROM push_requests
        WHERE session_id = ${sessionId} AND flow = 'actions'
          AND state IN ('failed', 'rejected')
        UNION ALL
        SELECT 'pull request', repository_id, target_branch, pr_error,
          NULL, pr_ended_at
        FROM push_requests
        WHERE session_id = ${sessionId} AND flow = 'actions'
        UNION ALL
        SELECT 'push', repository_id, target_branch, refusal_code,
          NULL, settled_at
        FROM push_intents
        WHERE session_id = ${sessionId} AND status IN ('failed', 'cancelled')
      )
      SELECT action, repository_id, target_branch, reason, places
      FROM ended, since WHERE ended.at > since.at ORDER BY ended.at`),
  );
  if (failed.length === 0) return null;
  return [
    "Since your last turn began, this did not go through on GitHub. The person was told why:",
    ...failed.map((row) => {
      const why =
        // The person was told in their words; these are the agent's steps.
        row.reason === "secret_found"
          ? `files: ${(row.places ?? []).join(", ")}; ${pushRefusalError("secret_found").message}`
          : GITHUB_FAILURE_WORDS.en[githubFailureWhy(row.reason)];
      return `- ${row.action} of ${row.repository_id} ${row.target_branch} (${row.reason ?? "unknown"}): ${why}`;
    }),
  ].join("\n");
}
