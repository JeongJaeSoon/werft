import type { StatusConnections } from "@werft-ai/platform";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { channelKindOf } from "../../access-control/index.ts";
import type { Database } from "../../queries.ts";
import {
  agentIdentities,
  conversations,
  githubApps,
  githubInstallationSnapshots,
  slackApps,
  slackInstallations,
  surfaceBindings,
} from "../../schema.ts";
import { notDeleted } from "../../soft-delete.ts";
import { heardListen } from "../../surface/index.ts";

/** An author GitHub App of the workspace with an installation not suspended. */
export async function githubAppInstalled(
  db: Database,
  workspaceId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ one: sql<number>`1` })
    .from(githubApps)
    .innerJoin(
      githubInstallationSnapshots,
      and(
        eq(githubInstallationSnapshots.connectionId, githubApps.id),
        eq(githubInstallationSnapshots.appId, githubApps.appId),
      ),
    )
    .where(
      and(
        eq(githubApps.workspaceId, workspaceId),
        eq(githubApps.role, "author"),
        notDeleted(githubApps),
        sql`exists (select 1 from jsonb_array_elements(${githubInstallationSnapshots.installations}) as installation where installation ->> 'suspendedAt' is null)`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** The app Werft created for the agent, as its Slack tab reads it. */
export async function agentSlackApp(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: slackApps.id })
    .from(slackApps)
    .where(
      and(
        eq(slackApps.workspaceId, workspaceId),
        eq(slackApps.kind, "agent"),
        eq(slackApps.state, "created"),
        eq(slackApps.agentId, agentId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** An active bot identity whose app was not deleted (agentSummaries' rule). */
export async function agentSlackIdentity(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: agentIdentities.id })
    .from(agentIdentities)
    .innerJoin(
      slackInstallations,
      eq(slackInstallations.id, agentIdentities.installationId),
    )
    .where(
      and(
        eq(agentIdentities.workspaceId, workspaceId),
        eq(agentIdentities.agentId, agentId),
        eq(agentIdentities.provider, "slack_bot"),
        eq(agentIdentities.status, "active"),
        sql`not exists (${db
          .select({ one: sql`1` })
          .from(slackApps)
          .where(
            and(
              eq(slackApps.appId, slackInstallations.appId),
              eq(slackApps.state, "deleted"),
            ),
          )})`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * The channels the agent listens in now. A channel is public only when its
 * bindings say so as the private channel's door reads them (channelKindOf:
 * any binding of the channel in that Slack team calling it private wins);
 * one no conversation has started in yet is held private.
 */
export async function listeningChannels(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<StatusConnections["slack"]["channels"]> {
  const rows = await db
    .select({
      channelId: surfaceBindings.externalSurfaceId,
      // What the channel hears, the agent's speaking first included.
      listen: heardListen("surface_bindings"),
      conversationId: conversations.id,
      name: conversations.channelName,
      kind: sql<string | null>`${channelKindOf(sql`${conversations}`)}`,
    })
    .from(surfaceBindings)
    .innerJoin(
      slackInstallations,
      eq(slackInstallations.id, surfaceBindings.installationId),
    )
    .leftJoin(
      conversations,
      and(
        eq(conversations.workspaceId, surfaceBindings.workspaceId),
        eq(conversations.agentId, surfaceBindings.agentId),
        eq(conversations.kind, "channel"),
        eq(conversations.teamId, slackInstallations.teamId),
        eq(conversations.channelId, surfaceBindings.externalSurfaceId),
      ),
    )
    .where(
      and(
        eq(surfaceBindings.workspaceId, workspaceId),
        eq(surfaceBindings.agentId, agentId),
        eq(surfaceBindings.surface, "slack"),
        eq(surfaceBindings.mode, "on"),
        eq(surfaceBindings.status, "ready"),
        ne(surfaceBindings.listen, "off"),
        isNull(surfaceBindings.revokedAt),
        sql`${surfaceBindings.surfaceKind} is distinct from 'dm'`,
      ),
    )
    .orderBy(surfaceBindings.externalSurfaceId);
  return rows.flatMap((row) =>
    row.channelId === null || row.listen === "off"
      ? []
      : [
          {
            conversationId: row.conversationId,
            channelId: row.channelId,
            name: row.name,
            private:
              row.conversationId === null || row.kind !== "public_channel",
            listen: row.listen,
          },
        ],
  );
}
