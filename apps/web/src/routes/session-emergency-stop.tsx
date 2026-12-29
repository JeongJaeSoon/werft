import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  AdminRestoreSessionExecutionResponse,
  AdminRevokeSessionExecutionResponse,
  SessionDetail,
  SessionStopLiftReason,
  SessionStopReason,
} from "@werft-ai/contracts";
import { ENDED_ADMISSION_STATES, sessionQuery } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import type { SessionActionProps } from "@werft-ai/react/blocks";
import { shortSessionId } from "@werft-ai/react/components";
import {
  Button,
  ConfirmDialog,
  Field,
  FieldError,
  FieldLabel,
  formatTableDateTime,
  Input,
  RadioGroup,
  RadioGroupItem,
  RowMenuItem,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import { FormError } from "../components/auth-page.tsx";
import {
  focusReason,
  ReasonChoice,
} from "../components/hidden-conversation.tsx";
import { reasonKey } from "../components/refusal.ts";
import { useNotify } from "../components/toast.tsx";
import {
  errorKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { SessionStopBand } from "./session-stop-band.tsx";

const STOP_REASONS = [
  "secret_exposed",
  "unwanted_work",
  "stop_other",
] as const satisfies readonly SessionStopReason[];
const LIFT_REASONS = [
  "resolved",
  "not_a_problem",
  "lift_other",
] as const satisfies readonly SessionStopLiftReason[];
type Reason = SessionStopReason | SessionStopLiftReason;
const REASON_TEXT = {
  secret_exposed: "session.estop.reason.secret_exposed",
  unwanted_work: "session.estop.reason.unwanted_work",
  stop_other: "session.estop.reason.stop_other",
  resolved: "session.estop.reason.resolved",
  not_a_problem: "session.estop.reason.not_a_problem",
  lift_other: "session.estop.reason.lift_other",
} as const satisfies Record<Reason, MessageKey>;

const isReason = (value: string): value is Reason =>
  Object.hasOwn(REASON_TEXT, value);

type Done =
  | AdminRevokeSessionExecutionResponse
  | AdminRestoreSessionExecutionResponse;
type Act = "stop" | "lift";
type Revocation = NonNullable<SessionDetail["execution_revocation"]>;

const REFUSALS = {
  execution_unconfirmed: "session.estop.settling",
  legacy_binding: "session.estop.legacy",
} as const;

function refusal(t: Translate, error: ApiError): string {
  return t(
    reasonKey(error, REFUSALS) ??
      (error.code === "SESSION_CLOSED"
        ? "session.estop.closed"
        : errorKey(error.code)),
  );
}

/** How often a stopped session is read while its work is still ending. */
const SETTLING_READ_MS = 5_000;

/** Asks why, then stops the session or lifts its stop. */
function StopDialog({
  act,
  sessionId,
  name,
  note,
  onClose,
  onDone,
  onMissing,
}: {
  readonly act: Act;
  readonly sessionId: string;
  readonly name: string;
  /** What else is known of the session or its stop, before the choice. */
  readonly note?: string | undefined;
  readonly onClose: () => void;
  readonly onDone: (state: Done["state"]) => void;
  /** The workspace has no session of this id. */
  readonly onMissing?: () => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const reasons = useRef<HTMLDivElement>(null);
  const [reason, setReason] = useState<Reason | null>(null);
  const [missing, setMissing] = useState(false);
  const write = useMutation<Done, ApiError, Reason>({
    mutationFn: (picked) => {
      const params = { path: { id: sessionId } };
      return (
        act === "stop"
          ? unwrap(
              client.POST("/v1/workspace/sessions/{id}/execution-revocation", {
                params,
                body: { reason: picked as SessionStopReason },
              }),
            )
          : unwrap(
              client.POST("/v1/workspace/sessions/{id}/execution-restore", {
                params,
                body: { reason: picked as SessionStopLiftReason },
              }),
            )
      ) as Promise<Done>;
    },
    // A refusal too: it may mean someone else was first.
    onSettled: () =>
      cache.invalidateQueries({
        queryKey: sessionQuery(client, sessionId).queryKey,
      }),
  });
  const stops = act === "stop";
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open && !write.isPending) onClose();
      }}
      title={t(stops ? "session.estop.title" : "session.estop.liftTitle", {
        name,
      })}
      consequence={
        <span className="flex flex-col gap-2">
          {note === undefined ? null : <span>{note}</span>}
          <span>
            {t(stops ? "session.estop.what" : "session.estop.liftWhat")}
          </span>
          <span>
            {t(stops ? "session.estop.until" : "session.estop.liftGone")}
          </span>
        </span>
      }
      confirmLabel={t(
        stops
          ? write.isPending
            ? "session.estop.submitting"
            : "session.estop.action"
          : write.isPending
            ? "session.estop.lifting"
            : "session.estop.lift",
      )}
      cancelLabel={t("common.cancel")}
      tone={stops ? "danger" : "default"}
      role={stops ? "alertdialog" : "dialog"}
      busy={write.isPending}
      onConfirm={() => {
        if (write.isPending) return;
        if (reason === null) {
          setMissing(true);
          focusReason(reasons.current);
          return;
        }
        write.mutate(reason, {
          onSuccess: ({ state }) => {
            onDone(state);
            onClose();
          },
          onError: (error) => {
            if (error.code === "NOT_FOUND") onMissing?.();
          },
        });
      }}
    >
      <div className="flex flex-col gap-1">
        <Text weight="medium">{t("hiddenConversations.reason")}</Text>
        <ReasonChoice
          ref={reasons}
          choices={(stops ? STOP_REASONS : LIFT_REASONS).map(
            (one) => [one, t(REASON_TEXT[one])] as const,
          )}
          value={reason}
          onChange={(next) => {
            setReason(next);
            setMissing(false);
          }}
          missing={missing}
        />
        <Text variant="meta">
          {t(stops ? "session.estop.kept" : "session.estop.liftKept")}
        </Text>
      </div>
      {write.error ? <FormError>{refusal(t, write.error)}</FormError> : null}
    </ConfirmDialog>
  );
}

