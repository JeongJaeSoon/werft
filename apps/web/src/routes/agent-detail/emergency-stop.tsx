import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { Agent } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
  DangerZoneRow,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  formatTableDateTime,
  RowAction,
  SettingRow,
  Text,
  Textarea,
} from "@werft-ai/ui";
import {
  type FormEvent,
  type ReactNode,
  type RefObject,
  useRef,
  useState,
} from "react";
import { queryKeysOf } from "../../api/queries.ts";
import { refusalText, useHasPermission, useRole } from "../../auth/guard.tsx";
import { isolatedLine, useI18n } from "../../i18n/i18n.tsx";

/** contracts' emergency-stop reason max; apps/web imports contracts as types only. */
const REASON_MAX = 500;

type Stop = NonNullable<Agent["emergency_stop"]>;
type Kind = "stop" | "resume";

/**
 * The server's rule for both writes: workspace admins (by role) and the
 * agent's own admins. Anyone else is not offered them.
 */
export function useCanEmergencyStop(administers: boolean): boolean {
  return useHasPermission("agent.emergency_stop") || administers;
}

/** Who stopped the agent, when and why. */
export function emergencyStopLine(
  t: ReturnType<typeof useI18n>["t"],
  locale: ReturnType<typeof useI18n>["locale"],
  stop: Stop,
): ReactNode {
  const at = formatTableDateTime(stop.stopped_at, locale, {
    now: Date.now(),
    inSentence: true,
  });
  return stop.stopped_by
    ? isolatedLine(t("agent.estop.by", { at }), {
        who: stop.stopped_by.name,
        reason: stop.reason,
      })
    : isolatedLine(t("agent.estop.byUnknown", { at }), {
        reason: stop.reason,
      });
}

/** Under the agent's header on every tab while the stop holds. */
export function EmergencyStopBanner({
  agent,
  canAct,
  landing,
  onDone,
}: {
  readonly agent: Agent;
  readonly canAct: boolean;
  /** Where the focus goes once turning it on drops the band. */
  readonly landing: RefObject<HTMLElement | null>;
  readonly onDone: (message: string) => void;
}) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const stop = agent.emergency_stop;
  if (!stop || agent.status === "archived") return null;
  return (
    <Alert variant="red" data-status="emergency-stopped">
      <AlertTitle>{t("agent.estop.status")}</AlertTitle>
      <AlertDescription className="[overflow-wrap:anywhere]">
        {emergencyStopLine(t, locale, stop)}
      </AlertDescription>
      {canAct ? (
        <AlertActions>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setOpen(true)}
          >
            {t("agent.estop.resumeAction")}
          </Button>
        </AlertActions>
      ) : null}
      <EmergencyStopDialog
        agent={agent}
        kind={open ? "resume" : null}
        landing={landing}
        onClose={() => setOpen(false)}
        onDone={onDone}
      />
    </Alert>
  );
}

/** The first row of the danger zone: stop the agent, or turn it on again. */
export function EmergencyStopRow({
  agent,
  landing,
  onDone,
}: {
  readonly agent: Agent;
  /** Where the focus goes once the write turns the row into the other one. */
  readonly landing: RefObject<HTMLElement | null>;
  readonly onDone: (message: string) => void;
}) {
  const { t, locale } = useI18n();
  const [kind, setKind] = useState<Kind | null>(null);
  const stop = agent.emergency_stop;
  const dialog = (
    <EmergencyStopDialog
      agent={agent}
      kind={kind}
      landing={landing}
      onClose={() => setKind(null)}
      onDone={onDone}
    />
  );
  if (stop) {
    return (
      <>
        <SettingRow
          stackOnPhone
          title={t("agent.estop.status")}
          description={
            <span className="[overflow-wrap:anywhere]">
              {emergencyStopLine(t, locale, stop)}
            </span>
          }
          actions={
            <RowAction
              variant="outline"
              className="border-border-strong"
              onClick={() => setKind("resume")}
            >
              {t("agent.estop.resumeAction")}
            </RowAction>
          }
        />
        {dialog}
      </>
    );
  }
  return (
    <>
      <DangerZoneRow
        stackOnPhone
        title={t("agent.estop.row")}
        description={t("agent.estop.rowHint")}
        actionLabel={t("agent.estop.action")}
        onAction={() => setKind("stop")}
      />
      {dialog}
    </>
  );
}

