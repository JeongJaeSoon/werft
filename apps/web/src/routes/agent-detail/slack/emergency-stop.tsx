import { useMutation, useQueryClient } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DisabledReason,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  focusBack,
  formatTableDateTime,
  RefusalNote,
  Text,
  Textarea,
} from "@werft-ai/ui";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useI18n } from "../../../i18n/i18n.tsx";
import { slackKey } from "./queries.ts";
import { saveBinding } from "./save-binding.ts";
import { type Binding, slackFailure } from "./shared.ts";

/** contracts' emergency-stop reason max; apps/web imports contracts as types only. */
const REASON_MAX = 500;

/** What the dialog is for: stopping a channel, or turning a stopped one on. */
export type EmergencyStopTarget = {
  readonly kind: "stop" | "resume";
  readonly row: Binding;
  readonly name: string;
  /** The menu's button, which takes the focus back once the dialog closes. */
  readonly opener?: HTMLElement | null;
} | null;

/** Who stopped a channel, when and why: the row's line while it holds. */
export function EmergencyStopLine({ row }: { readonly row: Binding }) {
  const { t, locale } = useI18n();
  const stop = row.emergency_stop;
  if (!stop) return null;
  const at = formatTableDateTime(stop.stopped_at, locale);
  return (
    <Text as="span" variant="sub" className="[overflow-wrap:anywhere]">
      {stop.stopped_by
        ? t("slack.emergencyStop.by", {
            who: stop.stopped_by.name,
            at,
            reason: stop.reason,
          })
        : t("slack.emergencyStop.byUnknown", { at, reason: stop.reason })}
    </Text>
  );
}

export function EmergencyStopDialog({
  agentId,
  target,
  onClose,
  onDone,
}: {
  readonly agentId: string;
  readonly target: EmergencyStopTarget;
  readonly onClose: () => void;
  /** Said once the write is in: what was stopped, or that it is on again. */
  readonly onDone: (message: string) => void;
}) {
  // Kept past the close, when the target is already gone.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (target) opener.current = target.opener ?? null;
  }, [target]);
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        onCloseAutoFocus={(event) => focusBack(opener.current)(event)}
      >
        {target ? (
          <ReasonForm
            key={`${target.kind}:${target.row.id}`}
            agentId={agentId}
            target={target}
            onClose={onClose}
            onDone={onDone}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ReasonForm({
  agentId,
  target,
  onClose,
  onDone,
}: {
  readonly agentId: string;
  readonly target: NonNullable<EmergencyStopTarget>;
  readonly onClose: () => void;
  readonly onDone: (message: string) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const [reason, setReason] = useState("");
  const lengthError =
    reason.trim().length > REASON_MAX
      ? t("slack.emergencyStop.reasonTooLong", { max: REASON_MAX })
      : undefined;
  const { kind, row, name } = target;
  const write = useMutation({
    mutationFn: async (text: string) => {
      if (kind === "stop") {
        const stopped = await unwrap(
          client.POST(
            "/v1/agents/{id}/slack-bindings/{binding_id}/emergency-stop",
            {
              params: { path: { id: agentId, binding_id: row.id } },
              body: { reason: text },
            },
          ),
        );
        return t("slack.emergencyStop.done", {
          channel: name,
          sessions: stopped.stopped.sessions,
          turns: stopped.stopped.turns,
          posts: stopped.stopped.posts,
        });
      }
      if (row.external_surface_id)
        await saveBinding(client, agentId, {
          channel_id: row.external_surface_id,
          mode: "on",
          reason: text,
          // The stop shown above the reason: not one that came since.
          ...(row.emergency_stop
            ? { emergency_stopped_at: row.emergency_stop.stopped_at }
            : {}),
        });
      return t("slack.emergencyStop.resumed", { channel: name });
    },
    onSuccess: (message) => {
      onDone(message);
      onClose();
    },
    // A refusal may mean the row moved (stopped or turned on elsewhere).
    onSettled: () =>
      cache.invalidateQueries({
        queryKey: [...slackKey(client, agentId), "bindings"],
      }),
  });
  const withheld = write.isPending
    ? undefined
    : reason.trim() === ""
      ? t("slack.emergencyStop.reasonRequired")
      : lengthError;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (write.isPending || withheld !== undefined) return;
    write.mutate(reason.trim());
  };
  const stop = kind === "stop";
  return (
    <form onSubmit={submit} className="grid min-w-0 gap-4" noValidate>
      <DialogHeader>
        <DialogTitle>
          {t(
            stop
              ? "slack.emergencyStop.title"
              : "slack.emergencyStop.resumeTitle",
            { channel: name },
          )}
        </DialogTitle>
        <DialogDescription>
          {t(
            stop
              ? "slack.emergencyStop.description"
              : "slack.emergencyStop.resumeDescription",
          )}
        </DialogDescription>
      </DialogHeader>
      {stop ? null : <EmergencyStopLine row={row} />}
      <Field>
        <FieldLabel>{t("slack.emergencyStop.reason")}</FieldLabel>
        <Textarea
          rows={3}
          value={reason}
          readOnly={write.isPending}
          required
          aria-invalid={lengthError ? true : undefined}
          onChange={(event) => setReason(event.target.value)}
        />
        <FieldDescription>
          {t("slack.emergencyStop.reasonHint")}
        </FieldDescription>
        <FieldError>{lengthError}</FieldError>
      </Field>
      {write.error ? (
        <RefusalNote>{slackFailure(write.error, t)}</RefusalNote>
      ) : null}
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline" disabled={write.isPending}>
            {t("slack.emergencyStop.cancel")}
          </Button>
        </DialogClose>
        <DisabledReason mode="control" reason={withheld}>
          <Button
            type="submit"
            variant={stop ? "destructive" : "default"}
            disabled={write.isPending}
            busy={
              write.isPending &&
              t(
                stop
                  ? "slack.emergencyStop.submitting"
                  : "slack.emergencyStop.resumeSubmitting",
              )
            }
          >
            {t(
              stop
                ? "slack.emergencyStop.submit"
                : "slack.emergencyStop.resumeSubmit",
            )}
          </Button>
        </DisabledReason>
      </DialogFooter>
    </form>
  );
}
