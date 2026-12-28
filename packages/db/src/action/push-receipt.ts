import { randomUUID } from "node:crypto";
import {
  type PushReceiptResult,
  parseRequestId,
  type SessionPushFoundReason,
} from "@werft-ai/contracts";
import { pushRefusalError, type SessionPushRecord } from "@werft-ai/platform";
import { routineOfTurn } from "../github/index.ts";
import type { Database } from "../queries.ts";
import { insertRequestReceipt } from "../sessions/index.ts";

const SAID_BY_PERSON: SessionPushFoundReason = "said_by_person";

/**
 * The `push` receipt of one ref of a session's own `git push`. It names no
 * push request, since there was none, and the App as who GitHub saw. The turn
 * is null for a push an earlier version made.
 */
export async function insertPushReceipt(
  db: Database,
  push: Omit<SessionPushRecord, "id" | "unknown" | "turnId" | "outcome"> & {
    turnId: string | null;
    outcome:
      | Exclude<SessionPushRecord["outcome"], { state: "pushed" }>
      // The address is not known where the end is learned later.
      | (Omit<
          Extract<SessionPushRecord["outcome"], { state: "pushed" }>,
          "remoteUrl"
        > & { remoteUrl?: string });
  },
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
      ...(push.reason === SAID_BY_PERSON ? { said_by_person: true } : {}),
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
      ...(failure?.files === undefined ? {} : { files: failure.files }),
      ...(turnId === null
        ? {}
        : await routineOfTurn(db, {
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
