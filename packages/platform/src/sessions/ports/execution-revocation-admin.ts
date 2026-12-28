/**
 * `not_found`: no such session in the workspace. `closed`: nothing runs on
 * it and nothing reopens it. `unsupported`: a legacy pod binding with no kill
 * path. A revocation is `accepted` until its execution is observed gone.
 */
export type ExecutionRevocation =
  | {
      outcome: "revoked";
      revokedAt: Date;
      receiptId: string;
      receiptStatus: "accepted" | "succeeded";
    }
  | { outcome: "already_revoked"; revokedAt: Date }
  | { outcome: "not_found" }
  | { outcome: "closed" }
  | { outcome: "unsupported" };

/**
 * `operator_revoked`: the server's operator revoked it (or it was revoked before
 * who did was kept), and only the operator lifts that. `execution_unconfirmed`:
 * the revoked execution has not been observed gone.
 */
export type ExecutionRestore =
  | { outcome: "restored" }
  | { outcome: "not_revoked" }
  | { outcome: "not_found" }
  | { outcome: "operator_revoked" }
  | { outcome: "execution_unconfirmed"; executionId: string };

export type ExecutionRevocationInput = {
  workspaceId: string;
  sessionId: string;
  reason: string;
  now: Date;
};

export interface ExecutionRevocationAdminStore {
  /** The operator's revocation, for a session of the workspace only. */
  revoke(input: ExecutionRevocationInput): Promise<ExecutionRevocation>;
  /** Lifts it, once the revoked execution is gone. */
  restore(input: ExecutionRevocationInput): Promise<ExecutionRestore>;
}
