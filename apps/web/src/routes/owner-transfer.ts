import type { ApiError } from "@werft-ai/client";
import type { REAUTH_REASONS } from "@werft-ai/contracts";
import { reasonKey } from "../components/refusal.ts";
import { errorKey, type MessageKey } from "../i18n/i18n.tsx";

/**
 * The `state` of the sign-in this tab left for the provider with to hand the
 * primary owner role on, so its callback, and no other, ends where it began.
 */
export const TRANSFER_FLOW_KEY = "ap.primaryOwnerTransfer";

/** What that sign-in came to, carried by the provider callback. */
export interface OwnerTransferResult {
  /** Absent for a role that moved. */
  readonly refused?: MessageKey;
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    readonly ownerTransfer?: OwnerTransferResult;
  }
}

/** The provider does not say when a person signed in: only a password will do. */
export const PASSWORD_FIRST: MessageKey = "workspace.transfer.passwordFirst";

export type ReauthReason = (typeof REAUTH_REASONS)[keyof typeof REAUTH_REASONS];

const REASONS: Readonly<
  Record<
    ReauthReason | "not_eligible" | "new_account_unused" | "no_password",
    MessageKey
  >
> = {
  new_account_unused: "workspace.transfer.newAccount",
  login_time_missing: PASSWORD_FIRST,
  login_time_stale: "loginMethods.notSignedInAgain",
  other_account: "workspace.transfer.otherAccount",
  domain_not_allowed: "workspace.transfer.domain",
  password_required: "workspace.transfer.passwordNow",
  method_unconfirmed: "workspace.transfer.methodUnconfirmed",
  not_eligible: "workspace.transfer.notEligible",
  no_password: "workspace.transfer.cannotEnter",
};

/** Why the role did not move, before leaving for the provider or after. */
export function transferRefusalKey(error: ApiError): MessageKey {
  const reason = reasonKey(error, REASONS);
  if (reason) return reason;
  switch (error.code) {
    case "NOT_FOUND":
      return "loginMethods.error.providerOff";
    case "FORBIDDEN":
      return "workspace.transfer.notOwner";
    case "UNAUTHORIZED":
      return "workspace.transfer.unconfirmed";
    default:
      return errorKey(error.code);
  }
}
