import {
  type ConversationDeleteReason,
  REAUTH_REASONS,
  type ReauthAction,
  startProviderLoginResponseSchema,
  startReauthRequestSchema,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  type Caller,
  type IdentityStore,
  type LoginMethodStore,
  NOT_FOUND,
  type ReauthProof,
  type ReauthRefusal,
  type ResolvedWebSession,
  requirePermitted,
  SessionServiceError,
} from "@werft-ai/platform";
import type { Context } from "hono";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import type { ProviderLogin } from "../../provider-login.ts";
import { storageMapped } from "../errors.ts";
import {
  PROVIDER_REJECTED,
  providerOff,
  providerStep,
  setLoginFlowCookie,
} from "./provider-flow.ts";

/**
 * Books a hidden conversation's deletion in the transaction that reads the
 * proof again; answers why it no longer holds.
 */
export type ScheduleDeletion = (
  caller: Caller,
  input: {
    hiddenId: string;
    reason: ConversationDeleteReason;
    sessionCount: number;
    proof: ReauthProof;
  },
) => Promise<ReauthRefusal | null>;

interface ReauthDeps {
  identity: Pick<IdentityStore, "transferPrimaryOwner">;
  scheduleDeletion?: ScheduleDeletion;
  authorization?: AuthorizationPolicy;
  loginMethods?: Pick<LoginMethodStore, "reauthMethod">;
  providers?: Pick<ProviderLogin, "startReauth">;
  logger?: StructuredLogger;
}

/** Whether the policy lets this person do what they prove themselves for. */
export async function requireReauthActionPermitted(
  authorization: AuthorizationPolicy | undefined,
  caller: Caller,
  workspaceId: string,
  action: ReauthAction,
): Promise<void> {
  const { kind } = action;
  switch (kind) {
    case "transfer_primary_owner":
      if (!authorization) {
        throw new SessionServiceError(
          "FORBIDDEN",
          "The primary owner role is transferred from its holder's session",
        );
      }
      await requirePermitted(authorization, caller, "primary_owner.transfer", {
        kind: "workspace",
        id: workspaceId,
      });
      return;
    case "delete_conversation":
      if (!authorization) {
        throw new SessionServiceError(
          "FORBIDDEN",
          "A conversation is deleted from the primary owner's session",
        );
      }
      await requirePermitted(authorization, caller, "conversation.delete", {
        kind: "workspace",
        id: workspaceId,
      });
      return;
    default:
      return unhandled(kind);
  }
}

/** A case left out fails the typecheck here, and at run time does nothing. */
function unhandled(left: never): never {
  throw new Error(`no case for ${String(left)}`);
}

/** Does what the person proved themselves for; throws when it is not done. */
export async function runReauthAction(
  deps: Pick<ReauthDeps, "identity" | "scheduleDeletion" | "logger">,
  input: {
    who: { userId: string; workspaceId: string };
    caller: Caller;
    action: ReauthAction;
    proof: ReauthProof;
    requestId: string;
  },
): Promise<void> {
  const { who, action, proof, requestId } = input;
  const { kind } = action;
  switch (kind) {
    case "transfer_primary_owner": {
      const { outcome } = await storageMapped(() =>
        deps.identity.transferPrimaryOwner({
          workspaceId: who.workspaceId,
          fromUserId: who.userId,
          toUserId: action.user_id,
          proof,
          requestId,
        }),
      );
      switch (outcome) {
        case "transferred":
          break;
        case "not_primary_owner":
          // Another transfer, or the operator, moved the name since the check.
          throw new SessionServiceError(
            "FORBIDDEN",
            "Only the primary owner can transfer the role",
          );
        case "sender_changed":
        case "other_account":
        case "already_used":
          throw reauthRefused(deps.logger, who, outcome);
        case "not_live_admin":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            "Only an active admin of this workspace can become the primary owner",
            undefined,
            { reason_code: "not_eligible" },
          );
        default:
          return unhandled(outcome);
      }
      deps.logger?.info("Primary owner transferred", {
        workspace_id: who.workspaceId,
        user_id: action.user_id,
        previous_user_id: who.userId,
      });
      return;
    }
    case "delete_conversation": {
      const { scheduleDeletion } = deps;
      if (!scheduleDeletion) throw NOT_FOUND();
      const refusal = await storageMapped(() =>
        scheduleDeletion(input.caller, {
          hiddenId: action.hidden_id,
          reason: action.reason,
          sessionCount: action.session_count,
          proof,
        }),
      );
      if (refusal !== null) throw reauthRefused(deps.logger, who, refusal);
      return;
    }
    default:
      return unhandled(kind);
  }
}

function reauthRefused(
  logger: StructuredLogger | undefined,
  who: { userId: string; workspaceId: string },
  refusal: ReauthRefusal,
): SessionServiceError {
  logger?.warn("Reauthentication refused", {
    workspace_id: who.workspaceId,
    user_id: who.userId,
    reason: refusal,
  });
  switch (refusal) {
    case "sender_changed":
      return new SessionServiceError(
        "UNAUTHORIZED",
        "Session is no longer valid",
      );
    // As any other answer of a provider that ends no live flow.
    case "already_used":
      return new SessionServiceError("UNAUTHORIZED", PROVIDER_REJECTED);
    case "other_account":
      return new SessionServiceError(
        "FORBIDDEN",
        "Sign in again with the account this session was signed in with",
        undefined,
        { reason_code: REAUTH_REASONS.otherAccount },
      );
    default:
      return unhandled(refusal);
  }
}

/** Without a password the role moves on the server, not by signing in again. */
function refuseOperatorAction({ kind }: ReauthAction): void {
  if (kind === "transfer_primary_owner") {
    throw new SessionServiceError(
      "FORBIDDEN",
      "This account has no password; the operator moves the role on the server with admin set-primary-owner",
    );
  }
}

/**
 * Starts proving oneself with the provider. The callback ends it and does the
 * action. Mounted inside the auth middleware.
 */
export function registerReauthRoute(
  router: ApiRouter,
  deps: ReauthDeps,
  ownSession: (context: Context) => ResolvedWebSession,
) {
  apiRoute(router, "startReauth", async (context) => {
    const session = ownSession(context);
    const { action } = await parseJsonBody(context, startReauthRequestSchema);
    await requireReauthActionPermitted(
      deps.authorization,
      context.get("caller"),
      session.workspaceId,
      action,
    );
    const { providers, loginMethods: methods } = deps;
    if (!providers || !methods) throw providerOff();
    const method = await storageMapped(() =>
      methods.reauthMethod({
        sessionId: session.sessionId,
        userId: session.userId,
      }),
    );
    if (method?.kind === "password") {
      throw new SessionServiceError(
        "REVISION_CONFLICT",
        "This account has a password; enter it instead of signing in again",
        undefined,
        { reason_code: REAUTH_REASONS.passwordRequired },
      );
    }
    if (!method) throw providerOff();
    refuseOperatorAction(action);
    const { providerId } = method;
    const flow = await providerStep(deps.logger, providerId, () =>
      providers.startReauth({
        providerId,
        userId: session.userId,
        sessionId: session.sessionId,
        action,
      }),
    );
    setLoginFlowCookie(context, flow.cookieValue);
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(context, startProviderLoginResponseSchema, {
      authorization_url: flow.authorizationUrl,
    });
  });
}
