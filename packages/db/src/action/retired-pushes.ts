import { randomUUID } from "node:crypto";
import {
  type PushReceiptResult,
  type ReceiptActor,
  type SessionPushState,
  type SessionPushUpdateReason,
  WAITING_PUSH_INTENT_STATUSES,
} from "@werft-ai/contracts";
import type {
  RetiredPushStore,
  RetiredSend,
  RetiredSendFound,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, ne, or, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  pushIntents,
  pushRequests,
  sessionPushes,
  sessions,
  turns,
} from "../schema.ts";
import { insertSystemReceipt } from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { savePullRequest } from "./pull-requests.ts";

type RequestRow = typeof pushRequests.$inferSelect;

/** Copied in parts, so that no session is held for long. */
const COPIED_AT_ONCE = 500;
/** Asks of GitHub about one send before it is left as not known. */
const ASKS_AT_MOST = 10;

const NOT_SENT =
  "The server was updated before this push was sent, so it was not sent. The session pushes again with git push";
const NOT_KNOWN =
  "The server was updated while this push was sent, and GitHub did not say whether it got there";

const gone = (
  lease:
    | typeof pushRequests.leaseExpiresAt
    | typeof pushRequests.prLeaseExpiresAt,
) => sql`(${lease} IS NULL OR ${lease} < now())`;

const lockSession = (tx: Database, sessionId: string) =>
  tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .for("update");

/** Puts a push on the session's record under the id it had. */
async function putOnRecord(
  tx: Database,
  push: {
    id: string;
    ownerId: string;
    sessionId: string;
    turnSequence: number | null;
    actor: unknown;
    repositoryId: string;
    targetBranch: string;
    commit: string | null;
    state: SessionPushState;
    reason: SessionPushUpdateReason | null;
  },
): Promise<void> {
  const { targetBranch, ...values } = push;
  await tx
    .insert(sessionPushes)
    .values({
      ...values,
      requestId: push.id,
      ref: `refs/heads/${targetBranch}`,
      endedAt: push.state === "sent" ? null : sql`now()`,
    })
    .onConflictDoNothing();
}

async function sequenceOfRequest(
  tx: Database,
  requestId: string,
): Promise<number | null> {
  const [turn] = await tx
    .select({ sequence: turns.sequence })
    .from(pushIntents)
    .innerJoin(turns, eq(turns.id, pushIntents.turnId))
    .where(eq(pushIntents.pushRequestId, requestId))
    .limit(1);
  return turn?.sequence ?? null;
}

const recordOf = async (tx: Database, row: RequestRow) => ({
  id: row.id,
  ownerId: row.ownerId,
  sessionId: row.sessionId,
  turnSequence: await sequenceOfRequest(tx, row.id),
  actor: row.requestedBy,
  repositoryId: row.repositoryId,
  targetBranch: row.targetBranch,
  commit: row.gitCommit,
});

/** Ends a request that is not known to be sent, on the old row and with its receipt. */
async function endUnpushed(
  tx: Database,
  row: RequestRow,
  message: string,
): Promise<void> {
  const undecided = row.state === "requested";
  const refusal = undecided ? "push_approval_removed" : "push_failed";
  const receiptId = randomUUID();
  await insertSystemReceipt(tx, {
    id: receiptId,
    ownerId: row.ownerId,
    requestId: null,
    operation: undecided ? "resolve_push" : "push",
    targetRef: {
      session_id: row.sessionId,
      turn_id: null,
      request_id: row.id,
    },
    status: "failed",
    result: {
      push_request_id: row.id,
      action: null,
      verdict: "refuse",
      refusal,
      repository_id: row.repositoryId,
      checkpoint_revision: row.checkpointRevision,
      git_commit: row.gitCommit,
      target_branch: row.targetBranch,
    } satisfies PushReceiptResult,
    error: { code: "BACKEND_UNAVAILABLE", message },
  });
  await tx
    .update(pushRequests)
    .set({
      ...(undecided
        ? {
            state: "rejected",
            decidedAt: sql`now()`,
            decidedBy: row.requestedBy,
            decisionReason: refusal,
            decisionReceiptId: receiptId,
          }
        : { state: "failed", pushReceiptId: receiptId }),
      finishedAt: sql`now()`,
      leaseExpiresAt: null,
      pushError: { refusal, reason: "server_updated", message },
    })
    .where(eq(pushRequests.id, row.id));
}

