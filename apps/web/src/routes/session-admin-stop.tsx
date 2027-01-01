import { useQuery } from "@tanstack/react-query";
import type { AgentDetail, SessionSummary } from "@werft-ai/contracts";
import { agentQuery, ENDED_ADMISSION_STATES } from "@werft-ai/core";
import { useAdminTerminateSession, useWerft } from "@werft-ai/react";
import {
  ConfirmDialog,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  formatTableDateTime,
  RefusalNote,
  RowMenuItem,
  Text,
  Textarea,
} from "@werft-ai/ui";
import { useId, useState } from "react";
import { useCan, useHasPermission } from "../auth/guard.tsx";
import type { MenuPart } from "../components/conversation-menu.tsx";
import { errorKey, useI18n } from "../i18n/i18n.tsx";
import {
  NewSessionButton,
  useNewSessionStart,
} from "./agent-detail/new-session.tsx";
import { SessionStopBand } from "./session-stop-band.tsx";

/** contracts justificationSchema's max; apps/web imports contracts as types only. */
const REASON_MAX = 1000;

/**
 * An owner's stop in the menu of a session's row: for whoever may list every
 * session of the workspace, on a session still open that no owner stopped.
 */
export function useAdminStop(session: SessionSummary): MenuPart {
  const { t } = useI18n();
  const [asking, setAsking] = useState(false);
  const listsAll = useHasPermission("session.workspace_list");
  const controls = useCan("sessions:control");
  const permitted = listsAll && controls;
  const open =
    !ENDED_ADMISSION_STATES.includes(session.admission_state) &&
    !session.termination;
  if (!permitted || !open) return { item: undefined, dialog: null };
  return {
    item: (close) => (
      <RowMenuItem
        onSelect={() => {
          close()?.focus();
          setAsking(true);
        }}
      >
        {t("sessionList.adminStop")}
      </RowMenuItem>
    ),
    dialog: (
      <AdminStopDialog session={session} open={asking} setOpen={setAsking} />
    ),
  };
}

function AdminStopDialog({
  session,
  open,
  setOpen,
}: {
  readonly session: SessionSummary;
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const max = REASON_MAX.toLocaleString(locale);
  const fieldId = useId();
  const hintId = useId();
  const stop = useAdminTerminateSession(session.id);
  const [reason, setReason] = useState("");
  const lengthError =
    reason.trim().length > REASON_MAX
      ? t("session.adminStop.reasonTooLong", { max })
      : undefined;
  // A title withheld or never given would say nothing: the id names the row.
  const name = t("sessionList.adminStop.label", {
    name: session.title ?? session.id,
  });
  const confirm = () => {
    if (stop.isPending) return;
    stop.mutate(
      { revision: session.revision, justification: reason.trim() },
      { onSuccess: () => setOpen(false) },
    );
  };
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!stop.isPending) setOpen(next);
      }}
      title={name}
      consequence={
        // Spans, as the description is a paragraph itself.
        <span className="flex flex-col gap-2">
          <span>{t("session.adminStop.what")}</span>
          <span>{t("session.adminStop.undo")}</span>
          <span>{t("session.adminStop.who")}</span>
        </span>
      }
      confirmLabel={t("sessionList.adminStop")}
      busyLabel={t("session.adminStop.submitting")}
      cancelLabel={t("session.adminStop.cancel")}
      tone="danger"
      role="alertdialog"
      // Marked important: the shared dialog's own size is not a utility. The
      // two buttons stay side by side on a phone, as the design draws them.
      className="w-full! md:p-6! sm:max-w-130 [&_[data-slot=dialog-footer]]:flex-row [&_[data-slot=dialog-footer]]:justify-end"
      busy={stop.isPending}
      confirmReason={
        reason.trim() === ""
          ? t("session.adminStop.reasonRequired")
          : lengthError
      }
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
          aria-invalid={lengthError ? true : undefined}
          onChange={(event) => setReason(event.target.value)}
        />
        <FieldDescription id={hintId}>
          {t("session.adminStop.reasonHint", { max })}
        </FieldDescription>
        <FieldError>{lengthError}</FieldError>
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
        <RefusalNote>{t(errorKey(stop.error.code))}</RefusalNote>
      ) : null}
    </ConfirmDialog>
  );
}

/**
 * A session an owner stopped: what its requester reads, then that it was an
 * owner's stop and when. Not who: the owner's name is not the session's
 * viewers' to see. The way on is a new session with the same agent.
 */
export function AdminStopNotice({
  session,
  goesOnHere = false,
}: {
  readonly session: SessionSummary;
  /** The message box under it takes the reader on: no button does. */
  readonly goesOnHere?: boolean;
}) {
  const { t, locale } = useI18n();
  const stop = session.termination;
  if (!stop) return null;
  return (
    <SessionStopBand
      role="status"
      title={t("session.adminStop.notice", { reason: stop.reason })}
      meta={t("session.adminStop.meta", {
        at: formatTableDateTime(stop.at, locale, { now: Date.now() }),
      })}
      action={
        session.agent && !goesOnHere ? (
          <NewSessionWith agentId={session.agent.id} />
        ) : null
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
      audience={detail.agent}
      inBand={true}
    />
  );
}
