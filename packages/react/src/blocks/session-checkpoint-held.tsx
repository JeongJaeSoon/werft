import type { SessionDetail as SessionDetailData } from "@werft-ai/contracts";
import { useBlockText } from "./text.ts";

/**
 * A running session whose workspace the worker could not checkpoint keeps
 * its worker until a checkpoint lands (the Slack thread is told once).
 */
export function CheckpointHeld({
  session,
}: {
  readonly session: SessionDetailData;
}) {
  const { t } = useBlockText();
  const reason = session.durability.checkpoint_pending_reason;
  const text =
    session.admission_state !== "active"
      ? null
      : reason === "workspace_too_large"
        ? t("session.checkpointHeld.tooLarge")
        : reason === "publish_failed"
          ? t("session.checkpointHeld.failed")
          : null;
  return text === null ? null : (
    <output
      data-slot="session-checkpoint-held"
      className="rounded-control border border-[var(--werft-tone-attention-border)] bg-card px-3 py-2 text-body"
    >
      {text}
    </output>
  );
}
