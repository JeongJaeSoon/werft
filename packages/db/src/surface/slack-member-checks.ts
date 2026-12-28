import type { SlackMemberCheckCause } from "@werft-ai/contracts";
import type { SurfaceMemberCheckStore } from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentIdentities,
  linkedAccounts,
  slackInstallations,
  slackMemberCheckFailures,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

const failures = slackMemberCheckFailures;

export function createPostgresMemberCheckStore(
  db: Database,
): SurfaceMemberCheckStore {
  return {
    async failed({ installationId, channelId }, cause, againInSeconds) {
      const row = {
        channelId,
        cause,
        checkAgainAt: sql`statement_timestamp() + make_interval(secs => ${againInSeconds})`,
      };
      await db
        .insert(failures)
        .values({ installationId, ...row })
        .onConflictDoUpdate({ target: failures.installationId, set: row });
    },

    answered: (installationId) => forgetMemberCheckFailure(db, installationId),

    async failureFor({ workspaceId, userId }) {
      const [row] = rowsOf<{
        installation_id: string;
        agent_id: string;
        channel_id: string;
        cause: SlackMemberCheckCause;
        check_again_at: Date | string;
        due: boolean;
        linked: boolean;
      }>(
        await db.execute(sql`
          SELECT f.installation_id, ai.agent_id, f.channel_id, f.cause,
            f.check_again_at, f.check_again_at <= statement_timestamp() AS due,
            EXISTS (
              SELECT 1 FROM ${linkedAccounts} la
              WHERE la.workspace_id = i.workspace_id AND la.provider = 'slack'
                AND la.external_tenant = i.team_id AND la.status = 'active'
                AND la.user_id = ${userId.toLowerCase()}) AS linked
          FROM ${failures} f
          JOIN ${slackInstallations} i ON i.id = f.installation_id
          JOIN ${agentIdentities} ai ON ai.installation_id = i.id
          WHERE i.workspace_id = ${workspaceId.toLowerCase()}
            AND i.status = 'verified' AND ai.status = 'active'
          ORDER BY linked DESC, f.installation_id LIMIT 1`),
      );
      return row
        ? {
            installationId: row.installation_id,
            agentId: row.agent_id,
            channelId: row.channel_id,
            cause: row.cause,
            againAt: new Date(row.check_again_at),
            due: row.due,
            linked: row.linked,
          }
        : null;
    },
  };
}

/** Also as the install is revoked, in that transaction. */
export async function forgetMemberCheckFailure(
  db: Database,
  installationId: string,
): Promise<void> {
  await db.delete(failures).where(eq(failures.installationId, installationId));
}
