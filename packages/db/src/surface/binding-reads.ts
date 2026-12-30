import type { SurfaceBindingRecord } from "@werft-ai/platform";
import { and, desc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import { readEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import { surfaceBindings } from "../schema.ts";
import { heardListen } from "./dm-rows.ts";
import {
  bindingColumns,
  channelOf,
  recordOf,
} from "./surface-binding-record.ts";

export const liveChannel = readEach(
  async (
    db,
    asked: [installationId: string, channelId: string | null][],
  ): Promise<(SurfaceBindingRecord | null)[]> => {
    const channels = asked.flatMap(([installationId, channelId]) =>
      UUID.test(installationId)
        ? [channelOf(installationId.toLowerCase(), channelId)]
        : [],
    );
    if (channels.length === 0) return asked.map(() => null);
    const rows = await db
      .select({ ...bindingColumns, listen: heardListen("surface_bindings") })
      .from(surfaceBindings)
      .where(or(...channels));
    return asked.map(([installationId, channelId]) => {
      const row = rows.find(
        (one) =>
          one.installationId === installationId.toLowerCase() &&
          (channelId === null
            ? one.channelKind === "dm"
            : one.channelId === channelId),
      );
      return row ? recordOf(row) : null;
    });
  },
);

/** For each channel an agent of the workspace is bound to: the first that was. */
export async function agentsBoundTo(
  db: Database,
  workspaceId: string,
  channelIds: readonly string[],
): Promise<Map<string, string>> {
  const rows = await db
    .select({
      channelId: surfaceBindings.externalSurfaceId,
      agentId: surfaceBindings.agentId,
    })
    .from(surfaceBindings)
    .where(
      and(
        eq(surfaceBindings.workspaceId, workspaceId),
        inArray(surfaceBindings.externalSurfaceId, [...channelIds]),
        eq(surfaceBindings.status, "ready"),
        isNull(surfaceBindings.revokedAt),
      ),
    )
    .orderBy(desc(surfaceBindings.createdAt), desc(surfaceBindings.id));
  return new Map(
    rows.flatMap((row) =>
      row.channelId === null ? [] : [[row.channelId, row.agentId] as const],
    ),
  );
}

// Live, or revoked with a stop it still marks: the stop outlives it.
export async function findBinding(
  db: Database,
  workspaceId: string,
  bindingId: string,
): Promise<SurfaceBindingRecord | null> {
  if (!UUID.test(workspaceId) || !UUID.test(bindingId)) return null;
  const [found] = await db
    .select(bindingColumns)
    .from(surfaceBindings)
    .where(
      and(
        eq(surfaceBindings.id, bindingId.toLowerCase()),
        eq(surfaceBindings.workspaceId, workspaceId),
        or(
          isNull(surfaceBindings.revokedAt),
          isNotNull(surfaceBindings.emergencyStoppedAt),
        ),
      ),
    )
    .limit(1);
  return found ? recordOf(found) : null;
}
