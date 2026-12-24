import {
  type Principal as AuthenticatedPrincipal,
  type AuthorizationSubject,
  type AuthorizationSurface,
  type DeciderKey,
  ownerScopeOf,
  type PrincipalRef,
  type ReceiptActor,
  type SlackUserKind,
  type WebSessionId,
} from "@werft-ai/contracts";

export type RecordedActor = {
  principal: PrincipalRef;
  userId: string | null;
  workspaceId: string | null;
  apiKeyId: string | null;
  /** The agent an agent key calls as; null for every other credential. */
  agentId?: string | null;
  /** Who issued the key in `apiKeyId`; null when its row names nobody. */
  apiKeyIssuerId?: string | null;
  apiKeyKind?: DeciderKey["kind"] | null;
  /** The Slack link a person spoke through; a write re-reads it. */
  linkedAccount?: { id: string; revision: number };
  /** Who that Slack person is to the installing workspace, as decided. */
  slackUserKind?: SlackUserKind;
  /** The console login this request came in on; a write does not re-read it. */
  webSessionId?: WebSessionId;
  /**
   * The allowed Slack bot whose mention this is, for `agentId`; no person.
   * A write re-reads the agent's allow list.
   */
  slackBotUserId?: string;
  /**
   * The routine whose run this is, for `agentId`; no person and no bot. A
   * write re-reads the routine.
   */
  routineId?: string;
  /**
   * The instructions that run was given. A write takes them only while the
   * routine still has them, since who wrote them is read there.
   */
  routineInstructions?: string;
};

/** The partition a store reads and writes under. */
export type Principal = {
  ownerId: string;
  actor?: RecordedActor;
  requestId?: string;
};

/**
 * A receipt names the credential, the person the policy resolved behind it,
 * and the agent whose key it is. `agent_id` says who called, not whose
 * session it acted on.
 */
export function receiptActorOf(principal: Principal): ReceiptActor | null {
  const actor = principal.actor;
  if (!actor) return null;
  return {
    principal: actor.principal,
    actor_user_id: actor.userId,
    agent_id: actor.agentId ?? null,
  };
}

/** The key behind an approval, for its receipt; null for anyone else. */
export function deciderKeyOf(principal: Principal): DeciderKey | null {
  const actor = principal.actor;
  if (!actor?.apiKeyId) return null;
  const agent = (actor.agentId ?? null) !== null;
  return {
    id: actor.apiKeyId,
    kind: actor.apiKeyKind ?? (agent ? "agent" : "personal"),
    issued_by_user_id: actor.apiKeyIssuerId ?? (agent ? null : actor.userId),
  };
}

/**
 * Who calls a service. `ownerId` is what the stores partition on; the policy
 * checks it against the subject, so a caller assembled with another owner's
 * partition is told the resource does not exist.
 */
export type Caller = Principal & {
  subject: AuthorizationSubject;
  requestId: string;
};

/** `storedKey` is set only when authentication found the key's row. */
export function callerFor(
  principal: AuthenticatedPrincipal,
  surface: AuthorizationSurface,
  requestId: string,
  storedKey?: {
    creatorId: string | null;
    agentId?: string | null;
    issuerId?: string | null;
    kind?: DeciderKey["kind"];
  },
  webSessionId?: WebSessionId,
): Caller {
  const userId =
    principal.kind === "user"
      ? principal.id
      : principal.kind === "api_key"
        ? (storedKey?.creatorId ?? null)
        : null;
  return {
    ownerId: ownerScopeOf(principal),
    actor: {
      principal: { kind: principal.kind, id: principal.id },
      userId,
      workspaceId: principal.workspace_id,
      apiKeyId: principal.kind === "api_key" && storedKey ? principal.id : null,
      agentId:
        principal.kind === "api_key" ? (storedKey?.agentId ?? null) : null,
      apiKeyIssuerId:
        principal.kind === "api_key" ? (storedKey?.issuerId ?? null) : null,
      apiKeyKind:
        principal.kind === "api_key" ? (storedKey?.kind ?? null) : null,
      ...(webSessionId === undefined ? {} : { webSessionId }),
    },
    subject: {
      principal,
      ...(userId === null ? {} : { actor_user_id: userId }),
      surface,
    },
    requestId,
  };
}
