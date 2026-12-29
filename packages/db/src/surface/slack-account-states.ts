import type { SeenAccount } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

type Told = { workspaceId: string; teamId: string; at: Date };

/**
 * What is said of the accounts linked to someone, or deactivated when last
 * heard of, later than all heard before. A link is heard too: Slack signed the
 * person in with the account then, so nothing from before it is of them.
 */
const later = (
  { workspaceId, teamId, at }: Told,
  accounts: readonly SeenAccount[],
): SQL => sql`
  FROM (SELECT DISTINCT ON (w ->> 'slackUserId')
      w ->> 'slackUserId' AS slack_user_id,
      (w ->> 'deactivated')::boolean AS deactivated
    FROM jsonb_array_elements(${JSON.stringify(accounts)}::jsonb)
      WITH ORDINALITY AS words(w, nth)
    ORDER BY w ->> 'slackUserId', nth DESC) said
  LEFT JOIN linked_accounts la ON la.workspace_id = ${workspaceId}::uuid
    AND la.provider = 'slack' AND la.external_tenant = ${teamId}
    AND la.external_user_id = said.slack_user_id AND la.status = 'active'
  LEFT JOIN slack_account_states s ON s.workspace_id = ${workspaceId}::uuid
    AND s.team_id = ${teamId} AND s.slack_user_id = said.slack_user_id
  WHERE (la.id IS NOT NULL OR s.deactivated)
    AND (s.seen_at < ${at.toISOString()}::timestamptz) IS NOT FALSE
    AND (la.verified_at <= ${at.toISOString()}::timestamptz) IS NOT FALSE`;

/** Of those, what was not so before. */
const NEWS = sql`CASE WHEN said.deactivated
  THEN (s.deactivated AND (s.seen_at >= la.verified_at) IS NOT FALSE) IS NOT TRUE
  ELSE s.deactivated IS TRUE END`;

const kept = ({ workspaceId, teamId, at }: Told) => sql`
  INSERT INTO slack_account_states
    (workspace_id, team_id, slack_user_id, deactivated, seen_at)
  SELECT ${workspaceId}::uuid, ${teamId}, said.slack_user_id, said.deactivated,
    ${at.toISOString()}::timestamptz`;

/**
 * Keeps when the accounts were last heard of where that is all there is to
 * keep. Answers those of which there is news, and whose each is.
 */
export async function hearAccounts(
  db: Database,
  told: Told,
  accounts: readonly SeenAccount[],
): Promise<{ slackUserId: string; userId: string | null }[]> {
  await db.execute(sql`${kept(told)} ${later(told, accounts)} AND NOT (${NEWS})
    ORDER BY said.slack_user_id
    ON CONFLICT (workspace_id, team_id, slack_user_id)
    DO UPDATE SET seen_at = excluded.seen_at
    WHERE slack_account_states.seen_at < excluded.seen_at
      AND slack_account_states.deactivated = excluded.deactivated`);
  // Read after: a word another process kept in between is known here.
  const news = await db.execute(sql`
    SELECT said.slack_user_id, la.user_id ${later(told, accounts)} AND ${NEWS}
    ORDER BY la.user_id, said.slack_user_id`);
  return rowsOf<{ slack_user_id: string; user_id: string | null }>(news).map(
    (row) => ({ slackUserId: row.slack_user_id, userId: row.user_id }),
  );
}

/**
 * Keeps the news of the accounts that are `userId`'s now (null: nobody's), and
 * answers it. Under the person's locks, which a change of theirs waits for.
 */
export async function recordAccountStates(
  tx: Database,
  told: Told,
  userId: string | null,
  accounts: readonly SeenAccount[],
): Promise<SeenAccount[]> {
  const written = await tx.execute(sql`${kept(told)} ${later(told, accounts)}
      AND ${NEWS} AND la.user_id IS NOT DISTINCT FROM ${userId}::uuid
    ORDER BY said.slack_user_id
    ON CONFLICT (workspace_id, team_id, slack_user_id)
    DO UPDATE SET deactivated = excluded.deactivated, seen_at = excluded.seen_at
    WHERE slack_account_states.seen_at < excluded.seen_at
    RETURNING slack_user_id, deactivated`);
  return rowsOf<{ slack_user_id: string; deactivated: boolean }>(written).map(
    (row) => ({
      slackUserId: row.slack_user_id,
      deactivated: row.deactivated,
    }),
  );
}
