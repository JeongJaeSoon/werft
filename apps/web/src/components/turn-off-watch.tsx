import { useMutation } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { ConfirmDialog, RefusalNote } from "@werft-ai/ui";
import { useRole } from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { agentRefusal } from "./agent-refusal.ts";
import {
  followedPull,
  onReply,
  onTime,
  WaitNote,
  type Watch,
  waitTitle,
} from "./watched-wait.tsx";

/**
 * Asks once before one thing an agent watches is turned off. It stays open
 * until the server answered and `onDone` read the list again; a refusal shows
 * inside it.
 */
export function TurnOffWatchDialog({
  watch,
  onDone,
  onClose,
  fallbackFocus,
}: {
  readonly watch: Watch;
  /** What the list says once it is off, or that it had ended already. */
  readonly onDone: (notice: string) => Promise<void>;
  readonly onClose: () => void;
  /** Where the keyboard goes once the row and its button are gone. */
  readonly fallbackFocus: () => HTMLElement | null;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const isWait = watch.type === "wait";
  const replies = followedPull(watch) !== null;
  const turnOff = useMutation<
    { receipt_id: string | null; turn_goes_on?: true },
    ApiError
  >({
    mutationFn: () =>
      watch.type === "wait"
        ? unwrap(
            client.POST("/v1/waits/{wait_id}/cancel", {
              params: { path: { wait_id: watch.wait.id } },
            }),
          )
        : unwrap(
            client.POST("/v1/agents/{id}/follow-ups/{follow_up_id}/cancel", {
              params: {
                path: {
                  // No button opens this for a line without its agent.
                  id: watch.agent_id ?? "",
                  follow_up_id: watch.follow_up.id,
                },
              },
            }),
          ),
    onSuccess: async ({ receipt_id, turn_goes_on }) => {
      const ended = receipt_id === null;
      await onDone(
        t(
          isWait
            ? ended
              ? "waits.off.alreadyEnded"
              : replies
                ? turn_goes_on
                  ? "waits.off.doneRepliesAtWork"
                  : "waits.off.doneReplies"
                : turn_goes_on
                  ? "waits.off.doneAtWork"
                  : "waits.off.done"
            : ended
              ? "agent.followUps.alreadyEnded"
              : "agent.followUps.cancelled",
        ),
      );
      onClose();
    },
  });
  return (
    <ConfirmDialog
      open={true}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(replies ? "waits.off.titleReplies" : "waits.off.title")}
      target={isWait ? waitTitle(t, watch.wait) : watch.follow_up.note}
      consequence={t(
        !isWait
          ? "agent.followUps.cancelBody"
          : replies
            ? "waits.off.bodyReplies"
            : onReply(watch.wait)
              ? "waits.off.bodyReply"
              : onTime(watch.wait)
                ? "waits.off.bodyTime"
                : "waits.off.body",
      )}
      confirmLabel={t(replies ? "waits.off.replies" : "waits.off")}
      cancelLabel={t("common.cancel")}
      busy={turnOff.isPending}
      onConfirm={() => turnOff.mutate()}
      fallbackFocus={fallbackFocus}
    >
      {watch.type === "wait" ? <WaitNote wait={watch.wait} /> : null}
      {turnOff.error ? (
        <RefusalNote>{agentRefusal(t, turnOff.error, role)}</RefusalNote>
      ) : null}
    </ConfirmDialog>
  );
}
