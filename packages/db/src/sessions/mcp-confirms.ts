import { type McpConfirmStore, mcpConfirmOf } from "@werft-ai/platform";
import { and, desc, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { approvalSpends, pendingRequests, sessions, turns } from "../schema.ts";
import { allowRunsOwnCall } from "./session-allow-scope.ts";

/** What people answered when an MCP server asked them about a call. */
export const createPostgresMcpConfirmStore = (
  db: Database,
): McpConfirmStore => ({
  async given(input) {
    const rows = await db
      .select({
        requestId: pendingRequests.requestId,
        ownerScope: sessions.ownerId,
        subject: pendingRequests.allowSubject,
        payload: pendingRequests.payload,
        choice: sql<string | null>`${pendingRequests.answer} ->> 'choice'`,
      })
      .from(pendingRequests)
      .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
      .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
      .leftJoin(
        approvalSpends,
        eq(approvalSpends.requestId, pendingRequests.requestId),
      )
      .where(
        and(
          eq(pendingRequests.sessionId, input.sessionId),
          eq(pendingRequests.attemptId, input.attemptId),
          eq(turns.attemptId, input.attemptId),
          eq(turns.status, "running"),
          sql`${pendingRequests.payload} -> 'confirm' ->> 'call_sha256' = ${input.callSha256}`,
          sql`${pendingRequests.answer} ->> 'decision' = 'allow'`,
          isNotNull(pendingRequests.allowSubject),
          // The worker said the run never took it: it allowed nothing.
          or(
            isNull(pendingRequests.settledOutcome),
            eq(pendingRequests.settledOutcome, "answered"),
          ),
          allowRunsOwnCall(db),
          isNull(approvalSpends.requestId),
        ),
      )
      .orderBy(desc(pendingRequests.answeredAt));
    return rows.flatMap(({ payload, choice, ...row }) => {
      const confirm = mcpConfirmOf(payload);
      return confirm === undefined
        ? []
        : [{ ...row, choice: choice ?? undefined, confirm }];
    });
  },

  // The insert is the spend: of two calls on one allow, one goes out.
  async spend({ sessionId, requestId }) {
    const spent = await db
      .insert(approvalSpends)
      .values({ sessionId, requestId })
      .onConflictDoNothing()
      .returning({ requestId: approvalSpends.requestId });
    return spent.length === 1;
  },
});
