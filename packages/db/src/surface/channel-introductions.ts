import {
  type ChannelIntroductionPlace,
  type ChannelIntroductionStore,
  channelIntroductionStep,
  shadowDayOf,
} from "@werft-ai/platform";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agents,
  channelIntroductions as rows,
  surfaceBindings,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";

// The channel's live binding and its agent's switch, held shared until the
// write, so a change of either waits for it or is seen by it.
export async function placeOfIntroduction(
  tx: Database,
  installationId: string,
  channelId: string,
): Promise<
  (ChannelIntroductionPlace & { workspaceId: string; agentId: string }) | null
> {
  const [row] = await tx
    .select({
      workspaceId: surfaceBindings.workspaceId,
      agentId: surfaceBindings.agentId,
      home: surfaceBindings.home,
      mode: surfaceBindings.mode,
      listen: surfaceBindings.listen,
      status: surfaceBindings.status,
      rollout: agents.conversationRollout,
      awaitsInvite: agents.conversationShadowAwaitsInvite,
      since: agents.conversationShadowSince,
    })
    .from(surfaceBindings)
    .innerJoin(
      agents,
      and(
        eq(agents.workspaceId, surfaceBindings.workspaceId),
        eq(agents.id, surfaceBindings.agentId),
        notDeleted(agents),
      ),
    )
    .where(
      and(
        eq(surfaceBindings.installationId, installationId),
        eq(surfaceBindings.externalSurfaceId, channelId),
        isNull(surfaceBindings.revokedAt),
      ),
    )
    .limit(1)
    .for("share");
  if (row === undefined) return null;
  return {
    workspaceId: row.workspaceId,
    agentId: row.agentId,
    home: row.home,
    mode: row.mode,
    listen: row.listen,
    status: row.status,
    rollout: row.rollout,
    shadowDay: shadowDayOf(row),
  };
}

/** Channels' introductions, each written once before any model is asked. */
export function createPostgresChannelIntroductionStore(
  db: Database,
): ChannelIntroductionStore {
  return {
    claim: (input) =>
      db.transaction(async (tx) => {
        const place = await placeOfIntroduction(
          tx,
          input.installationId,
          input.channelId,
        );
        if (place === null) return "no_binding";
        const step = channelIntroductionStep(place);
        if (step !== "queued" && step !== "awaiting_approval") return step;
        const written = await tx
          .insert(rows)
          .values({
            installationId: input.installationId,
            channelId: input.channelId,
            workspaceId: place.workspaceId,
            agentId: place.agentId,
            inviterSlackUserId: input.inviterSlackUserId,
            state: step,
            queuedAt: step === "queued" ? sql`now()` : null,
          })
          .onConflictDoNothing()
          .returning({ state: rows.state });
        return written.length === 0 ? "introduced_before" : step;
      }),

    approved: (installationId, channelId) =>
      db.transaction(async (tx) => {
        const at = and(
          eq(rows.installationId, installationId),
          eq(rows.channelId, channelId),
        );
        const [row] = await tx
          .select({ state: rows.state })
          .from(rows)
          .where(at)
          .for("update");
        if (row?.state !== "awaiting_approval") return "none";
        const place = await placeOfIntroduction(tx, installationId, channelId);
        const step =
          place === null ? "not_ready" : channelIntroductionStep(place);
        if (step === "queued") {
          await tx
            .update(rows)
            .set({
              state: "queued",
              queuedAt: sql`now()`,
              updatedAt: new Date(),
            })
            .where(at);
        } else if (step !== "awaiting_approval") {
          await tx.delete(rows).where(at);
        }
        return step;
      }),
  };
}