/** Ends what of a session waits to be sent; the caller holds its row. */
async function endWaitingOf(tx: Database, sessionId: string): Promise<number> {
  const intents = await tx
    .update(pushIntents)
    .set({
      status: "cancelled",
      // The nearest of the codes the column takes; the record says why.
      refusalCode: "turn_finalized_without_pin",
      claimToken: null,
      leaseExpiresAt: null,
      settledAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(pushIntents.sessionId, sessionId),
        inArray(pushIntents.status, [...WAITING_PUSH_INTENT_STATUSES]),
      ),
    )
    .returning();
  for (const intent of intents) {
    const [turn] = await tx
      .select({ sequence: turns.sequence })
      .from(turns)
      .where(eq(turns.id, intent.turnId));
    await putOnRecord(tx, {
      id: intent.id,
      ownerId: intent.ownerId,
      sessionId,
      turnSequence: turn?.sequence ?? null,
      actor: intent.actor,
      repositoryId: intent.repositoryId,
      targetBranch: intent.targetBranch,
      commit: null,
      state: "refused",
      reason: "server_updated",
    });
  }
  const requests = await tx
    .select()
    .from(pushRequests)
    .where(and(eq(pushRequests.sessionId, sessionId), waitingRequest))
    .orderBy(asc(pushRequests.createdAt))
    .for("update");
  for (const row of requests) {
    if (row.state === "pushed") {
      await cancelPullRequest(tx, row);
    } else {
      await endUnpushed(tx, row, NOT_SENT);
    }
    await putOnRecord(tx, {
      ...(await recordOf(tx, row)),
      ...(row.state === "pushed"
        ? { state: "pushed", reason: "pull_request_not_opened" }
        : { state: "refused", reason: "server_updated" }),
    });
  }
  return intents.length + requests.length;
}

const waitingRequest = or(
  inArray(pushRequests.state, ["requested", "approved"]),
  and(eq(pushRequests.state, "pushed"), eq(pushRequests.prState, "due")),
);

const cancelPullRequest = (
  tx: Database,
  row: Pick<RequestRow, "id">,
  as: "cancelled" | "uncertain" = "cancelled",
) =>
  tx
    .update(pushRequests)
    .set({
      prState: as,
      prError: "server_updated",
      prEndedAt: sql`now()`,
      prNextAttemptAt: null,
      prClaimToken: null,
      prLeaseExpiresAt: null,
    })
    .where(eq(pushRequests.id, row.id));

/** Copies pushes that ended on GitHub and are not on record yet. */
async function copyPushed(db: Database): Promise<number> {
  const copied = rowsOf(
    await db.execute(sql`
      INSERT INTO session_pushes (id, owner_id, session_id, turn_sequence,
        request_id, actor, repository_id, ref, previous_commit, commit, state,
        sent_at, ended_at)
      SELECT p.id, p.owner_id, p.session_id,
        (SELECT t.sequence FROM push_intents i JOIN turns t ON t.id = i.turn_id
          WHERE i.push_request_id = p.id LIMIT 1),
        p.id::text, p.requested_by, p.repository_id,
        'refs/heads/' || p.target_branch, r.result ->> 'previous_commit',
        p.git_commit, 'pushed', coalesce(p.finished_at, p.created_at),
        coalesce(p.finished_at, p.created_at)
      FROM push_requests p
      LEFT JOIN receipts r ON r.id = p.push_receipt_id
      WHERE p.state = 'pushed'
        AND (p.pr_state IS NULL OR p.pr_state NOT IN ('due', 'opening'))
        AND NOT EXISTS (SELECT 1 FROM session_pushes s WHERE s.id = p.id)
      ORDER BY p.session_id
      LIMIT ${COPIED_AT_ONCE}
      ON CONFLICT DO NOTHING
      RETURNING id`),
  );
  return copied.length;
}

/**
 * Whether the branch still holds an earlier push of the session: then this
 * one did not get there. Any other commit says nothing, as someone may have
 * built on it.
 */
async function sentBefore(
  tx: Database,
  row: RequestRow,
  head: string,
): Promise<boolean> {
  const [earlier] = await tx
    .select({ id: pushRequests.id })
    .from(pushRequests)
    .where(
      and(
        eq(pushRequests.sessionId, row.sessionId),
        eq(pushRequests.repositoryId, row.repositoryId),
        eq(pushRequests.targetBranch, row.targetBranch),
        eq(pushRequests.gitCommit, head),
        eq(pushRequests.state, "pushed"),
        ne(pushRequests.id, row.id),
      ),
    )
    .limit(1);
  return earlier !== undefined;
}

