import {
  type AuthorizationReason,
  type GitHubRefusal,
  isRecord,
  type PullRequestRefusal,
} from "@werft-ai/contracts";
import {
  type AgentError,
  type AgentPlace,
  agentError,
  isPlainAgentErrorCode,
  type PlainAgentErrorCode,
  withOutsideText,
} from "@werft-ai/contracts/agent-error";
import { maskSecretShapes } from "@werft-ai/system";
import {
  AuthorizationUndecidedError,
  SessionServiceError,
} from "../../access-control/index.ts";
import {
  GitHubCallError,
  GitHubGateError,
  GitHubUnavailableError,
} from "../../github/ports/github-gate.ts";
import { MERGE_STATE_FACTS } from "../change-request/pull-request-service.ts";
import { ForgeCredentialError } from "../ports/forge.ts";

const said = (error: AgentError, text: string | null | undefined) =>
  withOutsideText(error, text, maskSecretShapes);

const text = (value: unknown): string =>
  typeof value === "string" || typeof value === "number" ? String(value) : "";

/** A switch of the agent's GitHub settings that also has a workspace side. */
export type GitHubSwitch = "actions" | "workflows" | "review" | "merge";
export type OffIn = "agent" | "ceiling" | "both";

const SWITCH_OFF = {
  actions: "ACTIONS_OFF",
  workflows: "WORKFLOWS_OFF",
  review: "REVIEW_OFF",
  merge: "MERGE_OFF",
} as const satisfies Record<GitHubSwitch, PlainAgentErrorCode>;

/**
 * A switch that is off, with who turns it on and where: the workspace's own
 * settings come first where both sides are off.
 */
export const switchOffError = (
  feature: GitHubSwitch,
  offIn: OffIn,
  place: AgentPlace,
  id?: string,
): AgentError =>
  agentError(SWITCH_OFF[feature], {
    place,
    id,
    ...(offIn === "agent"
      ? {}
      : { who: "workspace_admin", where: "workspace_github" }),
  });

/** A call that read, by what the forge adapter names it: nothing was changed. */
const READS = /\b(read|lookup|comparison)$/;

/** GitHub's answer to a request, or that none came. */
function gitHubCallError(
  { what, status, retryAt, unsent, said: words }: GitHubCallError,
  id: string | undefined,
): AgentError {
  if (unsent) return agentError("GITHUB_NOT_SENT", { id });
  if (retryAt !== null) {
    return agentError("RATE_LIMITED", {
      fill: { service: "GitHub" },
      retryAfter: Math.max(
        1,
        Math.ceil((retryAt.getTime() - Date.now()) / 1000),
      ),
      id,
    });
  }
  if (status === null || status < 400 || status === 408 || status >= 500) {
    return READS.test(what)
      ? agentError("GITHUB_NOT_READ", { id })
      : agentError("GITHUB_UNAVAILABLE", { id });
  }
  const mine = status === 400 || status === 409 || status === 422;
  return said(
    agentError("GITHUB_REFUSED", {
      fill: { status },
      next: mine ? "fix_call" : "ask_person",
      id,
    }),
    words,
  );
}

/** The failure behind an answer: GitHub's, or a token that was not had. */
function outsideError(
  cause: unknown,
  id: string | undefined,
  place: AgentPlace,
): AgentError | null {
  if (cause instanceof GitHubCallError) return gitHubCallError(cause, id);
  if (cause instanceof ForgeCredentialError) {
    // One of its requests went unanswered, whatever a later one got.
    if (cause.unanswered) return agentError("GITHUB_UNAVAILABLE", { id });
    if (cause.cause instanceof GitHubCallError) {
      return gitHubCallError(cause.cause, id);
    }
    return agentError("NO_FORGE", {
      place,
      id,
      next: cause.retryable ? "retry_later" : "ask_person",
    });
  }
  return cause instanceof GitHubUnavailableError
    ? agentError("NO_FORGE", { place, id })
    : null;
}

/** Reasons with another name than their row's. */
const REASONS = {
  // The key a session's agent works with, or who is behind it.
  missing_scope: "FORBIDDEN",
  unverified_principal: "FORBIDDEN",
  share_view_only: "VIEW_ONLY",
  member_approval_only: "MEMBERS_ONLY",
  guest_disabled: "MEMBERS_ONLY",
  slack_account_unconfirmed: "MEMBERS_ONLY",
  slack_account_unreadable: "MEMBERS_ONLY",
  attempt_ended: "LEASE_EXPIRED",
  catalog_changed: "CATALOG_MISMATCH",
  no_pull_request: "PULL_REQUEST_MISSING",
  not_pushed: "PUSH_NOT_PUSHED",
} as const satisfies Partial<
  Record<
    AuthorizationReason | GitHubRefusal | PullRequestRefusal | "attempt_ended",
    PlainAgentErrorCode
  >
>;

