import {
  type AuthorizationAction,
  type AuthorizationDecision,
  type AuthorizationRequest,
  type AuthorizationResource,
  RESTRICTED_BY_ADMIN_REASON,
} from "@werft-ai/contracts";
import { actionsHeld } from "./action-rules.ts";
import { type AuthorizationPolicy, type Caller, scopeOf } from "./policy.ts";
import type { UnrecordedAllow } from "./ports/decision-log.ts";
import type { ActingManager } from "./ports/identity-store.ts";
import {
  AuthorizationUndecidedError,
  NOT_FOUND,
  reasonCodeOf,
  SessionServiceError,
} from "./service-errors.ts";

// No admin contact: whoever may not use a private agent is not told who to ask.
export function agentPrivateError(): SessionServiceError {
  return new SessionServiceError(
    "FORBIDDEN",
    "This agent is private; it is open only to the teams its administrators chose",
    undefined,
    { reason_code: "agent_private" },
  );
}

export const isAgentPrivate = (error: unknown): error is SessionServiceError =>
  refusalReasonOf(error) === "agent_private";

/** Why the policy refused, by the FORBIDDEN it threw; null for anything else. */
export const refusalReasonOf = (error: unknown): unknown =>
  error instanceof SessionServiceError && error.code === "FORBIDDEN"
    ? ((error.details as { reason_code?: unknown } | undefined)?.reason_code ??
      "error")
    : null;

// Service entries authorize before store calls, except receipt reads that
// must resolve their target before authorizing disclosure. Over HTTP the edge has
// already refused a missing scope, so only a caller without HTTP meets the
// FORBIDDEN here, with the same message. A decision that cannot be reached
// is a refusal, unless the store could not be read: that one is passed on
// as AuthorizationUndecidedError, a 503 to ask again.
export async function requirePermitted(
  authorization: AuthorizationPolicy,
  caller: Caller,
  action: AuthorizationAction,
  resource: Omit<AuthorizationResource, "owner_scope">,
  justification?: string,
): Promise<void> {
  await requireAllowed(authorization, caller, action, resource, justification);
}

/**
 * What the policy would decide on the action, recording nothing; null where
 * it could not. A store it could not read is passed on as for
 * requirePermitted.
 */
export async function wouldDecide(
  authorization: AuthorizationPolicy,
  caller: Caller,
  action: AuthorizationAction,
  resource: Omit<AuthorizationResource, "owner_scope">,
): Promise<AuthorizationDecision | null> {
  return authorization
    .authorize(requestOf(caller, action, resource), { record: false })
    .catch(refusedUnlessUndecided);
}

/**
 * Whether the policy would allow the action, as wouldDecide has it: for a
 * service choosing which of two actions to require.
 */
export async function wouldAllow(
  ...asked: Parameters<typeof wouldDecide>
): Promise<boolean> {
  return (await wouldDecide(...asked))?.outcome === "allow";
}

/**
 * requirePermitted for an act that may first ask whether a private address is
 * meant. `checks` is what the act settles before it sends or saves anything:
 * a request that ends in that question did nothing, so its allow is not kept.
 * However else they end, the decision is kept first.
 */
export async function requirePermittedOnceConfirmed<T>(
  authorization: AuthorizationPolicy,
  caller: Caller,
  action: AuthorizationAction,
  resource: Omit<AuthorizationResource, "owner_scope">,
  checks: () => Promise<T>,
): Promise<T> {
  const asked = [authorization, caller, action, resource] as const;
  if (!(await wouldAllow(...asked))) {
    await requirePermitted(...asked);
    return checks();
  }
  const [checked] = await Promise.allSettled([checks()]);
  if (
    checked.status === "rejected" &&
    checked.reason instanceof SessionServiceError &&
    reasonCodeOf(checked.reason.details) === "private_address_unacknowledged"
  ) {
    throw checked.reason;
  }
  await requirePermitted(...asked);
  if (checked.status === "rejected") throw checked.reason;
  return checked.value;
}