function EmergencyStopDialog({
  agent,
  kind,
  landing,
  onClose,
  onDone,
}: {
  readonly agent: Agent;
  readonly kind: Kind | null;
  readonly landing: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly onDone: (message: string) => void;
}) {
  const opener = useRef<HTMLElement | null>(null);
  const done = useRef(false);
  return (
    <Dialog
      open={kind !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-var(--werft-space-8))] overflow-y-auto p-6 sm:max-w-130"
        onOpenAutoFocus={() => {
          const from = document.activeElement;
          opener.current = from instanceof HTMLElement ? from : null;
          done.current = false;
        }}
        // Radix gives the focus back only to a Dialog.Trigger. After the
        // write the button that opened this goes with the row or the band.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          (done.current ? landing.current : opener.current)?.focus();
        }}
      >
        {kind ? (
          <ReasonForm
            key={kind}
            agent={agent}
            kind={kind}
            onClose={onClose}
            onDone={(message) => {
              done.current = true;
              onDone(message);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * What the stop does now, by how much is open. The numbers only inform: until
 * they are read, or when they cannot be, the words stand without them.
 */
function StopScope({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const { data } = useQuery({
    queryKey: [...queryKeysOf(client).agent(agentId), "emergency-stop"],
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/emergency-stop", {
          params: { path: { id: agentId } },
        }),
      ),
    retry: false,
    // Each opening counts again; a count left from the last says nothing.
    gcTime: 0,
  });
  if (!data) return <p>{t("agent.estop.what")}</p>;
  const turns = data.running_turns;
  return (
    <p>
      {t("agent.estop.whatOpen", { open: data.open_sessions })}{" "}
      {turns === 0
        ? t("agent.estop.turnsNone")
        : turns === 1
          ? t("agent.estop.turnsOne")
          : t("agent.estop.turns", { turns })}
    </p>
  );
}

function ReasonForm({
  agent,
  kind,
  onClose,
  onDone,
}: {
  readonly agent: Agent;
  readonly kind: Kind;
  readonly onClose: () => void;
  readonly onDone: (message: string) => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const [reason, setReason] = useState("");
  const [blank, setBlank] = useState(false);
  const tooLong = reason.trim().length > REASON_MAX;
  const stop = kind === "stop";
  const write = useMutation<string, ApiError, string>({
    mutationFn: async (text) => {
      const path = {
        params: { path: { id: agent.id } },
        body: { reason: text },
      };
      if (stop) {
        const done = await unwrap(
          client.POST("/v1/agents/{id}/emergency-stop", path),
        );
        return t("agent.estop.done", done.stopped);
      }
      await unwrap(client.POST("/v1/agents/{id}/reenable", path));
      return t("agent.estop.resumed");
    },
    onSuccess: (message) => {
      onDone(message);
      onClose();
    },
    // A refusal may mean the agent moved (stopped or turned on elsewhere).
    onSettled: () => {
      const keys = queryKeysOf(client);
      return Promise.all([
        cache.invalidateQueries({ queryKey: keys.agent(agent.id) }),
        cache.invalidateQueries({ queryKey: keys.agents }),
      ]);
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (write.isPending) return;
    const trimmed = reason.trim();
    if (trimmed === "") {
      setBlank(true);
      return;
    }
    if (tooLong) return;
    write.mutate(trimmed);
  };
  return (
    <form
      onSubmit={submit}
      className="grid min-w-0 grid-cols-1 gap-4"
      noValidate
    >
      <DialogHeader className="text-left">
        <DialogTitle className="[overflow-wrap:anywhere]">
          {t(stop ? "agent.estop.title" : "agent.estop.resumeTitle", {
            agent: agent.name,
          })}
        </DialogTitle>
        <DialogDescription asChild>
          <div className="grid gap-1.5">
            {stop ? (
              <>
                <StopScope agentId={agent.id} />
                <p>{t("agent.estop.new")}</p>
                <p>{t("agent.estop.undo")}</p>
              </>
            ) : (
              <p>{t("agent.estop.resumeBody")}</p>
            )}
          </div>
        </DialogDescription>
      </DialogHeader>
      {!stop && agent.emergency_stop ? (
        <Text as="p" variant="sub" className="[overflow-wrap:anywhere]">
          {emergencyStopLine(t, locale, agent.emergency_stop)}
        </Text>
      ) : null}
      {/* An error is the line's to say, not the label's and the border's too. */}
      <Field className="data-[invalid=true]:text-foreground">
        <FieldLabel>{t("agent.estop.reason")}</FieldLabel>
        <Textarea
          className="min-h-21 aria-invalid:border-input"
          rows={3}
          value={reason}
          readOnly={write.isPending}
          required
          aria-invalid={blank || tooLong ? true : undefined}
          onChange={(event) => {
            setReason(event.target.value);
            setBlank(false);
          }}
        />
        <FieldDescription>
          {t(stop ? "agent.estop.reasonHint" : "agent.estop.resumeReasonHint")}
        </FieldDescription>
        <FieldError className="text-control">
          {blank
            ? t("agent.estop.reasonRequired")
            : tooLong
              ? t("agent.estop.reasonTooLong", { max: REASON_MAX })
              : null}
        </FieldError>
      </Field>
      {stop ? (
        <div className="grid gap-1 rounded-md border p-3">
          <Text as="p" variant="sub">
            {t("agent.estop.notice")}
          </Text>
          <Text as="p">{t("agent.estop.noticeText")}</Text>
        </div>
      ) : null}
      {write.error ? (
        <FieldError>
          {refusalText(t, write.error, "agent.manage", role)}
        </FieldError>
      ) : null}
      {/* Side by side on a phone too, as the design draws them. */}
      <DialogFooter className="flex-row justify-end">
        <DialogClose asChild>
          <Button type="button" variant="outline" disabled={write.isPending}>
            {t("common.cancel")}
          </Button>
        </DialogClose>
        <Button
          type="submit"
          variant={stop ? "destructive" : "default"}
          disabled={write.isPending}
        >
          {write.isPending
            ? t(
                stop
                  ? "agent.estop.submitting"
                  : "agent.estop.resumeSubmitting",
              )
            : t(stop ? "agent.estop.action" : "agent.estop.resumeAction")}
        </Button>
      </DialogFooter>
    </form>
  );
}