const plainCodeOf = (reason: unknown): PlainAgentErrorCode | null => {
  if (typeof reason !== "string") return null;
  if (Object.hasOwn(REASONS, reason)) {
    return REASONS[reason as keyof typeof REASONS];
  }
  const code = reason.toUpperCase();
  return isPlainAgentErrorCode(code) ? code : null;
};

/** A refusal of GitHub work that is known by its reason alone. */
export const gitHubRefusalError = (reason: string): AgentError =>
  agentError(plainCodeOf(reason) ?? "FORBIDDEN");

/** Who can put it right, by the state GitHub reports of the pull request. */
const BLOCKED_NEXT: Readonly<
  Record<string, "fix_call" | "retry_later" | "ask_person">
> = {
  dirty: "fix_call",
  behind: "fix_call",
  unknown: "retry_later",
};

/** A refusal whose message names something of the call. */
function filledError(
  reason: unknown,
  details: Readonly<Record<string, unknown>>,
  error: SessionServiceError,
  common: { place: AgentPlace; id: string | undefined },
): AgentError | null {
  switch (reason) {
    case "allowed_in_newer_release":
      return agentError("ALLOWED_IN_NEWER_RELEASE", {
        ...common,
        fill: {
          when:
            details.in_new_session === true
              ? "in a new session, not in this one"
              : "after the next message of the person who asked",
        },
      });
    case "base_differs":
      return agentError("BASE_DIFFERS", {
        ...common,
        fill: { number: text(details.number), base: text(details.base) },
      });
    case "base_not_found":
      return agentError("BASE_NOT_FOUND", {
        ...common,
        fill: { base: text(details.base) },
      });
    case "merge_blocked": {
      const why = text(details.reason);
      if (details.held_by === "werft") {
        const { retry_after: after } = details;
        return typeof after === "number"
          ? agentError("MERGE_HELD", {
              ...common,
              fill: { why },
              next: "retry_later",
              retryAfter: after,
            })
          : agentError("MERGE_HELD", { ...common, fill: { why } });
      }
      const state = text(details.mergeable_state);
      const blocked = agentError("PULL_REQUEST_MERGE_BLOCKED", {
        ...common,
        fill: { why: MERGE_STATE_FACTS[state] ?? "It gave no further cause." },
        next: BLOCKED_NEXT[state] ?? "ask_person",
      });
      return error.cause instanceof GitHubCallError
        ? said(blocked, error.cause.said)
        : blocked;
    }
    case "not_found":
      return agentError("NOT_FOUND", {
        ...common,
        fill: { what: "session or repository of that id" },
      });
    case "pull_request_differs":
      return said(
        agentError("PULL_REQUEST_DIFFERS", common),
        `title: ${text(details.title)}; opened by: ${text(details.opened_by) || "not known"}`,
      );
    case "secret_found":
      return agentError("SECRET_FOUND", {
        ...common,
        fill: { places: [details.places].flat().map(text).join(", ") },
      });
    case "stale_commit":
      return agentError("STALE_COMMIT", {
        ...common,
        fill: { head: text(details.head_sha) },
      });
    default:
      return null;
  }
}

/**
 * What the agent is told of a failed call; null for a failure that says
 * nothing it may be told, which is a fault of the server.
 */
export function toolErrorOf(
  error: unknown,
  place: AgentPlace,
): AgentError | null {
  if (error instanceof GitHubGateError) {
    const id = error.receiptId;
    return agentError(plainCodeOf(error.reasonCode) ?? "FORBIDDEN", {
      place,
      id,
    });
  }
  if (!(error instanceof SessionServiceError)) {
    return outsideError(error, undefined, place);
  }
  const details = isRecord(error.details) ? error.details : {};
  const id =
    typeof details.receipt_id === "string" ? details.receipt_id : undefined;
  if (error instanceof AuthorizationUndecidedError) {
    return agentError("BACKEND_UNAVAILABLE", {
      retryAfter: error.retry?.afterSeconds ?? 1,
    });
  }
  const { refusal, reason_code: reasonCode, off_in: offIn } = details;
  if (
    reasonCode === "merge_off" &&
    (offIn === "agent" || offIn === "ceiling" || offIn === "both")
  ) {
    return switchOffError("merge", offIn, place, id);
  }
  const reasons = [
    // `github_refused` is the gate's, whose own reason says more.
    ...(refusal === "github_refused" ? [] : [refusal]),
    reasonCode,
  ];
  for (const reason of reasons) {
    const filled = filledError(reason, details, error, { place, id });
    if (filled !== null) return filled;
  }
  // `forge_failed` and its like: GitHub's own answer says more than they do.
  const outside = reasons.some((reason) => plainCodeOf(reason) !== null)
    ? null
    : outsideError(error.cause, id, place);
  if (outside !== null) return outside;
  if (refusal === "forge_failed") return agentError("GITHUB_NOT_READ", { id });
  const code = [...reasons, error.code].map(plainCodeOf).find(Boolean);
  if (code) return agentError(code, { place, id });
  return error.code === "NOT_FOUND"
    ? filledError("not_found", details, error, { place, id })
    : null;
}
