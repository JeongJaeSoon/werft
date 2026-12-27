import { storedWorkspaceSettingsSchema } from "@werft-ai/contracts";
import type {
  SharedChannelSwitches,
  SharedChannelSwitchReader,
} from "@werft-ai/platform";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { surfaceBindings, workspaces } from "../schema.ts";
import { sharedAfterTurn } from "../shared-channel-sql.ts";

/** What the workspace's admins allow in channels another organization shares. */
export async function workspaceSharedChannelUses(
  db: Database,
  workspaceId: string,
): Promise<SharedChannelSwitches> {
  const [row] = await db
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  const settings = storedWorkspaceSettingsSchema.parse(row?.settings ?? {});
  return {
    calls: settings.shared_channel_calls,
    tools: settings.shared_channel_tools,
    files: settings.shared_channel_files,
  };
}

type AgentChannel = { agentId: string; channelId: string };

const liveBindingOf = ({ agentId, channelId }: AgentChannel) =>
  and(
    eq(surfaceBindings.agentId, agentId),
    eq(surfaceBindings.surface, "slack"),
    eq(surfaceBindings.externalSurfaceId, channelId),
    isNull(surfaceBindings.revokedAt),
  );

/**
 * What an agent's live binding of a channel says of its sharing, whichever
 * install of the app the binding is under.
 */
export const createPostgresSharedChannelReader = (db: Database) => ({
  /** All of the channel's own switches are off with no live binding. */
  switchesOf: (async (channel) => {
    const [own] = await db
      .select({
        tools: surfaceBindings.sharedTools,
        files: surfaceBindings.sharedFiles,
      })
      .from(surfaceBindings)
      .where(liveBindingOf(channel))
      .limit(1);
    return {
      workspace: await workspaceSharedChannelUses(db, channel.workspaceId),
      channel: own ?? { tools: false, files: false },
    };
  }) satisfies SharedChannelSwitchReader,

  /** Who was last heard to share it; null with no live binding. */
  async lastHeard(channel: AgentChannel) {
    const [heard] = await db
      .select({
        externalShared: surfaceBindings.externalShared,
        sharingObservedAt: surfaceBindings.externalSharedAt,
      })
      .from(surfaceBindings)
      .where(liveBindingOf(channel))
      .limit(1);
    return heard ?? null;
  },

  /** Whether another organization came into it after the turn began. */
  async sharedSinceTurn(
    channel: AgentChannel,
    turnId: string,
  ): Promise<boolean> {
    const rows = await db
      .select({ id: surfaceBindings.id })
      .from(surfaceBindings)
      .where(
        and(
          liveBindingOf(channel),
          sharedAfterTurn("surface_bindings", sql`${turnId}::uuid`),
        ),
      );
    return rows.length > 0;
  },
});
