import { randomUUID } from "node:crypto";
import {
  acceptInviteRequestSchema,
  acceptInviteResponseSchema,
  clampDisplayName,
  createInviteRequestSchema,
  createInviteResponseSchema,
  inviteIdParamsSchema,
  listInvitesResponseSchema,
  normalizeEmail,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AcceptInviteInput,
  type IdentityStore,
  type InviteService,
  type InviteStore,
  type LoginSettingsStore,
  SessionServiceError,
} from "@werft-ai/platform";
import { mint } from "@werft-ai/system";
import {
  type ApiRouter,
  apiRoute,
  ingestThenStopClock,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import {
  browserRequestViolation,
  generateWebSessionToken,
  hashPassword,
  hashWebSessionToken,
  setWebSessionCookie,
  verifyPassword,
  webSessionInput,
} from "../../auth.ts";
import { invitesApi } from "../../definitions/access-control/invites.ts";
import type {
  PasswordChecks,
  PasswordReservation,
} from "../../password-checks.ts";
import { serve } from "../../serve.ts";
import { requireParams } from "../errors.ts";
import { passwordClosedTo, workspaceView } from "./auth.ts";

export const generateInviteToken = () => mint("inviteToken");

/**
 * The console path an invite link opens. The token rides in the fragment, as
 * a setup link's does, so no request the browser makes carries it.
 */
export function inviteAcceptPath(token: string): string {
  return `/invite#token=${encodeURIComponent(token)}`;
}

export function registerInviteRoutes(
  router: ApiRouter,
  service: Pick<InviteService, "issueInvite" | "listInvites" | "revokeInvite">,
  consoleOrigin: string | null,
) {
  apiRoute(router, "createInvite", async (context) => {
    const body = await parseJsonBody(context, createInviteRequestSchema);
    const token = generateInviteToken();
    const invite = await service.issueInvite(context.get("caller"), {
      email: normalizeEmail(body.email),
      role: body.role,
      tokenHash: hashWebSessionToken(token),
    });
    const acceptPath = inviteAcceptPath(token);
    context.header("Cache-Control", "no-store");
    return jsonWithSchema(
      context,
      createInviteResponseSchema,
      {
        invite_id: invite.id,
        invite_token: token,
        accept_path: acceptPath,
        accept_url:
          consoleOrigin === null
            ? null
            : new URL(acceptPath, consoleOrigin).toString(),
        expires_at: invite.expiresAt.toISOString(),
      },
      201,
    );
  });

  apiRoute(router, "listInvites", async (context) => {
    const items = await service.listInvites(context.get("caller"));
    return jsonWithSchema(context, listInvitesResponseSchema, { items });
  });

  apiRoute(router, "revokeInvite", async (context) => {
    const params = requireParams(context, inviteIdParamsSchema);
    await service.revokeInvite(context.get("caller"), params.id);
    return context.body(null, 204);
  });
}

export interface PublicInviteRouteDeps {
  invites: Pick<InviteStore, "peekInvite" | "acceptInvite">;
  identity: Pick<IdentityStore, "findWorkspace">;
  /** Absent: passwords are taken to be open; the store still decides. */
  loginSettings?: Pick<LoginSettingsStore, "read">;
  /** The login's instance: a wrong password here is a guess at that account. */
  passwords: PasswordChecks;
  logger?: StructuredLogger;
}

const ACCEPT_REFUSED = "Invite token or password is invalid";

function inviteExpired(): SessionServiceError {
  return new SessionServiceError(
    "INVITE_EXPIRED",
    "This invite was revoked, replaced or has expired",
  );
}

const inviteUnusable = () =>
  new SessionServiceError("INVITE_EXPIRED", "This invite cannot be used");

function inviteUsed(): SessionServiceError {
  return new SessionServiceError("INVITE_USED", "This invite was already used");
}

/** The invite is untouched: it is taken through a provider instead. */
function passwordClosed(): SessionServiceError {
  return new SessionServiceError(
    "FORBIDDEN",
    "Password sign-in is closed; accept the invite through a login provider",
    undefined,
    { reason_code: "password_login_closed" },
  );
}

/** Enough of an address for its owner to know it, whatever its length. */
function emailHint(email: string): string {
  const at = email.lastIndexOf("@");
  return `${[...email.slice(0, at)][0] ?? ""}***${email.slice(at)}`;
}

// The local part may be longer than a display name is allowed to be.
function defaultDisplayName(email: string): string {
  return clampDisplayName(email.split("@")[0] || email);
}

/** Mounted outside the auth middleware (public allowlist). */
export function registerPublicInviteRoutes(
  router: ApiRouter,
  deps: PublicInviteRouteDeps,
) {
  router.post("/invites/check", ingestThenStopClock);
  serve(router, invitesApi, {
    checkInvite: async ({ context, readBody }) => {
      await deps.passwords.admitTokenRequest(deps.passwords.clientOf(context));
      const { token } = await readBody();
      const peek = await deps.invites.peekInvite(hashWebSessionToken(token));
      const workspace =
        peek.outcome === "pending"
          ? await deps.identity.findWorkspace(peek.workspaceId)
          : null;
      // One answer for every link that cannot be used.
      if (peek.outcome !== "pending" || !workspace) throw inviteUnusable();
      context.header("Cache-Control", "no-store");
      return {
        workspace_name: workspace.name,
        email_hint: emailHint(peek.email),
      };
    },
  });

  apiRoute(router, "acceptInvite", ingestThenStopClock, async (context) => {
    // It sets the session cookie, so it needs the login CSRF checks.
    const violation = browserRequestViolation(context);
    if (violation) {
      throw new SessionServiceError("FORBIDDEN", `Refused: ${violation}`);
    }
    const client = deps.passwords.clientOf(context);
    await deps.passwords.admitTokenRequest(client);
    const body = await parseJsonBody(context, acceptInviteRequestSchema);
    const tokenHash = hashWebSessionToken(body.token);
    // An unknown token is a 256-bit guess, so it keeps no failure window
    // (the network's request window above counts it); it answers like a
    // revoked one.
    const peek = await deps.invites.peekInvite(tokenHash);
    if (peek.outcome !== "pending") {
      throw peek.outcome === "used" ? inviteUsed() : inviteExpired();
    }
    const { password } = body;
    const existing = peek.existingUser;
    // Before the password is looked at, and for everyone, the primary
    // owner included (hence nobody's id): closed is closed whoever the
    // invite is for and whatever was typed, so the answer, the lockout and
    // the time taken say neither who the primary owner is nor whether the
    // password was right. The store decides again under its lock.
    if (await passwordClosedTo(deps.loginSettings, null)) {
      throw passwordClosed();
    }
    let account: AcceptInviteInput["account"];
    // The existing account's guess, counted until the invite is accepted.
    let reservation: PasswordReservation | undefined;
    if (existing) {
      const guessed = await deps.passwords.guess(peek.email, client, () =>
        verifyPassword(password, existing.passwordHash),
      );
      reservation = guessed.reservation;
      if (!guessed.value) {
        deps.logger?.info("Invite accept refused: wrong password");
        throw new SessionServiceError("UNAUTHORIZED", ACCEPT_REFUSED);
      }
      account = {
        kind: "existing",
        userId: existing.id,
        verifiedPasswordHash: existing.passwordHash,
      };
    } else {
      account = {
        kind: "new",
        userId: randomUUID(),
        passwordHash: await deps.passwords.hashing(() =>
          hashPassword(password),
        ),
        displayName: body.display_name ?? defaultDisplayName(peek.email),
        loginMethodId: randomUUID(),
      };
    }
    const sessionToken = generateWebSessionToken();
    const result = await deps.invites
      .acceptInvite({
        tokenHash,
        account,
        session: webSessionInput(context, sessionToken),
        receiptId: randomUUID(),
        requestId: context.get("requestId"),
      })
      .catch((error: unknown) => {
        // An outage is not a guess.
        reservation?.release();
        throw error;
      });
    if (result.outcome === "accepted") {
      await reservation?.succeeded();
    } else if (
      result.outcome !== "account_changed" &&
      result.outcome !== "password_closed"
    ) {
      // Refused for a reason no password decides. The two above stay
      // counted, as a sign-in the store refuses does: a right password
      // clears the failures before it only by getting in.
      reservation?.release();
    }
    switch (result.outcome) {
      case "expired":
        throw inviteExpired();
      case "used":
        throw inviteUsed();
      case "account_changed":
        // A reset, a disable or a second redemption landed after the check.
        throw new SessionServiceError("UNAUTHORIZED", ACCEPT_REFUSED);
      case "password_closed":
        // Closed after the check above. The invite is untouched.
        throw passwordClosed();
    }
    const workspace = await deps.identity.findWorkspace(result.workspaceId);
    if (!workspace) throw new Error("accepted invite has no workspace");
    deps.logger?.info("Invite accepted", {
      user_id: result.userId,
      workspace_id: result.workspaceId,
      new_account: account.kind === "new",
    });
    setWebSessionCookie(context, sessionToken, result.sessionExpiresAt);
    return jsonWithSchema(context, acceptInviteResponseSchema, {
      user_id: result.userId,
      workspace: workspaceView(workspace),
      role: result.role,
    });
  });
}
