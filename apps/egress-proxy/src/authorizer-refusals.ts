import {
  type AgentError,
  agentError,
  readAgentError,
} from "@werft-ai/contracts/agent-error";
import {
  BUDGET_EXCEEDED,
  NOT_DECIDED,
  PACKAGES_OFF,
  PACKAGES_OFF_REASONS,
  PROXY_TOKEN_REFUSED,
  TOOL_INPUT_REQUIRED,
  TURN_STOPPED,
} from "./credential-constants.ts";
import { type Said, saidOf } from "./credential-told.ts";
import type { ProxyLogger } from "./logger.ts";
import { MCP_SESSION_MOVED } from "./mcp-session-account.ts";
import {
  authorizerFault,
  hasReasonCode,
  PROVIDER_REQUEST_TOO_LARGE,
  RECEIPT_ID,
  receiptOf,
  type Undecided,
  type Unreachable,
  unanswerableOf,
} from "./provider-line-hold.ts";
import type { EgressPurpose } from "./purposes.ts";

/**
 * What the agent is told of a refused credential: the authorizer's own words
 * for it, else, as from an API before them, only that it was refused.
 */
export function credentialRefused(body: unknown): AgentError {
  const { details } = (body ?? {}) as { details?: unknown };
  const { agent_error: told } = (details ?? {}) as { agent_error?: unknown };
  return (
    readAgentError(told) ?? agentError("FORBIDDEN", { id: receiptOf(body) })
  );
}

export type PackagesOff = { agentId: string | null; cause: string | null };

/** The agent and cause a packages_off refusal names, each null when absent. */
export function packagesOffOf(body: unknown): PackagesOff {
  const { agent_id, cause } = ((body as { details?: unknown }).details ??
    {}) as { agent_id?: unknown; cause?: unknown };
  return {
    // A uuid, as a receipt id is: only that goes to the log.
    agentId:
      typeof agent_id === "string" && RECEIPT_ID.test(agent_id)
        ? agent_id
        : null,
    cause:
      typeof cause === "string" && PACKAGES_OFF_REASONS.has(cause)
        ? cause
        : null,
  };
}

export type Refused = {
  kind: "refused";
  status: number;
  budgetExceeded?: true;
  // A person stopped the turn the call is for: an answer, not a fault.
  turnStopped?: true;
  // The MCP session was begun on another account than the call's now.
  sessionMoved?: true;
  // Asked again with what goes into the tool.
  inputRequired?: true;
  // The session's agent has the public package registries off.
  packagesOff?: PackagesOff;
  said?: AgentError;
  // Larger than all its provider gives in a minute: no wait lets it go.
  tooLarge?: true;
  unreachable?: Unreachable;
  unanswerable?: string;
};

/** The words of an answer nothing else names: a 503 refuses no one's token. */
export const refusedWords = (
  { status, said }: Refused,
  purpose: EgressPurpose,
): Said =>
  status === 503
    ? saidOf("unchecked", purpose, NOT_DECIDED)
    : (said ?? credentialRefused(null));

/** What a 403 of the authorizer's says by its reason_code, else its words. */
function refusedFor(
  status: number,
  body: unknown,
): Omit<Refused, "kind" | "status"> {
  const says = (code: string) => status === 403 && hasReasonCode(body, code);
  if (says(TURN_STOPPED)) return { turnStopped: true };
  if (says(MCP_SESSION_MOVED)) return { sessionMoved: true };
  if (says(TOOL_INPUT_REQUIRED)) return { inputRequired: true };
  if (says(PROVIDER_REQUEST_TOO_LARGE)) return { tooLarge: true };
  if (says(PACKAGES_OFF)) return { packagesOff: packagesOffOf(body) };
  return { said: credentialRefused(body) };
}

/**
 * What the authorizer's answer refuses: any but a 200 and an undecided 503.
 * An outage's refuses nothing, and is undecided too.
 */
