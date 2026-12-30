import type {
  ApprovalPlace,
  RegisterPendingRequest,
} from "@werft-ai/contracts";
import {
  type AgentError,
  agentError,
  agentErrorJson,
} from "@werft-ai/contracts/agent-error";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import { turnNoApprover } from "../access-control/index.ts";
import { switchedOff } from "../action/index.ts";
import { mcpConfirmToStore } from "./mcp-egress/mcp-confirm.ts";
import {
  WorkerGatewayError,
  type WorkerGatewayStatus,
} from "./worker-gateway-heartbeat.ts";

/** Asked as a request is registered, before it is put to a person. */
export type RequestJudges = {
  // Where a request the turn is about to register was asked, when no one
  // may answer it there; null when someone may. Absent, every request waits
  // for an answer or its expiry.
  noApprover?: (turn: {
    sessionId: string;
    attemptId: string;
    turnId: string;
  }) => Promise<{ place: ApprovalPlace } | null>;
  // Why a call of the tool would be refused though a person allowed it: its
  // switch is off. Absent, every request is put to a person.
  switchedOff?: (call: {
    sessionId: string;
    attemptId: string;
    tool: string;
  }) => Promise<AgentError | null>;
};

export const requestJudges = (
  switches: Parameters<typeof switchedOff>[0],
  approvers: Parameters<typeof turnNoApprover>[0],
  consoleOrigin: string | null,
): Required<RequestJudges> => ({
  noApprover: (turn) => turnNoApprover(approvers, turn),
  switchedOff: (call) => switchedOff(switches, call, consoleOrigin),
});

/**
 * Not retryable: the worker denies the call at once rather than hold the
 * engine for an answer no one may give.
 */
export const noApproverRefusal = (scheduled = false) =>
  new WorkerGatewayError(
    API_ERROR_DEFINITIONS.NO_APPROVER.status as WorkerGatewayStatus,
    "NO_APPROVER",
    scheduled
      ? "This is a scheduled run and no one is here to answer, so this was not done. Do not try it again: go on without it, and say in your result what you could not send or ask."
      : "No one may answer this request where its session was asked, so it is refused without waiting",
  );

/** What the judges say of one request, as its registration takes it. */
export async function judgedRequest(
  judges: RequestJudges & {
    workspaceMcp?: Parameters<typeof mcpConfirmToStore>[0];
  },
  { sessionId, attemptId }: { sessionId: string; attemptId: string },
  { turn_id: turnId, request }: RegisterPendingRequest,
) {
  const asked = request.kind === "permission" ? request.confirm : undefined;
  const confirm =
    asked === undefined || request.kind !== "permission"
      ? undefined
      : judges.workspaceMcp === undefined
        ? null
        : await mcpConfirmToStore(
            judges.workspaceMcp,
            { sessionId, attemptId },
            { ...request, confirm: asked },
          );
  // The worker gives the call up at once, as for a request no one may answer.
  if (confirm === null) throw noApproverRefusal();
  const noApprover =
    (await judges.noApprover?.({ sessionId, attemptId, turnId })) ?? null;
  const off =
    request.kind === "permission"
      ? ((await judges.switchedOff?.({
          sessionId,
          attemptId,
          tool: request.tool,
        })) ?? null)
      : null;
  return {
    judged: {
      ...(confirm === undefined ? {} : { confirm }),
      ...(noApprover === null ? {} : { noApprover }),
      ...(off === null ? {} : { switchedOff: true as const }),
    },
    /** The worker hands the model this message, so it is not retryable. */
    refusedAsOff: () =>
      new WorkerGatewayError(
        API_ERROR_DEFINITIONS.GITHUB_REFUSED.status as WorkerGatewayStatus,
        "GITHUB_REFUSED",
        agentErrorJson(off ?? agentError("FEATURE_OFF")),
      ),
  };
}
