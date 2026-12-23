import type { SlackUserKind } from "@werft-ai/contracts";
import type {
  LinkedSurfaceAccount,
  LinkedSurfaceAccountStore,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import {
  agentIdentities,
  linkedAccounts,
  slackInstallations,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { slackPeopleKinds } from "./schema-slack-people.ts";

// A lost event is made up for within this long.
const TOLD_FOR = sql`interval '24 hours'`;

/**
 * What the people kinds say of each linked Slack account. The latest word of
 * any install of the team counts, a revoked one's too: a guest does not stop
 * being one because the app that said so is gone.
 */
export function createPostgresLinkedSlackAccountStore(
  db: Database,
): LinkedSurfaceAccountStore {
  const read = async (tail: SQL): Promise<LinkedSurfaceAccount[]> =>
    rowsOf<{
      workspace_id: string;
      team_id: string;
      slack_user_id: string;
      kind: SlackUserKind | null;
      installs: { installationId: string; agentId: string }[] | null;
      ask: boolean;
    }>(
      await db.execute(sql`
        SELECT la.workspace_id, la.external_tenant AS team_id,
          la.external_user_id AS slack_user_id, told.kind, live.installs,
          (live.since IS NOT NULL AND (told.seen_at IS NULL OR told.seen_at < live.since)) AS ask
        FROM ${linkedAccounts} la
        LEFT JOIN LATERAL (
          SELECT k.kind, k.seen_at FROM ${slackPeopleKinds} k
          JOIN ${slackInstallations} i ON i.id = k.installation_id
          WHERE i.workspace_id = la.workspace_id AND i.team_id = la.external_tenant
            AND k.slack_user_id = la.external_user_id
          ORDER BY k.seen_at DESC, (k.kind = 'member') LIMIT 1) told ON true
        LEFT JOIN LATERAL (
          SELECT min(i.verified_at) AS since,
            jsonb_agg(jsonb_build_object('installationId', i.id, 'agentId', ai.agent_id)
              ORDER BY ai.created_at DESC, ai.id DESC) AS installs
          FROM ${agentIdentities} ai
          JOIN ${slackInstallations} i ON i.id = ai.installation_id
          WHERE ai.workspace_id = la.workspace_id AND ai.status = 'active'
            AND i.status = 'verified' AND i.team_id = la.external_tenant) live ON true
        WHERE la.provider = 'slack' AND la.status <> 'revoked' AND ${tail}`),
    ).map((row) => ({
      workspaceId: row.workspace_id,
      teamId: row.team_id,
      slackUserId: row.slack_user_id,
      kind: row.kind,
      installs: row.installs ?? [],
      ask: row.ask,
    }));
  return {
    async accountsOf(workspaceId, userId) {
      if (!UUID.test(workspaceId) || !UUID.test(userId)) return [];
      return read(
        sql`la.workspace_id = ${workspaceId}::uuid AND la.user_id = ${userId}::uuid`,
      );
    },
    due: (limit) =>
      read(sql`live.since IS NOT NULL
        AND (told.seen_at IS NULL OR told.seen_at < live.since
          OR told.seen_at < statement_timestamp() - ${TOLD_FOR})
        ORDER BY told.seen_at NULLS FIRST, la.id LIMIT ${limit}`),
  };
}
