import { mcpConfirmOf, type PendingRequestStore } from "@werft-ai/platform";
import { and, eq, inArray } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import { readEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import { pendingRequests, sessions } from "../schema.ts";

const confirmOf = readEach(
  async (
    db,
    asked: [ownerId: string, sessionId: string, requestId: string][],
  ): Promise<ReturnType<typeof mcpConfirmOf>[]> => {
    const rows = await db
      .select({
        ownerId: sessions.ownerId,
        sessionId: pendingRequests.sessionId,
        requestId: pendingRequests.requestId,
        payload: pendingRequests.payload,
      })
      .from(pendingRequests)
      .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
      .where(
        and(
          inArray(
            pendingRequests.requestId,
            asked.map(([, , requestId]) => requestId),
          ),
          inArray(
            pendingRequests.sessionId,
            asked.map(([, sessionId]) => sessionId),
          ),
          inArray(
            sessions.ownerId,
            asked.map(([ownerId]) => ownerId),
          ),
        ),
      );
    return asked.map(([ownerId, sessionId, requestId]) =>
      mcpConfirmOf(
        rows.find(
          (row) =>
            row.requestId === requestId &&
            row.sessionId === sessionId.toLowerCase() &&
            row.ownerId === ownerId,
        )?.payload ?? null,
      ),
    );
  },
);

export const confirms = (
  from: Database,
): Pick<PendingRequestStore, "confirmOf"> => ({
  confirmOf: async (ownerId, sessionId, requestId) =>
    UUID.test(sessionId)
      ? confirmOf(from, ownerId, sessionId, requestId)
      : undefined,
});
