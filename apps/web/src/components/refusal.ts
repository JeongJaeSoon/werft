import type { ApiError } from "@werft-ai/client";
import { type ManagedPermission, refusalText } from "../auth/guard.tsx";
import type { MessageKey, Translate } from "../i18n/i18n.tsx";

/** `details.reason_code` of a refused call, as the server sent it. */
export function reasonCode(error: Pick<ApiError, "details">): unknown {
  return (error.details as { reason_code?: unknown } | null)?.reason_code;
}

/** A screen's words for the reason a refusal names; null for one it has none for. */
export function reasonKey(
  error: Pick<ApiError, "details">,
  reasons: Readonly<Record<string, MessageKey>>,
): MessageKey | null {
  const reason = reasonCode(error);
  return typeof reason === "string" && Object.hasOwn(reasons, reason)
    ? (reasons[reason] as MessageKey)
    : null;
}

/** A refused change: the screen's words for its reason, else what any refused change says. */
export function reasonRefusal(
  t: Translate,
  error: ApiError,
  reasons: Readonly<Record<string, MessageKey>>,
  permission: ManagedPermission,
  role: string | undefined,
): string {
  const key = reasonKey(error, reasons);
  return key ? t(key) : refusalText(t, error, permission, role);
}