const roleOf = ({ subject: { principal } }: Caller) =>
  principal?.kind === "user" ? principal.role : "";

/** What the caller may do to an agent or a team they are `relation` to. */
export const actionsOf = (
  caller: Caller,
  kind: "agent" | "team",
  relation: string | null,
) => actionsHeld(kind, roleOf(caller), relation);

/**
 * Whether the caller, whom `action` lets read an agent's records, reads only
 * those of the time its present managing team has had it: everyone but whoever
 * reads every agent's, the workspace's admins.
 */
export const readsPresentTeamOnly = async (
  authorization: AuthorizationPolicy,
  caller: Caller,
  action: AuthorizationAction,
): Promise<boolean> =>
  !(await wouldAllow(authorization, caller, action, {
    kind: "workspace",
    id: caller.ownerId,
  }));

/**
 * Runs a judgement; a refusal of someone who may not see the agent reads as
 * "not found", as the agent's own page answers them.
 */
export async function unlessUnseen(
  authorization: AuthorizationPolicy,
  caller: Caller,
  agentId: string,
  judge: () => Promise<void>,
): Promise<void> {
  try {
    await judge();
  } catch (error) {
    if (
      error instanceof SessionServiceError &&
      error.code === "FORBIDDEN" &&
      !(await wouldAllow(authorization, caller, "agent.read", {
        kind: "agent",
        id: agentId,
      }))
    ) {
      throw NOT_FOUND();
    }
    throw error;
  }
}

/**
 * Whether the policy allows the action, the decision recorded as for
 * requirePermitted: for a read that shows less, not nothing, when refused.
 */
export async function permitted(
  authorization: AuthorizationPolicy,
  caller: Caller,
  action: AuthorizationAction,
  resource: Omit<AuthorizationResource, "owner_scope">,
): Promise<boolean> {
  const decision = await authorization
    .authorize(requestOf(caller, action, resource))
    .catch(refusedUnlessUndecided);
  return decision?.outcome === "allow";
}

/** requirePermitted, for a caller that records which decision allowed it. */
export async function requireAllowed(
  authorization: AuthorizationPolicy,
  caller: Caller,
  action: AuthorizationAction,
  resource: Omit<AuthorizationResource, "owner_scope">,
  // A manager's reason for acting outside a session's share; recorded with
  // the decision.
  justification?: string,
): Promise<AuthorizationDecision> {
  const request = requestOf(caller, action, resource, justification);
  const decision = await authorization
    .authorize(request)
    .catch(refusedUnlessUndecided);
  if (decision?.outcome === "allow") return decision;
  refuse(action, decision);
}

/**
 * requireAllowed for an act whose store decides more under its locks: the
 * allow comes back unrecorded, for the store to keep as the request's one
 * decision row. A refusal here is the policy's to keep.
 */
export async function requireAllowedUnrecorded(
  authorization: AuthorizationPolicy,
  caller: Caller,
  action: AuthorizationAction,
  resource: Omit<AuthorizationResource, "owner_scope">,
): Promise<UnrecordedAllow> {
  const request = requestOf(caller, action, resource);
  const decision = await authorization
    .authorize(request, { record: "deny" })
    .catch(refusedUnlessUndecided);
  if (decision?.outcome === "allow") return { request, decision };
  refuse(action, decision);
}

/**
 * requirePermitted for a session read one request asks more than once (a
 * stream asks with every read). The first allow is the request's one row, so
 * a later ask (`again`) keeps no allow, only an allow that became a refusal.
 */
export async function requireSessionRead(
  authorization: AuthorizationPolicy,
  caller: Caller,
  sessionId: string,
  again: boolean,
): Promise<void> {
  const ask = again ? requireAllowedUnrecorded : requireAllowed;
  await ask(authorization, caller, "session.read", {
    kind: "session",
    id: sessionId,
  });
}

