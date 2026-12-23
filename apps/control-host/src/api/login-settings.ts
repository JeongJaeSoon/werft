import type {
  ApplyCredentialLifetimesResponse,
  CredentialLifetimeApplyPreview,
  CredentialLifetimesResponse,
  LoginSettingsResponse,
  LoginSettingsView,
  UpdateCredentialLifetimesRequest,
  UpdateCredentialLifetimesResponse,
  UpdateLoginSettingsRequest,
  UpdateLoginSettingsResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  asLoginMethodOwner,
  type Caller,
  type LoginSettingsRecord,
  type LoginSettingsStore,
  requireLoginMethodOwner,
  requireSignInAdmin,
  SessionServiceError,
} from "@werft-ai/platform";

type Refusal =
  | "no_provider"
  | "no_emergency_admin"
  | "locks_out_actor"
  | "not_eligible";

const REFUSED: Record<Refusal, string> = {
  no_provider: "Turn a sign-in provider on before closing password sign-in",
  no_emergency_admin:
    "Name an emergency admin who can sign in with a password first",
  locks_out_actor:
    "You would not get back in: sign in once with a provider that is on first, so it is connected to your account",
  not_eligible:
    "The emergency admin must be an admin who is on and has a password",
};

const refused = (reason: Refusal) =>
  new SessionServiceError("REVISION_CONFLICT", REFUSED[reason], undefined, {
    reason_code: reason,
  });

const viewOf = (record: LoginSettingsRecord): LoginSettingsView => ({
  password_login: record.passwordLogin,
  emergency_admin: record.emergencyAdmin && {
    user_id: record.emergencyAdmin.userId,
    email: record.emergencyAdmin.email,
    display_name: record.emergencyAdmin.displayName,
    eligible: record.emergencyAdmin.eligible,
  },
  enabled_providers: record.enabledProviders,
});

/**
 * The admins' password switch and emergency admin, and how long a sign-in
 * and each kind of API key may live, put on the keys that have no expiry
 * when an admin applies it. Every method re-checks the caller; the
 * store refuses a change that would leave nobody, or the admin asking, a way
 * in.
 */
export function createLoginSettingsAdmin(deps: {
  authorization: AuthorizationPolicy;
  store: LoginSettingsStore;
}) {
  return {
    async read(caller: Caller): Promise<LoginSettingsResponse> {
      const { userId, workspaceId } = await requireSignInAdmin(
        deps.authorization,
        caller,
      );
      const settings = await deps.store.read();
      const candidates = await deps.store.emergencyAdminCandidates(workspaceId);
      return {
        settings: viewOf(settings),
        emergency_admin_candidates: candidates.map((owner) => ({
          user_id: owner.userId,
          email: owner.email,
          display_name: owner.displayName,
        })),
        caller_has_provider_account:
          await deps.store.hasProviderAccount(userId),
      };
    },

    async change(
      caller: Caller,
      change: UpdateLoginSettingsRequest,
    ): Promise<UpdateLoginSettingsResponse> {
      const audit = await requireLoginMethodOwner(deps.authorization, caller);
      const { password_login: value, emergency_admin_user_id: userId } = change;
      // The request schema lets through exactly one of the two.
      if ((value === undefined) === (userId === undefined)) {
        throw new SessionServiceError(
          "BAD_REQUEST",
          "Name exactly one field to change",
        );
      }
      const result = await asLoginMethodOwner(
        deps.authorization,
        caller,
        async () =>
          value !== undefined
            ? deps.store.setPasswordLogin({ value, audit })
            : deps.store.setEmergencyAdmin({ userId: userId as string, audit }),
      );
      if (result.outcome !== "changed" && result.outcome !== "unchanged") {
        throw refused(result.outcome);
      }
      return {
        settings: viewOf(result.settings),
        sessions_revoked:
          result.outcome === "changed" ? result.sessionsRevoked : 0,
      };
    },

    async readLifetimes(caller: Caller): Promise<CredentialLifetimesResponse> {
      await requireSignInAdmin(deps.authorization, caller);
      return { lifetimes: await deps.store.readCredentialLifetimes() };
    },

    async changeLifetimes(
      caller: Caller,
      change: UpdateCredentialLifetimesRequest,
    ): Promise<UpdateCredentialLifetimesResponse> {
      const audit = await requireSignInAdmin(deps.authorization, caller);
      return {
        lifetimes: await deps.store.setCredentialLifetimes({ change, audit }),
        receipt_id: audit.receiptId,
      };
    },

    async previewLifetimeApply(
      caller: Caller,
    ): Promise<CredentialLifetimeApplyPreview> {
      const audit = await requireSignInAdmin(deps.authorization, caller);
      return deps.store.previewCredentialLifetimeApply(audit.workspaceId);
    },

    async applyLifetimes(
      caller: Caller,
    ): Promise<ApplyCredentialLifetimesResponse> {
      const audit = await requireSignInAdmin(deps.authorization, caller);
      return deps.store.applyCredentialLifetimes(audit);
    },
  };
}

export type LoginSettingsAdmin = ReturnType<typeof createLoginSettingsAdmin>;