/** What a reader is told: a reason chosen from the list is in their language. */
function noticeText(t: Translate, stop: Revocation): string {
  // The words go with the session's content once that is cleaned up.
  if (stop.reason === "") return t("session.estop.noticeBare");
  const reason = isReason(stop.reason)
    ? t(REASON_TEXT[stop.reason])
    : stop.reason;
  return t(
    stop.by === "owner" ? "session.estop.notice" : "session.estop.noticeOther",
    { reason },
  );
}

/**
 * One session's emergency stop: an owner's item to make it, and what the
 * session's page says and withholds while it holds.
 */
export function useSessionEmergencyStop(session: SessionDetail | undefined): {
  /** Undefined for a viewer who may not, and once there is nothing to stop. */
  readonly item:
    | ((close: () => HTMLButtonElement | null) => ReactNode)
    | undefined;
  readonly notice: ReactNode;
  readonly unavailable: SessionActionProps["unavailable"];
  readonly dialog: ReactNode;
} {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const notify = useNotify();
  const stops = useHasPermission("session.execution_revoke");
  // With the session it was opened on, so another one's page never shows it.
  const [open, setOpen] = useState<{ id: string; act: Act } | null>(null);
  const id = session?.id;
  const ended =
    session !== undefined &&
    ENDED_ADMISSION_STATES.includes(session.admission_state);
  const stop = session?.execution_revocation ?? null;
  const settling = stop !== null && !ended && !stop.execution_gone;
  // No event says the stopped run was seen to end.
  useEffect(() => {
    if (!settling || id === undefined) return;
    const timer = setInterval(
      () =>
        void cache.invalidateQueries({
          queryKey: sessionQuery(client, id).queryKey,
          exact: true,
        }),
      SETTLING_READ_MS,
    );
    return () => clearInterval(timer);
  }, [settling, id, cache, client]);

  if (session === undefined || id === undefined) {
    return {
      item: undefined,
      notice: null,
      unavailable: {},
      dialog: null,
    };
  }
  const off = t("session.estop.off");
  const why = t("session.estop.noticeBare");
  return {
    item:
      stops && stop === null && !ended
        ? (close) => (
            <RowMenuItem
              tone="danger"
              onSelect={() => {
                close()?.focus();
                setOpen({ id, act: "stop" });
              }}
            >
              {t("session.estop.action")}
            </RowMenuItem>
          )
        : undefined,
    notice:
      stop === null ? null : (
        <SessionStopBand
          role="status"
          data-status="session-emergency-stopped"
          title={noticeText(t, stop)}
          meta={
            <>
              {t("session.estop.meta", {
                at: formatTableDateTime(stop.at, locale, { now: Date.now() }),
              })}
              {settling ? (
                <span className="block">{t("session.estop.settling")}</span>
              ) : null}
            </>
          }
          action={
            stops && !settling && !ended ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setOpen({ id, act: "lift" })}
              >
                {t("session.estop.lift")}
              </Button>
            ) : null
          }
        />
      ),
    unavailable:
      stop === null
        ? {}
        : { send: off, pause: why, resume: why, restart: why, recover: why },
    dialog:
      open?.id === id ? (
        <StopDialog
          act={open.act}
          sessionId={id}
          name={session.title ?? shortSessionId(id)}
          note={
            open.act === "stop" || stop === null || stop.by === "owner"
              ? undefined
              : t(
                  stop.by === "operator"
                    ? "session.estop.byOperator"
                    : "session.estop.byUnknown",
                )
          }
          onClose={() => setOpen(null)}
          onDone={(state) => {
            // A stop is said by the band it puts on the page.
            if (state !== "revoked")
              notify(
                t(
                  state === "restored"
                    ? "session.estop.lifted"
                    : "session.estop.notStopped",
                ),
              );
          }}
        />
      ) : null,
  };
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * An owner's way to a session by its whole id, one they cannot see too: a
 * session they can see opens on its own page, and any other is stopped or
 * lifted here without a word of what it is.
 */
