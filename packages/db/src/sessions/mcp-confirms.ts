import {
  connectedToolIn,
  type McpConfirmStore,
  mcpConfirmOf,
} from "@werft-ai/platform";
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
          or(
            isNull(approvalSpends.requestId),
            input.exchangeId === undefined
              ? undefined
              : eq(approvalSpends.exchangeId, input.exchangeId),
          ),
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

  async givenForCall(input) {
    const rows = await db
      .select({
        requestId: pendingRequests.requestId,
        ownerScope: sessions.ownerId,
        subject: pendingRequests.allowSubject,
        connected: sql<unknown>`${pendingRequests.payload} -> 'connected'`,
      })
      .from(pendingRequests)
      .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
      .leftJoin(
        approvalSpends,
        eq(approvalSpends.requestId, pendingRequests.requestId),
      )
      .where(
        and(
          eq(pendingRequests.sessionId, input.sessionId),
          eq(pendingRequests.tool, input.tool),
          eq(pendingRequests.inputHash, input.inputHash),
          sql`${pendingRequests.answer} ->> 'decision' = 'allow'`,
          isNotNull(pendingRequests.allowSubject),
          or(
            isNull(approvalSpends.requestId),
            input.exchangeId === undefined
              ? undefined
              : eq(approvalSpends.exchangeId, input.exchangeId),
          ),
        ),
      )
      .orderBy(desc(pendingRequests.answeredAt));
    return rows.map(({ connected, ...row }) => ({
      ...row,
      mark: connectedToolIn(connected)?.mark ?? null,
    }));
  },

  // The insert is the spend: of two calls on one allow, one goes out. The
  // update changes nothing; it says whether the spend was this exchange's.
  async spend({ sessionId, requestId, exchangeId }) {
    const spent = await db
      .insert(approvalSpends)
      .values({ sessionId, requestId, exchangeId })
      .onConflictDoUpdate({
        target: approvalSpends.requestId,
        set: { exchangeId: sql`excluded.exchange_id` },
        setWhere: sql`${approvalSpends.exchangeId} = excluded.exchange_id`,
      })
      .returning({ requestId: approvalSpends.requestId });
    return spent.length === 1;
  },
});
