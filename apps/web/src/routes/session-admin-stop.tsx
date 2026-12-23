import { useQuery } from "@tanstack/react-query";
import type { AgentDetail, SessionSummary } from "@werft-ai/contracts";
import { agentQuery } from "@werft-ai/core";
import { useAdminTerminateSession, useWerft } from "@werft-ai/react";
import {
  Button,
  ConfirmDialog,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  formatTableDateTime,
  Text,
  Textarea,
} from "@werft-ai/ui";
import { CircleStop } from "lucide-react";
import { useId, useState } from "react";
import { useCan, useHasPermission } from "../auth/guard.tsx";
import { FormError } from "../components/auth-page.tsx";
import { errorKey, useI18n } from "../i18n/i18n.tsx";
import {
  NewSessionButton,
  useNewSessionStart,
} from "./agent-detail/new-session.tsx";
import { SessionStopBand } from "./session-stop-band.tsx";

/** contracts justificationSchema's max; apps/web imports contracts as types only. */
const REASON_MAX = 1000;
/** contracts ENDED_ADMISSION_STATES: a session ended in one of these is not open. */
const ENDED: ReadonlySet<SessionSummary["admission_state"]> = new Set([
  "stopping",
  "stopped",
  "closing",
  "closed",
]);

/**
 * An admin's stop at the end of a session's row: for whoever may list every
 * session of the workspace, on a session still open that no admin stopped.
 */
export function AdminStopButton({
  session,
}: {
  readonly session: SessionSummary;
}) {
  const listsAll = useHasPermission("session.admin_list");
  const controls = useCan("sessions:control");
  const permitted = listsAll && controls;
  const open =
    !ENDED.has(session.admission_state) && !session.admin_termination;
  if (!permitted || !open) return null;
  return <AdminStopDialog session={session} />;
}

function AdminStopDialog({ session }: { readonly session: SessionSummary }) {
  const { t, locale } = useI18n();
  const max = REASON_MAX.toLocaleString(locale);
  const fieldId = useId();
  const hintId = useId();
  const stop = useAdminTerminateSession(session.id);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [blank, setBlank] = useState(false);
  const tooLong = reason.trim().length > REASON_MAX;
  // A title withheld or never given would say nothing: the id names the row.
  const name = t("sessionList.adminStop.label", {
    name: session.title ?? session.id,
  });
  const confirm = () => {
    if (stop.isPending) return;
    const trimmed = reason.trim();
    if (trimmed === "") {
      setBlank(true);
      return;
    }
    if (tooLong) return;
    stop.mutate(
      { revision: session.revision, justification: trimmed },
      { onSuccess: () => setOpen(false) },
    );
  };
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={name}
        title={name}
        onClick={() => setOpen(true)}
      >
        <CircleStop strokeWidth={1.5} aria-hidden="true" />
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={(next) => {
          if (!stop.isPending) setOpen(next);
        }}
        title={name}
        consequence={
          // Spans, as the description is a paragraph itself.
          <span className="flex flex-col gap-2">
            {(["what", "undo", "who"] as const).map((line) => (
              <span key={line}>{t(`session.adminStop.${line}`)}</span>
            ))}
          </span>
        }
        confirmLabel={t(
          stop.isPending
            ? "session.adminStop.submitting"
            : "sessionList.adminStop",
        )}
        cancelLabel={t("session.adminStop.cancel")}
        tone="danger"
        role="alertdialog"
        // Marked important: the shared dialog's own size is not a utility. The
        // two buttons stay side by side on a phone, as the design draws them.
        className="w-[min(32.5rem,calc(100%-2rem))]! p-6! sm:max-w-[32.5rem] [&_[data-slot=dialog-footer]]:flex-row [&_[data-slot=dialog-footer]]:justify-end"
        busy={stop.isPending}
        onConfirm={confirm}
      >
        <Field>
          <FieldLabel htmlFor={fieldId}>
            {t("session.adminStop.reason")}
          </FieldLabel>
          <Textarea
            id={fieldId}
            rows={3}
            className="min-h-21"
            value={reason}
            readOnly={stop.isPending}
            required={true}
            aria-describedby={hintId}
            aria-invalid={blank || tooLong ? true : undefined}
            onChange={(event) => {
              setReason(event.target.value);
              setBlank(false);
            }}
          />
          <FieldDescription id={hintId}>
            {t("session.adminStop.reasonHint", { max })}
          </FieldDescription>
          <FieldError>
            {blank
              ? t("session.adminStop.reasonRequired")
              : tooLong
                ? t("session.adminStop.reasonTooLong", { max })
                : null}
          </FieldError>
        </Field>
        <div
          data-slot="admin-stop-preview"
          className="flex flex-col gap-1 rounded-control border px-3 py-2.5 [overflow-wrap:anywhere]"
        >
          <Text variant="meta">{t("session.adminStop.preview")}</Text>
          <Text>
            {t("session.adminStop.notice", { reason: reason.trim() || "…" })}
          </Text>
        </div>
        {stop.error ? (
          <FormError>{t(errorKey(stop.error.code))}</FormError>
        ) : null}
      </ConfirmDialog>
    </>
  );
}

/**
 * A session an admin stopped: what its requester reads, then that it was an
 * admin's stop and when. Not who: the admin's name is not the session's
 * viewers' to see. The way on is a new session with the same agent.
 */
export function AdminStopNotice({
  session,
}: {
  readonly session: SessionSummary;
}) {
  const { t, locale } = useI18n();
  const stop = session.admin_termination;
  if (!stop) return null;
  return (
    <SessionStopBand
      role="status"
      title={t("session.adminStop.notice", { reason: stop.reason })}
      meta={t("session.adminStop.meta", {
        at: formatTableDateTime(stop.at, locale, { now: Date.now() }),
      })}
      action={
        session.agent ? <NewSessionWith agentId={session.agent.id} /> : null
      }
    />
  );
}

function NewSessionWith({ agentId }: { readonly agentId: string }) {
  const { client } = useWerft();
  // An agent the viewer cannot read leaves the composer's words to say how.
  const agent = useQuery(agentQuery(client, agentId));
  return agent.data ? <NewSessionFrom detail={agent.data} /> : null;
}

function NewSessionFrom({ detail }: { readonly detail: AgentDetail }) {
  return (
    <NewSessionButton
      start={useNewSessionStart(detail)}
      audienceLimited={detail.agent.audience_limited}
      inBand={true}
    />
  );
}