export function createPostgresRetiredPushes(db: Database): RetiredPushStore {
  return {
    async endWaiting() {
      const waiting = rowsOf<{ session_id: string }>(
        await db.execute(sql`
          SELECT session_id FROM push_intents
          WHERE status IN (${sqlLiterals(WAITING_PUSH_INTENT_STATUSES)})
          UNION
          SELECT session_id FROM push_requests WHERE ${waitingRequest}`),
      );
      let ended = 0;
      for (const { session_id: sessionId } of waiting) {
        ended += await db.transaction(async (tx) => {
          await lockSession(tx, sessionId);
          return endWaitingOf(tx, sessionId);
        });
      }
      for (;;) {
        const copied = await copyPushed(db);
        ended += copied;
        if (copied < COPIED_AT_ONCE) return ended;
      }
    },

    claimSend(leaseMs) {
      return db.transaction(async (tx): Promise<RetiredSend | null> => {
        const [row] = await tx
          .select()
          .from(pushRequests)
          .where(
            or(
              and(
                eq(pushRequests.state, "pushing"),
                gone(pushRequests.leaseExpiresAt),
              ),
              and(
                eq(pushRequests.state, "pushed"),
                eq(pushRequests.prState, "opening"),
                gone(pushRequests.prLeaseExpiresAt),
              ),
            ),
          )
          .orderBy(asc(pushRequests.createdAt))
          .limit(1)
          .for("update", { skipLocked: true });
        if (row === undefined) return null;
        const until = sql`now() + make_interval(secs => ${leaseMs / 1000})`;
        const pushing = row.state === "pushing";
        const attempt = (pushing ? row.pushAttempts : row.prAttempts) + 1;
        await tx
          .update(pushRequests)
          .set(
            pushing
              ? { pushAttempts: attempt, leaseExpiresAt: until }
              : {
                  prAttempts: attempt,
                  prClaimToken: randomUUID(),
                  prLeaseExpiresAt: until,
                },
          )
          .where(eq(pushRequests.id, row.id));
        return {
          id: row.id,
          ownerId: row.ownerId,
          sessionId: row.sessionId,
          repositoryId: row.repositoryId,
          branch: row.targetBranch,
          commit: row.gitCommit,
          of: pushing ? "push" : "pull_request",
          attempt,
        };
      });
    },

    endSend: (send, found) =>
      db.transaction(async (tx) => {
        await lockSession(tx, send.sessionId);
        const [row] = await tx
          .select()
          .from(pushRequests)
          .where(
            and(
              eq(pushRequests.id, send.id),
              send.of === "push"
                ? and(
                    eq(pushRequests.state, "pushing"),
                    eq(pushRequests.pushAttempts, send.attempt),
                  )
                : and(
                    eq(pushRequests.prState, "opening"),
                    eq(pushRequests.prAttempts, send.attempt),
                  ),
            ),
          )
          .for("update");
        if (row === undefined) return;
        // Asked again once the lease runs out.
        if (found.of === "unknown" && send.attempt < ASKS_AT_MOST) return;
        await putOnRecord(tx, {
          ...(await recordOf(tx, row)),
          ...(send.of === "push"
            ? await endPush(tx, row, found)
            : await endPullRequest(tx, row, found)),
        });
      }),
  };
}

type Ended = {
  state: SessionPushState;
  reason: SessionPushUpdateReason | null;
};

async function endPush(
  tx: Database,
  row: RequestRow,
  found: RetiredSendFound,
): Promise<Ended> {
  const head = found.of === "push" ? found.head : undefined;
  if (head === row.gitCommit) {
    await tx
      .update(pushRequests)
      .set({ state: "pushed", finishedAt: sql`now()`, leaseExpiresAt: null })
      .where(eq(pushRequests.id, row.id));
    if (row.pullRequestIntent === null)
      return { state: "pushed", reason: null };
    await cancelPullRequest(tx, row);
    return { state: "pushed", reason: "pull_request_not_opened" };
  }
  const notSent = head === null || (head && (await sentBefore(tx, row, head)));
  await endUnpushed(tx, row, notSent ? NOT_SENT : NOT_KNOWN);
  return notSent
    ? { state: "refused", reason: "server_updated" }
    : { state: "sent", reason: null };
}

async function endPullRequest(
  tx: Database,
  row: RequestRow,
  found: RetiredSendFound,
): Promise<Ended> {
  const opened = found.of === "pull_request" ? found.pullRequest : null;
  if (opened === null) {
    const unknown = found.of === "unknown";
    await cancelPullRequest(tx, row, unknown ? "uncertain" : "cancelled");
    return {
      state: "pushed",
      reason: unknown ? "pull_request_unknown" : "pull_request_not_opened",
    };
  }
  await savePullRequest(tx, {
    ownerId: row.ownerId,
    sessionId: row.sessionId,
    actor: row.requestedBy as ReceiptActor,
    repositoryId: row.repositoryId,
    ...opened,
    title: null,
    head: row.targetBranch,
    created: false,
  });
  await tx
    .update(pushRequests)
    .set({
      prState: "opened",
      prError: null,
      prVerifiedNumber: opened.number,
      prClaimToken: null,
      prLeaseExpiresAt: null,
    })
    .where(eq(pushRequests.id, row.id));
  return { state: "pushed", reason: null };
}
