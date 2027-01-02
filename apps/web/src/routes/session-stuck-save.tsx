import type { SessionDetail } from "@werft-ai/contracts";
import { Alert, AlertDescription } from "@werft-ai/ui";
import { useI18n } from "../i18n/i18n.tsx";

/** What keeps a drain from its end though the work itself is over. */
const UNSAVED: ReadonlySet<string> = new Set([
  "mirror_error",
  "checkpoint_unavailable",
]);

/**
 * Said while a pause or a close cannot end because the work is not saved: a
 * turn or a request that holds it up is told where it stands. `stops` is
 * whether the viewer may emergency-stop the session; each way to end it now is
 * named only to who has its button, with what it leaves behind.
 */
export function SessionStuckSave({
  session,
  stops,
}: {
  readonly session: SessionDetail;
  readonly stops: boolean;
}) {
  const { t } = useI18n();
  const { attention } = session;
  if (
    (attention?.code !== "PAUSE_BLOCKED" &&
      attention?.code !== "CLOSE_BLOCKED") ||
    !UNSAVED.has(attention.reason)
  ) {
    return null;
  }
  const closes = attention.code === "CLOSE_BLOCKED";
  const ends =
    session.controllable !== false &&
    session.available_actions?.includes("terminate") === true;
  const said = [
    t(closes ? "session.stuck.close" : "session.stuck.pause"),
    // Nothing of a run whose record lost a part can be saved any more.
    attention.reason === "mirror_error" ? null : t("session.stuck.retrying"),
    stops ? t("session.stuck.storage") : t("session.stuck.tellOwner"),
    closes
      ? ends
        ? t("session.stuck.end", { action: t("session.control.terminate") })
        : null
      : stops
        ? t("session.stuck.stop", { action: t("session.estop.action") })
        : null,
  ];
  return (
    <Alert variant="amber" role="status" data-status="session-stuck-save">
      <AlertDescription>
        {said.filter((one) => one !== null).join(" ")}
      </AlertDescription>
    </Alert>
  );
}
