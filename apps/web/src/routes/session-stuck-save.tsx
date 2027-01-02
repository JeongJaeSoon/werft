import {
  type SaveBlockKind,
  type SessionDetail,
  saveBlockOf,
  saveTriedAgain,
} from "@werft-ai/contracts";
import { Alert, AlertDescription } from "@werft-ai/ui";
import { useI18n } from "../i18n/i18n.tsx";

/** What keeps a drain from its end though the work itself is over. */
const UNSAVED: ReadonlySet<string> = new Set([
  "mirror_error",
  "checkpoint_unavailable",
]);

/** Causes the server's storage may be behind; the rest are in the workspace. */
const STORAGE: ReadonlySet<SaveBlockKind> = new Set(["storage", "unknown"]);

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
  const { t, locale } = useI18n();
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
  const { durability } = session;
  const block = saveBlockOf(
    durability.checkpoint_pending_reason,
    durability.checkpoint_pending_cause,
  );
  const said = [
    t(closes ? "session.stuck.close" : "session.stuck.pause"),
    block?.kind === "program_running" ? t("session.stuck.program") : null,
    // Nothing of a run whose record lost a part can be saved any more.
    attention.reason === "mirror_error" || !saveTriedAgain(block)
      ? null
      : t("session.stuck.retrying"),
    !stops
      ? t("session.stuck.tellOwner")
      : block === null || STORAGE.has(block.kind)
        ? t("session.stuck.storage")
        : null,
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
        {said.filter((one) => one !== null).join(locale === "ja" ? "" : " ")}
      </AlertDescription>
    </Alert>
  );
}
