import {
  adminRestoreSessionExecutionRequestSchema,
  adminRestoreSessionExecutionResponseSchema,
  adminRevokeSessionExecutionRequestSchema,
  adminRevokeSessionExecutionResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_RECEIPT_ID, EXAMPLE_SESSION_ID } from "../shared.ts";

export const executionRevocationsApi = defineApi({
  adminRevokeSessionExecution: {
    method: "post",
    path: "/v1/workspace/sessions/{id}/execution-revocation",
    params: sessionIdParamsSchema,
    tag: "Owner",
    summary: "Emergency-stop one session, with a reason",
    description:
      "Owners, signed in, on any session of the workspace by its id, whatever its share or private channel: it stops the run and opens nothing of the session. In one step it fences the current worker out, revokes the session's worker tokens and holds the session from running until `POST /v1/workspace/sessions/{id}/execution-restore`; it does not touch the session's owner or any other session. The `reason` is kept in the audit log with who stopped which session, and on the session (`execution_revocation`, `by` `owner`) and its `execution_revoked` event, which names the actor as `admin`; neither says who. Writes a `revoke_execution` receipt, `accepted` until the execution is seen gone. A session already revoked answers 200 with the time it was revoked, a null `receipt_id` and nothing changed. A session of another workspace answers 404. A closed session answers 409 `SESSION_CLOSED`; a session on a legacy pod binding answers 409 `REQUEST_STALE` with `details.reason_code` `legacy_binding`.",
    auth: "session",
    body: adminRevokeSessionExecutionRequestSchema,
    requestExample: { reason: "secret_exposed" },
    success: {
      status: 200,
      schema: adminRevokeSessionExecutionResponseSchema,
      description: "The session is revoked, since `revoked_at`.",
      example: {
        session_id: EXAMPLE_SESSION_ID,
        state: "revoked",
        revoked_at: "2026-11-12T10:30:00Z",
        receipt_id: EXAMPLE_RECEIPT_ID,
        receipt_status: "accepted",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["SESSION_CLOSED", "REQUEST_STALE"] },
    idempotent: false,
  },
  adminRestoreSessionExecution: {
    method: "post",
    path: "/v1/workspace/sessions/{id}/execution-restore",
    params: sessionIdParamsSchema,
    tag: "Owner",
    summary: "Lift the emergency stop of one session, with a reason",
    description:
      "Owners, signed in, as `POST /v1/workspace/sessions/{id}/execution-revocation`. Nothing else is undone: revoked tokens stay revoked and the session keeps the state it reached, for the session's owner to resume or a workspace owner to decide its recovery. The `reason` is kept in the audit log with who lifted it, and in an `execution_restored` event. A session that is not revoked answers `not_revoked` and changes nothing. A stop an earlier release's server command made, or one kept before who stopped it was recorded, is lifted the same way. While the revoked execution has not been seen gone it answers 409 `REQUEST_STALE` with `details.reason_code` `execution_unconfirmed` and its `details.execution_id`.",
    auth: "session",
    body: adminRestoreSessionExecutionRequestSchema,
    requestExample: { reason: "resolved" },
    success: {
      status: 200,
      schema: adminRestoreSessionExecutionResponseSchema,
      description: "The session may run again, or was not revoked.",
      example: { session_id: EXAMPLE_SESSION_ID, state: "restored" },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REQUEST_STALE"] },
    idempotent: false,
  },
});
