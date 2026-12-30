import type { ApiError } from "@werft-ai/client";
import type { ConversationDeleteReason } from "@werft-ai/contracts";
import { reasonKey } from "../components/refusal.ts";
import { errorKey, type MessageKey } from "../i18n/i18n.tsx";
import type { ReauthReason } from "./owner-transfer.ts";

const FLOW_KEY = "ap.conversationDeletion";

/** The deletion this tab left for a sign-in to book. */
export interface DeletionFlow {
  readonly hiddenId: string;
  readonly reason: ConversationDeleteReason;
  /** Whether what it wrote in memory was to be deleted with it. */
  readonly memory: boolean;
}

/** Kept under the `state` of that sign-in, so its callback, and no other, ends where it began. */
export function keepDeletionFlow(state: string, flow: DeletionFlow): void {
  try {
    sessionStorage.setItem(FLOW_KEY, JSON.stringify({ state, ...flow }));
  } catch {
    // Without it a refused callback leads back to the login page.
  }
}

export function readDeletionFlow(
  state: string | undefined,
): DeletionFlow | null {
  try {
    const kept = JSON.parse(sessionStorage.getItem(FLOW_KEY) ?? "null");
    return kept?.state && kept.state === state
      ? {
          hiddenId: kept.hiddenId,
          reason: kept.reason,
          memory: kept.memory !== false,
        }
      : null;
  } catch {
    return null;
  }
}

export function forgetDeletionFlow(): void {
  try {
    sessionStorage.removeItem(FLOW_KEY);
  } catch {
    // Nothing to forget where nothing could be kept.
  }
}

/** The refusal whose last way on is written in the docs. */
export const METHOD_UNCONFIRMED: MessageKey =
  "hiddenConversations.methodUnconfirmed";

/** The provider does not say when a person signed in: only a password will do. */
export const PASSWORD_FIRST: MessageKey = "hiddenConversations.passwordFirst";

const REASONS: Readonly<Record<ReauthReason | "sessions_changed", MessageKey>> =
  {
    sessions_changed: "hiddenConversations.sessionsChanged",
    login_time_missing: PASSWORD_FIRST,
    login_time_stale: "loginMethods.notSignedInAgain",
    other_account: "workspace.transfer.otherAccount",
    domain_not_allowed: "hiddenConversations.domain",
    password_required: "workspace.transfer.passwordNow",
    method_unconfirmed: METHOD_UNCONFIRMED,
  };

/** Why signing in again did not book the deletion: refused at the start, or once back. */
export function deletionRefusalKey(
  error: ApiError,
  at: "start" | "callback",
): MessageKey {
  const reason = reasonKey(error, REASONS);
  if (reason) return reason;
  switch (error.code) {
    case "NOT_FOUND":
      return at === "start"
        ? "loginMethods.error.providerOff"
        : "hiddenConversations.moved";
    case "REQUEST_STALE":
      return "hiddenConversations.moved";
    case "FORBIDDEN":
      return "guard.only.owner";
    case "UNAUTHORIZED":
      return "workspace.transfer.unconfirmed";
    default:
      return errorKey(error.code);
  }
}
