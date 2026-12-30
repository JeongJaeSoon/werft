import {
  type RegisterPendingRequest,
  unattendedRefusalEventDataSchema,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { turnCarriesRoutine } from "../github/index.ts";
import type { Database } from "../queries.ts";
import { noApproverNotices, turns } from "../schema.ts";
import { recordEvent } from "./session-events.ts";

/**
 * Keeps, once per request, that a routine's work was refused it with nobody
 * asked: on the session's record alone, which says what it was to whoever may
 * read the session. Nobody is told. For the registration's transaction, which
 * holds the session row.
 */
export async function noteUnattendedRefusal(
  tx: Database,
  input: {
    sessionId: string;
    attemptId: string;
    turnRowId: number;
    requestId: string;
    request: RegisterPendingRequest["request"];
    now: Date;
  },
): Promise<void> {
  const [noted] = await tx
    .insert(noApproverNotices)
    .values({ sessionId: input.sessionId, requestId: input.requestId })
    .onConflictDoNothing()
    .returning({ requestId: noApproverNotices.requestId });
  if (noted === undefined) return;
  const { request } = input;
  await recordEvent(tx, {
    sessionId: input.sessionId,
    type: "system",
    payload: unattendedRefusalEventDataSchema.parse({
      type: "system",
      subtype: "unattended_refusal",
      request_id: input.requestId,
      ...(request.kind === "permission" && {
        tool: request.tool,
        ...(request.classifier !== undefined && {
          reason: request.classifier.reason,
        }),
      }),
    }),
    turnRowId: input.turnRowId,
    attemptId: input.attemptId,
    now: input.now,
  });
}

/**
 * In SQL: how many requests of a routine's run were refused as no one could
 * answer them. A notice names no turn, but a session's turns run one at a
 * time: it is of the one that ran when it was noted. `until`: the sequence the
 * session's next run began at, null for none.
 */
export const unansweredInRun = (run: {
  sessionId: SQL;
  from: SQL;
  until: SQL;
  agentId: SQL;
}) => sql`(SELECT count(*)::int
  FROM ${noApproverNotices} refused
  JOIN ${turns} ran ON ran.session_id = refused.session_id
    AND refused.noted_at >= ran.started_at
    AND refused.noted_at <= coalesce(ran.ended_at, 'infinity')
  WHERE refused.session_id = ${run.sessionId}
    AND ran.sequence >= ${run.from}
    AND ran.sequence < coalesce(${run.until}, 'infinity'::float8)
    AND ${turnCarriesRoutine(
      sql`ran.session_id`,
      sql`ran.sequence`,
      run.agentId,
    )})`;
