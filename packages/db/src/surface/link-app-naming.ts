import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import type { SurfaceAppEvents, SurfaceAppLookup } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { notOfAssistant } from "../agents/index.ts";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { slackApps } from "./schema.ts";

/** What each workspace's own apps are called, and which apps are to be checked. */
export function linkAppNamingReads(
  db: Database,
): Pick<
  SurfaceAppEvents,
  "listAgentAppsForManifestCheck" | "listLinkAppsForManifestCheck"
> &
  Pick<SurfaceAppLookup, "linkAppNaming"> {
  return {
    async listAgentAppsForManifestCheck(only) {
      const rows = await db
        .select({
          workspaceId: slackApps.workspaceId,
          slackAppId: slackApps.id,
          agentId: slackApps.agentId,
        })
        .from(slackApps)
        .where(
          and(
            eq(slackApps.kind, "agent"),
            eq(slackApps.state, "created"),
            only && sql`NOT ${notOfAssistant(slackApps.agentId)}`,
          ),
        )
        .orderBy(slackApps.workspaceId, slackApps.createdAt);
      return rows.flatMap(({ agentId, ...row }) =>
        agentId === null ? [] : [{ ...row, agentId }],
      );
    },

    async listLinkAppsForManifestCheck() {
      const rows = await db
        .select({
          workspaceId: slackApps.workspaceId,
          slackAppId: slackApps.id,
          appId: slackApps.appId,
        })
        .from(slackApps)
        .where(and(eq(slackApps.kind, "link"), eq(slackApps.state, "created")))
        .orderBy(slackApps.createdAt, slackApps.id);
      return rows.flatMap(({ appId, ...row }) =>
        appId === null ? [] : [{ ...row, appId }],
      );
    },

    async linkAppNaming(workspaceId) {
      if (!UUID.test(workspaceId)) return null;
      const liveLinkApp = sql`kind = 'link' AND state IN ('creating', 'created')`;
      const [row] = rowsOf<{
        workspaceName: string;
        workspaceSlug: string;
        language: UserLocale | null;
        shared: boolean;
        assistantOn: boolean;
      }>(
        await db.execute(sql`
          SELECT w.name AS "workspaceName", w.slug AS "workspaceSlug", (
            SELECT u.locale FROM users u WHERE u.id = w.primary_owner_user_id
          ) AS language, EXISTS (
            SELECT 1
            FROM (SELECT * FROM slack_apps WHERE ${liveLinkApp}) own
            JOIN slack_config_tokens mine ON mine.workspace_id = own.workspace_id
              AND mine.deleted_at IS NULL
            JOIN (SELECT * FROM slack_apps WHERE ${liveLinkApp}) older
              ON older.workspace_id <> own.workspace_id
              AND (older.created_at, older.id) < (own.created_at, own.id)
            WHERE own.workspace_id = w.id
              AND (
                EXISTS (
                  SELECT 1 FROM slack_config_tokens t
                  WHERE t.workspace_id = older.workspace_id
                    AND t.deleted_at IS NULL
                    AND t.issuer_team_id = mine.issuer_team_id
                )
                OR EXISTS (
                  SELECT 1 FROM slack_installations i
                  WHERE i.workspace_id = older.workspace_id
                    AND i.app_id = older.app_id
                    AND i.team_id = mine.issuer_team_id
                )
              )
          ) AS shared, EXISTS (
            SELECT 1 FROM agents a
            WHERE a.workspace_id = w.id AND a.kind = 'assistant'
              AND a.status = 'active' AND a.deleted_at IS NULL
          ) AS "assistantOn"
          FROM workspaces w WHERE w.id = ${workspaceId}::uuid`),
      );
      return row
        ? { ...row, language: row.language ?? DEFAULT_USER_LOCALE }
        : null;
    },
  };
}
