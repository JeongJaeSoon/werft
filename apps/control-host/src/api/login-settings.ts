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

type Refusal = "no_provider" | "no_password";

const REFUSED: Record<Refusal, string> = {
  no_provider: "Turn a sign-in provider on before closing password sign-in",
  no_password:
    "Set a password for yourself before closing password sign-in: the primary owner is the one who can still sign in with one",
};

const refused = (reason: Refusal) =>
  new SessionServiceError("REVISION_CONFLICT", REFUSED[reason], undefined, {
    reason_code: reason,
  });

const viewOf = (record: LoginSettingsRecord): LoginSettingsView => ({
  password_login: record.passwordLogin,
  emergency_login: { ready: record.emergencyLogin.ready },
  enabled_providers: record.enabledProviders,
});

/**
 * The password switch, and how long a sign-in and each kind of API key may
 * live, put on the keys that have no expiry when an owner applies it. Every
 * method re-checks the caller; the store refuses a change that would leave
 * nobody a way in.
 */
export function createLoginSettingsAdmin(deps: {
  authorization: AuthorizationPolicy;
  store: LoginSettingsStore;
}) {
  return {
    async read(caller: Caller): Promise<LoginSettingsResponse> {
      await requireSignInAdmin(deps.authorization, caller);
      return { settings: viewOf(await deps.store.read()) };
    },

    async change(
      caller: Caller,
      change: UpdateLoginSettingsRequest,
    ): Promise<UpdateLoginSettingsResponse> {
      const audit = await requireLoginMethodOwner(deps.authorization, caller);
      const result = await asLoginMethodOwner(deps.authorization, caller, () =>
        deps.store.setPasswordLogin({ value: change.password_login, audit }),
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
