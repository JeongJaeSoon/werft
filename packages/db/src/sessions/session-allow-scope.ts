import { TOOLS_ALLOWED_ONE_CALL_AT_A_TIME } from "@werft-ai/contracts";
import { REQUEST_CANCELLED_BY_DENIAL } from "@werft-ai/platform";
import {
  and,
  eq,
  gt,
  isNotNull,
  isNull,
  notExists,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "../queries.ts";
import { pendingRequests, permissionGrants, sessions } from "../schema.ts";

const denied = alias(pendingRequests, "denied_request");

/**
 * Whether an allow kept for the session still covers a call of `attemptId`,
 * over `pending_requests` left joined to `permission_grants`. It lasts only as
 * long as the worker run it was given to or, given after its turn parked, the
 * run that was handed it and spent it. Starting the session over ends it, and
 * so does a later denial of the same call or of one its rules cover. A tool
 * whose calls are allowed one at a time has none. Every check of such an allow
 * reads this, so they give one answer.
 */
export function sessionAllowLasts(
  db: Database,
  call: {
    attemptId: string;
    inputHash: string;
    /**
     * An older worker asks before the report that it spent a grant lands:
     * only a grant it gave up covers nothing.
     */
    olderWorker?: boolean;
  },
): SQL | undefined {
  return and(
    // An older worker names the tool in what it asks alone.
    notInArray(
      sql`coalesce(${pendingRequests.tool}, ${pendingRequests.payload} ->> 'tool', '')`,
      [...TOOLS_ALLOWED_ONE_CALL_AT_A_TIME],
    ),
    // The worker said the run never took it: it allowed nothing.
    or(
      isNull(pendingRequests.settledOutcome),
      eq(pendingRequests.settledOutcome, "answered"),
    ),
    or(
      and(
        eq(pendingRequests.attemptId, call.attemptId),
        isNull(pendingRequests.parkedAt),
        isNull(permissionGrants.requestId),
      ),
      and(
        eq(permissionGrants.attemptId, call.attemptId),
        or(
          isNotNull(permissionGrants.consumedAt),
          call.olderWorker ? isNull(pendingRequests.settledAt) : undefined,
        ),
      ),
    ),
    notStartedOver(db),
    notDeniedSince(
      db,
      or(
        eq(denied.inputHash, call.inputHash),
        sql`(${denied.payload} -> 'remember_offer') <@ (${pendingRequests.payload} -> 'remember_offer')`,
      ),
    ),
  );
}

/**
 * Whether an allow, given once or kept for the session, may run the very call
 * it was given on: not once the same call was asked again and denied. A denial
 * of a twin asked beside it is the twin's, but one no worker had taken goes
 * with the turn that denial stopped. One kept for the session also ends when
 * the session is started over.
 */
export function allowRunsOwnCall(db: Database): SQL | undefined {
  return and(
    sql`${pendingRequests.settledReason} IS DISTINCT FROM ${REQUEST_CANCELLED_BY_DENIAL}`,
    or(isNull(pendingRequests.sessionAllowSubject), notStartedOver(db)),
    notDeniedSince(
      db,
      and(
        eq(denied.inputHash, pendingRequests.inputHash),
        gt(denied.createdAt, pendingRequests.answeredAt),
      ),
    ),
  );
}

// The turn before may still run until the next claim opens the new context.
const notStartedOver = (db: Database) =>
  notExists(
    db
      .select({ one: sql`1` })
      .from(sessions)
      .where(
        and(
          eq(sessions.id, pendingRequests.sessionId),
          isNotNull(sessions.contextRestartRequestedAt),
        ),
      ),
  );

const notDeniedSince = (db: Database, what: SQL | undefined) =>
  notExists(
    db
      .select({ one: sql`1` })
      .from(denied)
      .where(
        and(
          eq(denied.sessionId, pendingRequests.sessionId),
          gt(denied.answerSequence, pendingRequests.answerSequence),
          sql`${denied.answer} ->> 'decision' = 'deny'`,
          what,
        ),
      ),
  );
