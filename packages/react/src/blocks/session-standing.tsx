import type { SessionDetail as SessionDetailData } from "@werft-ai/contracts";
import {
  SessionStatusLabel,
  sessionStateName,
  useSessionStateReason,
  useShownWait,
  withWaitPlace,
} from "../components/index.ts";
import type { HostState } from "./session-notices.tsx";
import { useBlockText } from "./text.ts";

/**
 * What the session is at, as every list says it, with its place in line; or
 * what the host says in its place.
 */
export function SessionStanding({
  session,
  hostState,
}: {
  readonly session: SessionDetailData;
  readonly hostState?: HostState | undefined;
}) {
  const { t } = useBlockText();
  const state = hostState?.state ?? sessionStateName(session);
  const reason = useSessionStateReason(session);
  // No slot that comes free ends this wait, so only here is it told.
  const unisolated = useShownWait(session) === "waiting_for_isolation";
  const words = hostState
    ? undefined
    : reason
      ? t(`sessions.reason.${reason}`)
      : state === "queued" && unisolated
        ? t("sessions.isolationWait")
        : // The worker says so only once it has lasted.
          (state === "queued" || state === "resuming") &&
            session.wait_reason === "fetching_history"
          ? t("sessions.historyFetch")
          : undefined;
  return (
    <SessionStatusLabel
      state={state}
      label={hostState?.words ?? t(`sessions.status.${state}`)}
      reason={
        words &&
        withWaitPlace(
          words,
          state === "queued" ? session.wait_position : undefined,
          {
            at: (place) => t("sessions.waitPlace", { place }),
            past: (counted) => t("sessions.waitPlacePast", { counted }),
          },
        )
      }
      axisLabel={t("sessions.column.status")}
      appearance="dot"
      // The kit's dot and words sit as close as StatusText's.
      className="min-w-0 gap-2 text-description"
    />
  );
}
