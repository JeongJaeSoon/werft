import { randomUUID } from "node:crypto";
import {
  type ConversationDeleteReason,
  conversationDeletionParamsSchema,
  type ProvenAction,
  REAUTH_REASONS,
  type ReauthAction,
  scheduleConversationDeletionRequestSchema,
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
import { hashPassword } from "../../auth.ts";
import type { ProviderLogin } from "../../provider-login.ts";
import { requireParams, storageMapped } from "../errors.ts";
import { reauthenticate } from "./current-password.ts";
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
  loginMethods?: Pick<
    LoginMethodStore,
    "createPassword" | "reauthMethod" | "sessionIsFresh"
  >;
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
          "A conversation is deleted from an owner's session",
        );
      }
      await requirePermitted(authorization, caller, "conversation.delete", {
        kind: "workspace",
        id: workspaceId,
      });
      return;
    // The first one is for whoever may come to hold the emergency sign-in.
    case "create_password":
      if (!authorization) throw notOwner();
      await requirePermitted(authorization, caller, "workspace.manage", {
        kind: "workspace",
        id: workspaceId,
      });
      return;
    // Their own account, from their own session.
    case "link_login_method":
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
  deps: Pick<
    ReauthDeps,
    "identity" | "loginMethods" | "scheduleDeletion" | "logger"
  >,
  input: {
    who: { userId: string; workspaceId: string };
    caller: Caller;
    action: ProvenAction;
    /** With `create_password`: what is set. */
    passwordHash?: string | undefined;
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
        case "method_unconfirmed":
          throw reauthRefused(deps.logger, who, outcome);
        case "no_password":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            "While password sign-in is closed the primary owner is the one who can still sign in with a password, so the next one needs a password first",
            undefined,
            { reason_code: outcome },
          );
        case "new_account_unused":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            "They came back with a new company account and have yet to sign in with it; the role can move to them after that",
            undefined,
            { reason_code: outcome },
          );
        case "not_live_admin":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            "Only an active owner of this workspace can become the primary owner",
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
    case "create_password": {
      const { loginMethods } = deps;
      const { passwordHash } = input;
      if (!loginMethods) throw providerOff();
      if (!passwordHash) throw new Error("no password to create");
      const { outcome } = await storageMapped(() =>
        loginMethods.createPassword({
          userId: who.userId,
          workspaceId: who.workspaceId,
          passwordHash,
          newLoginMethodId: randomUUID(),
          proof,
          requestId,
        }),
      );
      if (outcome === "has_password") throw hasPassword();
      if (outcome === "not_owner") throw notOwner();
      if (outcome !== "created") {
        throw reauthRefused(deps.logger, who, outcome);
      }
      deps.logger?.info("Password created", {
        workspace_id: who.workspaceId,
        user_id: who.userId,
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

const notOwner = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "Only an owner of the workspace makes their first one here",
    undefined,
    { reason_code: "role" },
  );

const hasPassword = () =>
  new SessionServiceError(
    "REVISION_CONFLICT",
    "This account already has a password",
    undefined,
    { reason_code: "has_password" },
  );

export function reauthRefused(
  logger: StructuredLogger | undefined,
  who: { userId: string; workspaceId: string },
  refusal: ReauthRefusal,
): SessionServiceError {
  logger?.info("Reauthentication refused", {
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
    case "method_unconfirmed":
      return new SessionServiceError(
        "FORBIDDEN",
        "This session was signed in with a way to sign in that was connected without being confirmed; sign in another way",
        undefined,
        { reason_code: REAUTH_REASONS.methodUnconfirmed },
      );
    default:
      return unhandled(refusal);
  }
}

/**
 * Starts proving oneself with the provider, whose callback ends it and does
 * the action, and does with a password what no other route does. Mounted
 * inside the auth middleware.
 */
export function registerReauthRoutes(
  router: ApiRouter,
  deps: ReauthDeps & Parameters<typeof reauthenticate>[0],
  ownSession: (context: Context) => ResolvedWebSession,
  requireFreshSession: (
    methods: Pick<LoginMethodStore, "sessionIsFresh">,
    session: ResolvedWebSession,
  ) => Promise<void>,
) {
  apiRoute(router, "startReauth", async (context) => {
    const session = ownSession(context);
    const { action, new_password: password } = await parseJsonBody(
      context,
      startReauthRequestSchema,
    );
    await requireReauthActionPermitted(
      deps.authorization,
      context.get("caller"),
      session.workspaceId,
      action,
    );
    const { providers, loginMethods: methods } = deps;
    if (!providers || !methods) throw providerOff();
    const linking = action.kind === "link_login_method";
    if (linking) await requireFreshSession(methods, session);
    const method = await storageMapped(() =>
      methods.reauthMethod({
        sessionId: session.sessionId,
        userId: session.userId,
      }),
    );
    if (method?.kind === "password") {
      if (action.kind === "create_password") throw hasPassword();
      throw new SessionServiceError(
        "REVISION_CONFLICT",
        "This account has a password; enter it instead of signing in again",
        undefined,
        { reason_code: REAUTH_REASONS.passwordRequired },
      );
    }
    if (!method) throw providerOff();
    // Known now, so nobody is sent to sign in for nothing. A link still goes
    // on, to end unconfirmed too.
    if (!linking && !method.confirmed) {
      throw reauthRefused(deps.logger, session, "method_unconfirmed");
    }
    const { providerId } = method;
    // Hashed here, so the browser carries no password through the provider.
    const passwordHash =
      password === undefined
        ? undefined
        : await deps.passwords.hashing(() => hashPassword(password));
    const flow = await providerStep(deps.logger, providerId, () =>
      providers.startReauth({
        providerId,
        userId: session.userId,
        sessionId: session.sessionId,
        action,
        ...(passwordHash && { passwordHash }),
      }),
    );
    setLoginFlowCookie(context, flow.cookieValue);
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(context, startProviderLoginResponseSchema, {
      authorization_url: flow.authorizationUrl,
    });
  });

  apiRoute(router, "scheduleConversationDeletion", async (context) => {
    const session = ownSession(context);
    const caller = context.get("caller");
    const { id } = requireParams(context, conversationDeletionParamsSchema);
    const { current_password, ...deletion } = await parseJsonBody(
      context,
      scheduleConversationDeletionRequestSchema,
    );
    const action = {
      kind: "delete_conversation",
      hidden_id: id,
      ...deletion,
    } as const;
    await storageMapped(() =>
      requireReauthActionPermitted(
        deps.authorization,
        caller,
        session.workspaceId,
        action,
      ),
    );
    const passwordHash = await reauthenticate(
      deps,
      session,
      current_password,
      deps.passwords.clientOf(context),
    );
    await runReauthAction(deps, {
      who: session,
      caller,
      action,
      proof: { kind: "password", passwordHash },
      requestId: context.get("requestId"),
    });
    return context.body(null, 204);
  });
}
