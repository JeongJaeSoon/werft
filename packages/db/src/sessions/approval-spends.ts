import {
  authorizationSubjectSchema,
  permissionModeOf,
  specSourceSchema,
} from "@werft-ai/contracts";
import { type CallApproval, permissionEffect } from "@werft-ai/platform";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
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
import { allowRunsOwnCall, sessionAllowLasts } from "./session-allow-scope.ts";
import { turnCallerRefusal } from "./turn-caller-limit.ts";
import { rememberedOffer } from "./unspent-grants.ts";

/** The person an allow was given by; null for one that names none. */
export function allowGiverOf(subject: unknown): string | null {
  const read = authorizationSubjectSchema.safeParse(subject);
  if (!read.success) return null;
  const { actor_user_id, principal } = read.data;
  return actor_user_id ?? (principal?.kind === "user" ? principal.id : null);
}

/**
 * What lets a built-in server run a call a person must approve, read from the
 * server's own records only. A session whose engine runs in auto mode needs
 * none, but for a tool the engine asks about there too. Otherwise nothing runs
 * once the running turn's requester is denied submits. A one-time allow of the
 * running turn of this attempt, or one a parked turn's grant carried to it, for
 * this very call and given on a card that showed it, is spent on it and handed
 * back to be judged again on who gave it; failing that, the allows kept for the
 * session that cover the running turn are. A session whose spec cannot be read
 * needs an approval.
 */
export async function spendCallApproval(
  db: Database,
  input: {
    sessionId: string;
    attemptId: string;
    tool: string;
    inputHash: string;
    shownHash: string | null;
    /** The engine asks a person about this tool in auto mode too. */
    askedInAuto?: true;
    /** The only one-time allows that count; unset, any for the call. */
    requestIds?: readonly string[];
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
  if (
    input.askedInAuto !== true &&
    spec.success &&
    permissionModeOf(spec.data) === "auto"
  ) {
    return { kind: "not_needed" };
  }
  const [turn] = await db
    .select({
      id: turns.id,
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
  const asked = await turnPlace(
    db,
    async () => [],
    input.sessionId,
    input.attemptId,
    turnId,
  );
  // As judgeAllow: a caller limit that now refuses the turn's requester
  // refuses the call, whoever allowed it.
  const callerLimited = async () =>
    (await turnCallerRefusal(
      db,
      input.sessionId,
      turnId,
      asked?.requesterUserId ?? null,
    )) !== null;
  // Asked on this attempt's own running turn, or parked and then carried on
  // by it: a person who answers after the park starts a new turn and attempt,
  // and the allow is the new turn's grant. The grant's consumed_at is not
  // read: the worker may report it before the call arrives, and the spend
  // below is what keeps the allow single-use.
  const carried = and(
    eq(permissionGrants.turnId, turn.id),
    eq(permissionGrants.attemptId, input.attemptId),
  );
  const once = await db
    .select({
      requestId: pendingRequests.requestId,
      subject: pendingRequests.allowSubject,
      payload: pendingRequests.payload,
      carried: sql<boolean>`COALESCE(${carried}, false)`,
    })
    .from(pendingRequests)
    .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
    .leftJoin(
      permissionGrants,
      eq(permissionGrants.requestId, pendingRequests.requestId),
    )
    .where(
      and(
        allowed,
        eq(pendingRequests.inputHash, input.inputHash),
        input.requestIds &&
          inArray(pendingRequests.requestId, [...input.requestIds]),
        // An allow given before the column allows nothing.
        sql`${pendingRequests.allowSubject} IS NOT NULL`,
        allowRunsOwnCall(db),
        or(
          and(
            eq(pendingRequests.attemptId, input.attemptId),
            eq(turns.status, "running"),
          ),
          carried,
        ),
      ),
    )
    // The newest first: an older one may have been withheld from the worker
    // because its giver no longer stands, and is still unspent.
    .orderBy(desc(pendingRequests.answeredAt));
  let unconfirmed = false;
  for (const row of once) {
    const card = row.payload as { tool?: string; input?: unknown };
    if (
      approvalInputHash(card.tool ?? "", card.input ?? null) !== input.shownHash
    ) {
      unconfirmed = true;
      continue;
    }
    if (row.carried && (await callerLimited())) return { kind: "none" };
    // The insert is the spend: of two calls on one allow, one runs.
    const [spent] = await db
      .insert(approvalSpends)
      .values({ requestId: row.requestId, sessionId: input.sessionId })
      .onConflictDoNothing()
      .returning({ requestId: approvalSpends.requestId });
    if (spent !== undefined) {
      return {
        kind: "spent",
        ownerScope: session.ownerId,
        allow: { requestId: row.requestId, subject: row.subject },
      };
    }
  }
  if (await callerLimited()) return { kind: "none" };
  const kept = await db
    .select({
      requestId: pendingRequests.requestId,
      subject: pendingRequests.sessionAllowSubject,
      payload: pendingRequests.payload,
      answer: pendingRequests.answer,
    })
    .from(pendingRequests)
    .leftJoin(
      permissionGrants,
      eq(permissionGrants.requestId, pendingRequests.requestId),
    )
    .where(
      and(
        allowed,
        // Set only on an allow kept for the session.
        sql`${pendingRequests.sessionAllowSubject} IS NOT NULL`,
        sql`${pendingRequests.payload} ->> 'tool' = ${input.tool}`,
        sessionAllowLasts(db, input),
      ),
    );
  const allows: { requestId: string; subject: unknown }[] = [];
  for (const row of kept) {
    // Its card offered to keep allowing the whole tool, not a part of it.
    const wholeTool = rememberedOffer(row.payload, row.answer)?.some(
      (rule) =>
        rule.tool_name === input.tool && rule.rule_content === undefined,
    );
    if (!wholeTool) continue;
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
    ? { kind: unconfirmed ? "unconfirmed" : "none" }
    : { kind: "kept", allows, ownerScope: session.ownerId };
}
