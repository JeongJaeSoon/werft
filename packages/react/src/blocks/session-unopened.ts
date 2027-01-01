import type { SessionDetail } from "@werft-ai/contracts";
import type { BlockText } from "./text.ts";

/** What kept the saved workspace shut, once it is no longer tried by itself. */
type Unopened = Extract<
  NonNullable<SessionDetail["attention"]>,
  { code: "RESTORE_FAILED" }
>;

/** Set while the session waits for a person over a workspace that did not open. */
export function unopenedOf(session: SessionDetail): Unopened | null {
  const { attention } = session;
  return session.admission_state === "recovery_required" &&
    attention?.code === "RESTORE_FAILED" &&
    attention.retry_at === null
    ? attention
    : null;
}

const NO_IMAGE_OPENS: readonly string[] = [
  "incompatible_checkpoint",
  "runtime_retired",
  "unsupported_features",
  "worker_outdated",
];

export function unopenedWords(t: BlockText, unopened: Unopened): string {
  if (unopened.reason === "remote_base_refused")
    return unopened.repository_id === undefined
      ? t("session.unopened.repository")
      : t("session.unopened.attached", { repository: unopened.repository_id });
  return NO_IMAGE_OPENS.includes(unopened.reason)
    ? t("session.unopened.image")
    : t("session.unopened.other", { count: unopened.failures });
}
