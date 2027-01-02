import {
  type ApprovalPlace,
  CONFIRMED_WEB_READ_REQUEST_TOOL,
  type RegisterPendingRequest,
} from "@werft-ai/contracts";
import {
  type AgentError,
  agentError,
  agentErrorJson,
} from "@werft-ai/contracts/agent-error";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import { turnNoApprover } from "../access-control/index.ts";
import { switchedOff } from "../action/index.ts";
import { pageUnread } from "../extensions/index.ts";
import { UNATTENDED_REFUSAL } from "../sessions/index.ts";
import { askedMcpAccount } from "./mcp-egress/asked-account.ts";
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
    kind: RegisterPendingRequest["request"]["kind"];
  }) => Promise<{ place: ApprovalPlace; unattended?: true } | null>;
  // Why a call of the tool would be refused though a person allowed it: its
  // switch is off. Absent, every request is put to a person.
  switchedOff?: (call: {
    sessionId: string;
    attemptId: string;
    tool: string;
  }) => Promise<AgentError | null>;
  // Why the assistant's person is not asked to allow a web address; null when
  // they are. Absent, none of these requests is put to a person.
  webReadNotAsked?: (
    call: { sessionId: string; attemptId: string },
    address: string,
  ) => Promise<Parameters<typeof pageUnread>[0] | null>;
};

export const requestJudges = (
  switches: Parameters<typeof switchedOff>[0],
  approvers: Parameters<typeof turnNoApprover>[0],
  consoleOrigin: string | null,
  webReadNotAsked: NonNullable<RequestJudges["webReadNotAsked"]>,
): Required<RequestJudges> => ({
  webReadNotAsked,
  noApprover: (turn) => turnNoApprover(approvers, turn),
  switchedOff: (call) => switchedOff(switches, call, consoleOrigin),
});

/**
 * Not retryable: the worker denies the call at once rather than hold the
 * engine for an answer no one may give.
 */
export const noApproverRefusal = (judged?: {
  unattended?: true;
  scheduled?: true;
  onGitHub?: true;
}) =>
  new WorkerGatewayError(
    API_ERROR_DEFINITIONS.NO_APPROVER.status as WorkerGatewayStatus,
    "NO_APPROVER",
    noApproverWords(judged),
  );

function noApproverWords(
  judged: Parameters<typeof noApproverRefusal>[0],
): string {
  if (judged?.scheduled === true) {
    return "This is a scheduled run and no one is here to answer, so this was not done. Do not try it again: go on without it, and say in your result what you could not send, read or ask.";
  }
  if (judged?.onGitHub === true) {
    return "A comment on GitHub asked for this turn, and nobody can answer a question or an approval there, so this was not done. Do not try it again: go on without it, and say with answer_comment, the only way your words get there, what was not done and why, or what you have to know.";
  }
  return judged?.unattended === true
    ? UNATTENDED_REFUSAL
    : "No one may answer this request where its session was asked, so it is refused without waiting";
}

/** Throws for a web address the person is not to be asked about. */
async function refuseUnreadable(
  judges: RequestJudges,
  call: { sessionId: string; attemptId: string },
  request: RegisterPendingRequest["request"],
): Promise<void> {
  if (
    request.kind !== "permission" ||
    request.tool !== CONFIRMED_WEB_READ_REQUEST_TOOL
  ) {
    return;
  }
  const { address } = (request.input ?? {}) as { address?: unknown };
  const unread =
    typeof address !== "string"
      ? ({ outcome: "refused", why: "no_address" } as const)
      : judges.webReadNotAsked === undefined
        ? ({ outcome: "unavailable" } as const)
        : await judges.webReadNotAsked(call, address);
  if (unread === null) return;
  // As `refusedAsOff`: the model is handed this message.
  throw new WorkerGatewayError(
    API_ERROR_DEFINITIONS.BAD_REQUEST.status as WorkerGatewayStatus,
    "BAD_REQUEST",
    agentErrorJson(pageUnread(unread)),
  );
}

/** What the judges say of one request, as its registration takes it. */
export async function judgedRequest(
  judges: RequestJudges & {
    workspaceMcp?: Parameters<typeof mcpConfirmToStore>[0];
  },
  { sessionId, attemptId }: { sessionId: string; attemptId: string },
  { turn_id: turnId, request }: RegisterPendingRequest,
) {
  await refuseUnreadable(judges, { sessionId, attemptId }, request);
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
    (await judges.noApprover?.({
      sessionId,
      attemptId,
      turnId,
      kind: request.kind,
    })) ?? null;
  const off =
    request.kind === "permission"
      ? ((await judges.switchedOff?.({
          sessionId,
          attemptId,
          tool: request.tool,
        })) ?? null)
      : null;
  const account =
    request.kind === "permission" && judges.workspaceMcp !== undefined
      ? await askedMcpAccount(
          judges.workspaceMcp,
          { sessionId, attemptId },
          request.tool,
        )
      : undefined;
  return {
    judged: {
      ...(confirm === undefined ? {} : { confirm }),
      ...(account === undefined ? {} : { account }),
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