export function refusedOf(
  response: Response,
  body: unknown,
  logger: ProxyLogger,
): Refused | Undecided {
  const unanswerable = unanswerableOf(response.status, body);
  if (unanswerable) return { kind: "refused", status: 503, unanswerable };
  if (response.status === 401 && hasReasonCode(body, PROXY_TOKEN_REFUSED)) {
    logger.error("Egress authorizer refused this proxy's bearer", {
      status: 401,
    });
    return {
      kind: "refused",
      status: 503,
      unreachable: { reasonCode: PROXY_TOKEN_REFUSED },
    };
  }
  const status = [401, 403, 409].includes(response.status)
    ? response.status
    : 503;
  const outage = status === 503 ? authorizerFault(response, logger) : null;
  if (isBudgetRefusal(body)) {
    return { kind: "refused", status, budgetExceeded: true };
  }
  if (outage) return { kind: "undecided", ...outage };
  return { kind: "refused", status, ...refusedFor(status, body) };
}

// The authorizer's reason_code for a budget refusal, by its refuser.
const BUDGET_REFUSERS = new Map([
  ["session_limit", "session"],
  ["budget_account", "account"],
] as const);
const BUDGET_OWNERS = new Set(["user", "team", "agent"]);

/**
 * Who refused a call for its budget: the session's own limit or a budget
 * account, with the account's owner. Only known words go to the log; an API
 * older than the reason code is "unknown".
 */
export function budgetRefuserOf(body: unknown): {
  refusedBy: "session" | "account" | "unknown";
  budgetOwner: string | null;
} {
  const { reason_code, budget_owner } = ((body as { details?: unknown })
    .details ?? {}) as { reason_code?: unknown; budget_owner?: unknown };
  const refusedBy =
    BUDGET_REFUSERS.get(reason_code as "session_limit") ?? "unknown";
  return {
    refusedBy,
    budgetOwner:
      refusedBy === "account" &&
      typeof budget_owner === "string" &&
      BUDGET_OWNERS.has(budget_owner)
        ? budget_owner
        : null,
  };
}

/** The proxy's log line for a budget refusal: its message and fields. */
export function budgetRefusalLog(
  body: unknown,
  sessionId: string | null,
  exchangeId: string,
): [string, Record<string, unknown>] {
  const { refusedBy, budgetOwner } = budgetRefuserOf(body);
  return [
    `Provider call refused: ${refusedBy} budget`,
    {
      session_id: sessionId,
      exchange_id: exchangeId,
      refused_by: refusedBy,
      budget_owner: budgetOwner,
    },
  ];
}

const PROVIDER_REFUSALS = new Set([
  "authentication_error",
  "billing_error",
  "invalid_api_key",
  "invalid_request_error",
  "permission_error",
]);

// As Werkzeug and Django, webpack, and Vite word their check of the header.
const HOST_REFUSED =
  /\binvalid host\b|\bhost header\b|\bthis host \([^)]*\) is not allowed\b/i;

/**
 * What kind of refusal a provider's 401 or 403 is, for the log. Only words
 * from here go to it: the answer may echo the request or the credential. A
 * 401 whose answer does not say is a bad key; a 403 may be a right not given.
 */
export function refusalKindOf(answer: string | null, status: number): string {
  const said = answer === null ? "unreadable" : kindSaidBy(answer);
  return status === 401 && UNSAID.has(said) ? "authentication_error" : said;
}

const UNSAID = new Set(["unreadable", "empty", "unrecognized"]);

function kindSaidBy(answer: string): string {
  if (answer === "") return "empty";
  let error: { code?: unknown; type?: unknown } | undefined;
  try {
    error = JSON.parse(answer)?.error;
  } catch {
    // Not JSON: a local server's own page or line.
  }
  // The code is the narrower of the two.
  for (const named of [error?.code, error?.type]) {
    if (typeof named === "string" && PROVIDER_REFUSALS.has(named)) return named;
  }
  return HOST_REFUSED.test(answer) ? "host_not_allowed" : "unrecognized";
}

export function isBudgetRefusal(body: unknown): body is object {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as { code?: unknown }).code === BUDGET_EXCEEDED
  );
}
