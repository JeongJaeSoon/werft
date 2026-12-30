import { randomUUID } from "node:crypto";
import {
  passwordResetCheckRequestSchema,
  passwordResetCheckResponseSchema,
  passwordResetRequestSchema,
  passwordResetResponseSchema,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type IdentityStore,
  type LoginSettingsStore,
  SessionServiceError,
} from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  ingestThenStopClock,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { hashWebSessionToken } from "../../auth.ts";
import type { PasswordChecks } from "../../password-checks.ts";
import { storageMapped } from "../errors.ts";
import { passwordSignIn } from "./current-password.ts";

const invalidLink = () =>
  new SessionServiceError(
    "UNAUTHORIZED",
    "Password reset link is invalid or has expired",
  );

/** What a one-time password link answers. The link is the only credential. */
export function registerPasswordResetRoutes(
  router: ApiRouter,
  deps: {
    identity: IdentityStore;
    passwords: PasswordChecks;
    loginSettings?: Pick<LoginSettingsStore, "read">;
    logger?: StructuredLogger;
  },
) {
  const { passwords } = deps;

  apiRoute(
    router,
    "checkPasswordReset",
    ingestThenStopClock,
    async (context) => {
      await passwords.admitTokenRequest(passwords.clientOf(context));
      const { token } = await parseJsonBody(
        context,
        passwordResetCheckRequestSchema,
      );
      const link = await storageMapped(() =>
        deps.identity.checkPasswordReset(hashWebSessionToken(token)),
      );
      if (!link) throw invalidLink();
      return jsonWithSchema(context, passwordResetCheckResponseSchema, {
        primary_owner: link.primaryOwner,
      });
    },
  );

  apiRoute(router, "resetPassword", ingestThenStopClock, async (context) => {
    await passwords.admitTokenRequest(passwords.clientOf(context));
    const body = await parseJsonBody(context, passwordResetRequestSchema);
    const receiptId = randomUUID();
    const reset = await passwords.hashing(() =>
      passwordSignIn(deps).resetPassword(
        {
          tokenHash: hashWebSessionToken(body.token),
          receiptId,
          requestId: context.get("requestId"),
        },
        body.password,
      ),
    );
    if (!reset) {
      deps.logger?.info("Password reset refused: link invalid or expired");
      throw invalidLink();
    }
    if (reset.outcome === "withdrawn") {
      deps.logger?.info("Password reset refused: link withdrawn");
      throw new SessionServiceError(
        "FORBIDDEN",
        "This password reset link was withdrawn: whoever issued it can no longer reset this account. A new link has to come from an owner who may still issue one, or from the operator's recovery command.",
        undefined,
        { reason_code: "reset_link_withdrawn" },
      );
    }
    deps.logger?.info("Password reset completed", {
      user_id: reset.userId,
      workspace_id: reset.workspaceId,
    });
    return jsonWithSchema(context, passwordResetResponseSchema, {
      user_id: reset.userId,
      receipt_id: receiptId,
    });
  });
}
