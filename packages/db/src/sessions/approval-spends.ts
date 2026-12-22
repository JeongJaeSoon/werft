import { permissionModeOf, specSourceSchema } from "@werft-ai/contracts";
import { type CallApproval, permissionEffect } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import {
  readPermissionSources,
  requestPlace,
  turnPlace,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  approvalSpends,
  pendingRequests,
  permissionGrants,
  sessions,
  turns,
} from "../schema.ts";
import { sessionAllowCovers } from "./request-places.ts";
import { turnCallerRefusal } from "./turn-caller-limit.ts";

/**
 * What lets the built-in GitHub server run a call a person must approve,
 * read from the server's own records only. A session whose engine runs in
 * auto mode needs none. Otherwise nothing runs once the running turn's
 * requester is denied submits. A one-time allow of the running turn of this
 * attempt, for this very call, is spent on it; failing that, the allows kept
 * for the session that cover the running turn are handed back to be judged
 * again on who gave them. A session with no spec on record needs one.
 */
export async function spendCallApproval(
  db: Database,
  input: {
    sessionId: string;
    attemptId: string;
    tool: string;
    inputHash: string;
  },
): Promise<CallApproval> {
  const [session] = await db
    .select({
      ownerId: sessions.ownerId,
      workspaceId: sessions.workspaceId,
      specSource: sessions.specSource,
    })
    .from(sessions)
    .where(eq(sessions.id, input.sessionId))
    .limit(1);
  if (session === undefined) return { kind: "none" };
  const spec = specSourceSchema.safeParse(session.specSource);
  if (spec.success && permissionModeOf(spec.data) === "auto") {
    return { kind: "not_needed" };
  }
  const [turn] = await db
    .select({
      sequence: turns.sequence,
      kind: turns.requesterKind,
      userId: turns.requesterId,
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, input.sessionId),
        eq(turns.attemptId, input.attemptId),
        eq(turns.status, "running"),
      ),
    )
    .limit(1);
  if (turn === undefined) return { kind: "none" };
  const turnId = String(turn.sequence);
  // An explicit denial of the requester's submits wins at once, ahead of the
  // interrupt it starts reaching the worker.
  if (
    session.workspaceId !== null &&
    turn.kind === "user" &&
    turn.userId !== null &&
    permissionEffect(
      "session.submit",
      await readPermissionSources(db, session.workspaceId, turn.userId),
    ) === "deny"
  ) {
    return { kind: "none" };
  }
  const allowed = and(
    eq(pendingRequests.sessionId, input.sessionId),
    eq(pendingRequests.tool, input.tool),
    sql`(${pendingRequests.answer} ->> 'decision') = 'allow'`,
  );
  const once = await db
    .select({ requestId: pendingRequests.requestId })
    .from(pendingRequests)
    .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
    .where(
      and(
        allowed,
        eq(pendingRequests.attemptId, input.attemptId),
        eq(pendingRequests.inputHash, input.inputHash),
        // An allow given before the column allows nothing.
        sql`${pendingRequests.allowSubject} IS NOT NULL`,
        eq(turns.status, "running"),
      ),
    );
  for (const row of once) {
    // The insert is the spend: of two calls on one allow, one runs.
    const [spent] = await db
      .insert(approvalSpends)
      .values({ requestId: row.requestId, sessionId: input.sessionId })
      .onConflictDoNothing()
      .returning({ requestId: approvalSpends.requestId });
    if (spent !== undefined) return { kind: "spent" };
  }
  const asked = await turnPlace(
    db,
    async () => [],
    input.sessionId,
    input.attemptId,
    turnId,
  );
  // As judgeAllow: a caller limit that now refuses the turn's requester
  // refuses the call, whoever allowed it.
  if (
    (await turnCallerRefusal(
      db,
      input.sessionId,
      turnId,
      asked?.requesterUserId ?? null,
    )) !== null
  ) {
    return { kind: "none" };
  }
  const kept = await db
    .select({
      requestId: pendingRequests.requestId,
      subject: pendingRequests.sessionAllowSubject,
      settled: pendingRequests.settledOutcome,
      parkedAt: pendingRequests.parkedAt,
      parkedGrant: permissionGrants.requestId,
      grantConsumedAt: permissionGrants.consumedAt,
    })
    .from(pendingRequests)
    .leftJoin(
      permissionGrants,
      eq(permissionGrants.requestId, pendingRequests.requestId),
    )
    .where(
      // Set only on an allow kept for the session.
      and(allowed, sql`${pendingRequests.sessionAllowSubject} IS NOT NULL`),
    );
  const allows: { requestId: string; subject: unknown }[] = [];
  for (const row of kept) {
    // As sessionAllowAtomic judges a kept allow: one the run never took, or
    // a parked one whose call is not yet on record as spent, covers nothing.
    if (
      (row.settled !== null && row.settled !== "answered") ||
      !(
        (row.parkedAt === null && row.parkedGrant === null) ||
        row.grantConsumedAt !== null
      )
    ) {
      continue;
    }
    const granted = await requestPlace(
      db,
      async () => [],
      session.ownerId,
      input.sessionId,
      row.requestId,
    );
    if (sessionAllowCovers(granted, asked)) {
      allows.push({ requestId: row.requestId, subject: row.subject });
    }
  }
  return allows.length === 0
    ? { kind: "none" }
    : { kind: "kept", allows, ownerScope: session.ownerId };
}