/**
 * A person's `member.manage` write, whose store re-checks them under its
 * locks and keeps the returned allow. A caller with no person is refused,
 * the policy's refusal being the request's one row.
 */
export async function managingWrite(
  authorization: AuthorizationPolicy,
  caller: Caller,
): Promise<{ actor: ActingManager; decision: UnrecordedAllow }> {
  const workspace = { kind: "workspace", id: caller.ownerId } as const;
  const userId = caller.actor?.userId;
  const workspaceId = caller.actor?.workspaceId;
  if (!userId || !workspaceId) {
    await requirePermitted(authorization, caller, "member.manage", workspace);
    throw new SessionServiceError(
      "FORBIDDEN",
      "This principal does not hold member.manage",
    );
  }
  const decision = await requireAllowedUnrecorded(
    authorization,
    caller,
    "member.manage",
    workspace,
  );
  return { actor: { principal: caller, workspaceId, userId }, decision };
}

/** For a .catch on authorize(): null is a refusal; undecided is rethrown. */
export function refusedUnlessUndecided(error: unknown): null {
  if (error instanceof AuthorizationUndecidedError) throw error;
  return null;
}

function requestOf(
  caller: Caller,
  action: AuthorizationAction,
  resource: Omit<AuthorizationResource, "owner_scope">,
  justification?: string,
): AuthorizationRequest {
  return {
    subject:
      justification === undefined
        ? caller.subject
        : { ...caller.subject, justification },
    action,
    resource: { ...resource, owner_scope: caller.ownerId },
    request_id: caller.requestId,
  };
}

function refuse(
  action: AuthorizationAction,
  decision: AuthorizationDecision | null,
): never {
  if (
    decision?.reason_code === "not_found" ||
    decision?.reason_code === "private_channel_key"
  ) {
    throw new SessionServiceError("NOT_FOUND", "Resource not found");
  }
  if (decision?.reason_code === "conversation_hidden") {
    throw new SessionServiceError(
      "NOT_FOUND",
      "An admin hid this conversation",
      undefined,
      { reason_code: "conversation_hidden" },
    );
  }
  if (decision?.reason_code === "cleaned_up") {
    const at = decision.cleaned_up_at;
    throw at === undefined
      ? new SessionServiceError("NOT_FOUND", "Resource not found")
      : new SessionServiceError(
          "NOT_FOUND",
          `This session was cleaned up on ${at.slice(0, 10)}`,
          undefined,
          { reason_code: "cleaned_up", cleaned_up_at: at },
        );
  }
  if (decision?.reason_code === "justification_required") {
    throw new SessionServiceError(
      "FORBIDDEN",
      "This action on this session needs a justification",
      undefined,
      { reason_code: "justification_required" },
    );
  }
  if (decision?.reason_code === "self_approval") {
    throw new SessionServiceError(
      "FORBIDDEN",
      "The key that started this session cannot approve its requests; another key or a person approves them",
      undefined,
      { reason_code: "self_approval" },
    );
  }
  if (decision?.reason_code === RESTRICTED_BY_ADMIN_REASON) {
    throw new SessionServiceError(
      "FORBIDDEN",
      "A workspace admin restricted this action for this principal",
      undefined,
      { reason_code: RESTRICTED_BY_ADMIN_REASON },
    );
  }
  if (decision?.reason_code === "agent_private") throw agentPrivateError();
  if (decision?.reason_code === "agent_unassigned") {
    throw new SessionServiceError(
      "FORBIDDEN",
      "This agent has no managing team yet; members of its team can do this once it has one",
      undefined,
      { reason_code: "agent_unassigned" },
    );
  }
  const scope = scopeOf(action);
  throw new SessionServiceError(
    "FORBIDDEN",
    scope !== undefined && decision?.effective_scopes.includes(scope)
      ? `This principal holds ${scope} but may not use it on this session`
      : `This principal does not hold ${scope ?? action}`,
    undefined,
    // The policy's reason, so a screen can say why.
    { reason_code: decision?.reason_code ?? "error" },
  );
}
