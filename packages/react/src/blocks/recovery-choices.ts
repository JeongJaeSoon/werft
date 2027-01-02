import type { SessionDetail } from "@werft-ai/contracts";
import type { RecoveryChoice } from "../sessions.ts";

type RecoveryKey = "abandon" | "retryRestore" | "startFresh";

export const RECOVERY_TEXT = {
  abandon: {
    label: "session.recovery.abandon",
    hint: "session.recovery.abandon.hint",
  },
  retryRestore: {
    label: "session.recovery.retryRestore",
    hint: "session.recovery.retryRestore.hint",
  },
  startFresh: {
    label: "session.recovery.startFresh",
    hint: "session.recovery.startFresh.hint",
  },
} as const satisfies Record<RecoveryKey, { label: string; hint: string }>;

/** Whether the session as read here is waiting on a person's decision. */
export const waitsForDecision = (session: SessionDetail): boolean =>
  session.agent?.archived !== true &&
  // Stopped before its first answer, it goes on from its own notice.
  session.stopped_before_answer == null &&
  // Cut off after its last save, it goes on with the next message.
  session.continues_from_save == null &&
  (session.available_actions !== undefined ||
    session.admission_state === "recovery_required");

/** The decisions a waiting session takes from this reader, in their order. */
export function recoveryChoices(
  session: SessionDetail,
  unknownTurnId: string | null,
  mayRecover: boolean,
): readonly { readonly key: RecoveryKey; readonly choice: RecoveryChoice }[] {
  const { revision } = session;
  // A server that lists what the session takes is believed; for an older one
  // it is read off the session's state.
  const taken = session.available_actions;
  const restoreGivenUp =
    taken?.includes("retry_restore") ??
    (session.attention?.code === "RESTORE_FAILED" &&
      session.attention.retry_at === null);
  const freshOffered =
    taken?.includes("start_fresh") ??
    ((session.attention?.code === "CONTEXT_GAP" && unknownTurnId === null) ||
      (restoreGivenUp &&
        (session.start_fresh_available ?? unknownTurnId === null)));
  const abandonOffered = taken?.includes("abandon") ?? true;
  return [
    ...(unknownTurnId === null || !abandonOffered
      ? []
      : [
          {
            key: "abandon" as const,
            choice: {
              decision: "abandon" as const,
              turnId: unknownTurnId,
              revision,
            },
          },
        ]),
    ...(restoreGivenUp && mayRecover
      ? [
          {
            key: "retryRestore" as const,
            choice: { decision: "retry_restore" as const, revision },
          },
        ]
      : []),
    ...(freshOffered
      ? [
          {
            key: "startFresh" as const,
            choice: { decision: "start_fresh" as const, revision },
          },
        ]
      : []),
  ];
}
