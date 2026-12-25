import { randomUUID } from "node:crypto";
import {
  type PushReceiptResult,
  parseRequestId,
  sessionPushStateSchema,
} from "@werft-ai/contracts";
import {
  pushRefusalError,
  type SessionPushRecord,
  type SessionPushRecords,
} from "@werft-ai/platform";
import { and, desc, eq, sql } from "drizzle-orm";
import { routineOfTurn } from "../github/index.ts";
import type { Database } from "../queries.ts";
import { sessionPushes } from "../schema.ts";
import { insertRequestReceipt } from "../sessions/index.ts";

const LISTED_AT_MOST = 200;

/** What a session's own `git push` leaves: a row a ref and its receipt. */
export function createPostgresSessionPushes(db: Database): SessionPushRecords {
  return {
    async begin({ command, previousCommit, ...push }) {
      const id = randomUUID();
      await db.insert(sessionPushes).values({
        id,
        ownerId: push.ownerId,
        sessionId: push.sessionId,
        turnSequence: Number(push.turnId),
        requestId: push.requestId,
        actor: push.actor,
        repositoryId: push.repositoryId,
        ref: command.ref,
        previousCommit,
        commit: command.commit,
      });
      return id;
    },
    end: (push) =>
      db.transaction(async (tx) => {
        await insertPushReceipt(tx, push);
        if (push.id === null || push.unknown) return;
        await tx
          .update(sessionPushes)
          .set({
            state: push.outcome.state === "pushed" ? "pushed" : "refused",
            reason: push.reason,
            endedAt: sql`now()`,
          })
          .where(eq(sessionPushes.id, push.id));
      }),
    async list(ownerId, sessionId) {
      const rows = await db
        .select()
        .from(sessionPushes)
        .where(
          and(
            eq(sessionPushes.ownerId, ownerId),
            eq(sessionPushes.sessionId, sessionId),
          ),
        )
        .orderBy(desc(sessionPushes.sentAt), desc(sessionPushes.id))
        .limit(LISTED_AT_MOST);
      return rows.map((row) => ({
        id: row.id,
        session_id: row.sessionId,
        turn_id: row.turnSequence === null ? null : String(row.turnSequence),
        repository_id: row.repositoryId,
        ref: row.ref,
        previous_commit: row.previousCommit,
        commit: row.commit,
        state: sessionPushStateSchema.parse(row.state),
        reason: row.reason,
        sent_at: row.sentAt.toISOString(),
      }));
    },
  };
}

/**
 * The `push` receipt of one ref of a session's own `git push`. It names no
 * push request, since there was none, and the App as who GitHub saw.
 */
async function insertPushReceipt(
  db: Database,
  push: SessionPushRecord,
): Promise<void> {
  const { sessionId, turnId, requestId, actor, command, outcome } = push;
  const failure = outcome.state === "failed" ? outcome : null;
  const approval = push.policyApproval;
  await insertRequestReceipt(db, {
    id: randomUUID(),
    ownerId: push.ownerId,
    operation: "push",
    targetRef: {
      session_id: sessionId,
      turn_id: turnId,
      request_id: requestId,
    },
    status: failure === null ? "succeeded" : "failed",
    result: {
      push_request_id: null,
      action: null,
      verdict: failure === null ? "allow" : "refuse",
      refusal: failure?.refusal ?? null,
      repository_id: push.repositoryId,
      checkpoint_revision: null,
      git_commit: command?.commit ?? null,
      target_branch: command?.ref.replace(/^refs\/heads\//, "") ?? null,
      identity: "github_app",
      remote_url: outcome.remoteUrl ?? null,
      remote_ref: outcome.remoteRef ?? null,
      previous_commit:
        outcome.state === "pushed" ? outcome.previousCommit : null,
      approved_by:
        approval === null
          ? null
          : {
              kind: "policy",
              agent_release_id: approval.releaseId,
              policy_source: approval.source,
              agent_settings_revision: approval.settingsRevision,
            },
      reason_code: failure?.reasonCode ?? null,
      ...(failure?.mismatches === undefined
        ? {}
        : { mismatches: failure.mismatches }),
      ...(failure?.files === undefined ? {} : { files: failure.files }),
      ...(await routineOfTurn(db, {
        sessionId,
        agentId: actor.agent_id,
        turn: { sequence: Number(turnId) },
      })),
      ...push.policyFields,
    } satisfies PushReceiptResult,
    error: failure && {
      code: pushRefusalError(failure.refusal, failure.reasonCode).code,
      message: push.reason,
    },
    actor,
    requestId: parseRequestId(requestId),
  });
}