export function StopSessionById() {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const notify = useNotify();
  const fieldId = useId();
  const field = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<"closed" | "id" | "reason">("closed");
  const [typed, setTyped] = useState("");
  const [act, setAct] = useState<Act>("stop");
  const [wrong, setWrong] = useState<"empty" | "none" | null>(null);
  const id = typed.trim().toLowerCase();
  const look = useMutation<unknown, ApiError, string>({
    mutationFn: (whole) => cache.fetchQuery(sessionQuery(client, whole)),
    onSuccess: (_, whole) => {
      setStep("closed");
      void navigate({ to: "/sessions/$id", params: { id: whole } });
    },
    onError: (error) => {
      if (error.code === "NOT_FOUND") setStep("reason");
    },
  });
  const refuse = (why: "empty" | "none") => {
    setWrong(why);
    field.current?.focus();
  };
  const next = () => {
    if (look.isPending) return;
    if (id === "") refuse("empty");
    else if (!UUID.test(id)) refuse("none");
    else look.mutate(id);
  };
  const failed =
    look.error && look.error.code !== "NOT_FOUND" ? look.error : null;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          setTyped("");
          setAct("stop");
          setWrong(null);
          look.reset();
          setStep("id");
        }}
      >
        {t("session.estop.find")}
      </Button>
      {step === "id" ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open && !look.isPending) setStep("closed");
          }}
          title={t("session.estop.find")}
          consequence={t("session.estop.findWhat")}
          confirmLabel={t("session.estop.next")}
          cancelLabel={t("common.cancel")}
          busy={look.isPending}
          onConfirm={next}
        >
          <form
            noValidate
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              next();
            }}
          >
            <Field>
              <FieldLabel htmlFor={fieldId}>
                {t("session.estop.findId")}
              </FieldLabel>
              <Input
                ref={field}
                id={fieldId}
                className="font-mono"
                autoComplete="off"
                spellCheck={false}
                value={typed}
                readOnly={look.isPending}
                aria-invalid={wrong !== null || undefined}
                onChange={(event) => {
                  setTyped(event.target.value);
                  setWrong(null);
                }}
              />
              <FieldError>
                {wrong === null
                  ? null
                  : t(
                      wrong === "empty"
                        ? "session.estop.findEmpty"
                        : "session.estop.findNone",
                    )}
              </FieldError>
            </Field>
            <RadioGroup
              value={act}
              onValueChange={(picked) => setAct(picked as Act)}
              aria-label={t("session.estop.findDo")}
              className="flex flex-wrap gap-x-6 gap-y-0"
            >
              {(["stop", "lift"] as const).map((one) => (
                <Field
                  key={one}
                  orientation="horizontal"
                  className="min-h-8 w-auto"
                >
                  <RadioGroupItem id={`${fieldId}-${one}`} value={one} />
                  <FieldLabel
                    htmlFor={`${fieldId}-${one}`}
                    className="font-normal"
                  >
                    {t(
                      one === "stop"
                        ? "session.estop.action"
                        : "session.estop.lift",
                    )}
                  </FieldLabel>
                </Field>
              ))}
            </RadioGroup>
            {failed ? <FormError>{t(errorKey(failed.code))}</FormError> : null}
          </form>
        </ConfirmDialog>
      ) : null}
      {step === "reason" ? (
        <StopDialog
          act={act}
          sessionId={id}
          // Whole: the first part alone would not find it again.
          name={id}
          note={t("session.estop.unseen")}
          onClose={() => setStep("closed")}
          onDone={(state) =>
            notify(
              t(
                state === "revoked"
                  ? "session.estop.stoppedById"
                  : state === "restored"
                    ? "session.estop.liftedById"
                    : "session.estop.notStopped",
                { id },
              ),
            )
          }
          onMissing={() => {
            setWrong("none");
            setStep("id");
          }}
        />
      ) : null}
    </>
  );
}
