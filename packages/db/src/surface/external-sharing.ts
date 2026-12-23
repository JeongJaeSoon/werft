import type { SurfaceExternalShares } from "@werft-ai/platform";
import { and, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import {
  dropUnlistenedBuffer,
  lockAgentsForTally,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { surfaceBindings } from "../schema.ts";
import { enqueueSharedChannelNotices } from "./shared-channel-notices.ts";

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
    async recordExternalShared(agentId, channelId, shared, at) {
      if (!UUID.test(agentId)) return null;
      return db.transaction(async (tx) => {
        if (shared) await lockAgentsForTally(tx, sql`${agentId}::uuid`);
        const [before] = await tx
          .select({ shared: surfaceBindings.externalShared })
          .from(surfaceBindings)
          .where(live(agentId, channelId))
          .for("update");
        const written = await tx
          .update(surfaceBindings)
          .set({ externalShared: shared, externalSharedAt: at })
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
        if (shared && written.length > 0) {
          await dropUnlistenedBuffer(tx, { agentId, channelId });
          if (before?.shared === false) {
            await enqueueSharedChannelNotices(tx, { agentId, channelId });
          }
        }
        const [held] = await tx
          .select({ shared: surfaceBindings.externalShared })
          .from(surfaceBindings)
          .where(live(agentId, channelId));
        if (held === undefined) return null;
        return held.shared ? "external" : "internal";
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
