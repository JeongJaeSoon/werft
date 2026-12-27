import type { SurfaceExternalShares } from "@werft-ai/platform";
import { and, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import {
  dropUnlistenedBuffer,
  lockAgentsForTally,
} from "../conversations/index.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  lockRoutinesOfChannel,
  pauseRoutinesOfChannel,
} from "../routines/index.ts";
import { surfaceBindings } from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { detachChannelThreads } from "./detached-threads.ts";
import {
  enqueueSharedChannelAdminNotices,
  enqueueSharedChannelNotices,
} from "./shared-channel-notices.ts";

type Heard = {
  shared: boolean;
  organizations: string[] | null;
};

/**
 * Whether a channel heard shared now is taken as one more organization's than
 * before: it was not shared, Slack names one it did not, or who shares it is
 * not told (`organizations` undefined, or none where some were named). Where
 * they were never named at all, the first names are of those who were there.
 */
function newlyShared(
  before: Heard,
  organizations: readonly string[] | undefined,
): boolean {
  if (!before.shared || organizations === undefined) return true;
  const named = before.organizations;
  if (named === null) return false;
  return organizations.length === 0
    ? named.length > 0
    : organizations.some((one) => !named.includes(one));
}

/** What was heard of who shares a channel, on its live Slack binding. */
export function externalSharingRecords(db: Database): SurfaceExternalShares {
  const live = (agentId: string, channelId: string) =>
    and(
      eq(surfaceBindings.agentId, agentId.toLowerCase()),
      eq(surfaceBindings.surface, "slack"),
      eq(surfaceBindings.externalSurfaceId, channelId),
      isNull(surfaceBindings.revokedAt),
    );
  return {
    async recordExternalShared(agentId, channelId, shared, at, organizations) {
      if (!UUID.test(agentId)) return null;
      const channel = { agentId, channelId };
      return db.transaction(async (tx) => {
        const heard = tx
          .select({
            id: surfaceBindings.id,
            workspaceId: surfaceBindings.workspaceId,
            installationId: surfaceBindings.installationId,
            shared: surfaceBindings.externalShared,
            organizations: surfaceBindings.sharedOrganizations,
            tools: surfaceBindings.sharedTools,
            files: surfaceBindings.sharedFiles,
          })
          .from(surfaceBindings)
          .where(live(agentId, channelId));
        if (shared) {
          // A run holds its routine before its agent and channel, so a
          // share that will stop routines does too.
          const [seen] = await heard;
          if (seen !== undefined && newlyShared(seen, organizations)) {
            await lockRoutinesOfChannel(tx, channel);
          }
          await lockAgentsForTally(tx, sql`${agentId}::uuid`);
        }
        const [before] = await heard.for("update");
        if (before === undefined) return null;
        const begins = shared && newlyShared(before, organizations);
        const written = await tx
          .update(surfaceBindings)
          .set({
            externalShared: shared,
            externalSharedAt: at,
            // None while who shares it is not told, so whoever is named next
            // counts as new.
            sharedOrganizations: [...(organizations ?? [])],
            // This database's clock, as turns and waits are dated by.
            ...(begins ? { sharedSince: DB_NOW } : {}),
            // Turned on for the organizations named then, never for another.
            ...(begins || !shared || before.organizations === null
              ? { sharedTools: false, sharedFiles: false }
              : {}),
          })
          .where(
            and(
              live(agentId, channelId),
              or(
                isNull(surfaceBindings.externalSharedAt),
                // At the same instant a share wins: holding is what must not slip.
                shared
                  ? lte(surfaceBindings.externalSharedAt, at)
                  : lt(surfaceBindings.externalSharedAt, at),
              ),
            ),
          )
          .returning({ id: surfaceBindings.id });
        if (written.length === 0) {
          return before.shared ? "external" : "internal";
        }
        if (shared) await dropUnlistenedBuffer(tx, channel);
        if (begins) {
          await enqueueSharedChannelNotices(tx, channel);
          await detachChannelThreads(tx, channel);
          const paused = await pauseRoutinesOfChannel(tx, channel);
          if (paused > 0 || before.tools || before.files) {
            await enqueueSharedChannelAdminNotices(tx, {
              ...channel,
              ...before,
              at,
            });
          }
          await wakeSlack(tx, "outbox");
        }
        return shared ? "external" : "internal";
      });
    },

    async unconfirmExternalShared(agentId, channelId, at) {
      if (!UUID.test(agentId)) return;
      await db
        .update(surfaceBindings)
        .set({ externalSharedAt: null })
        .where(
          and(
            live(agentId, channelId),
            eq(surfaceBindings.externalShared, false),
            lt(surfaceBindings.externalSharedAt, at),
          ),
        );
    },
  };
}
