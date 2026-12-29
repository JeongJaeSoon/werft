import { useQuery, useQueryClient } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import type { Agent } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
  DangerZoneRow,
  formatTableDateTime,
  RowAction,
  SettingRow,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, type RefObject, useState } from "react";
import { queryKeysOf } from "../../api/queries.ts";
import { refusalText, useHasPermission, useRole } from "../../auth/guard.tsx";
import { ReasonDialog } from "../../components/reason-dialog.tsx";
import { isolatedLine, useI18n } from "../../i18n/i18n.tsx";

type Stop = NonNullable<Agent["emergency_stop"]>;
type Kind = "stop" | "resume";
type Stoppable = Pick<Agent, "id" | "name" | "status" | "emergency_stop">;

/**
 * The server's rule for both writes: workspace owners (by role) and the
 * agent's own managers. Anyone else is not offered them.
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
  readonly agent: Stoppable;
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
  readonly agent: Stoppable;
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

function EmergencyStopDialog({
  agent,
  kind,
  landing,
  onClose,
  onDone,
}: {
  readonly agent: Stoppable;
  readonly kind: Kind | null;
  readonly landing: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly onDone: (message: string) => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const stop = kind === "stop";
  return (
    <ReasonDialog
      open={kind !== null}
      landing={landing}
      onClose={onClose}
      onDone={onDone}
      title={t(stop ? "agent.estop.title" : "agent.estop.resumeTitle", {
        agent: agent.name,
      })}
      body={
        stop ? (
          <>
            <StopScope agentId={agent.id} />
            <p>{t("agent.estop.new")}</p>
            <p>{t("agent.estop.undo")}</p>
          </>
        ) : (
          <p>{t("agent.estop.resumeBody")}</p>
        )
      }
      record={
        !stop && agent.emergency_stop ? (
          <Text as="p" variant="sub" className="[overflow-wrap:anywhere]">
            {emergencyStopLine(t, locale, agent.emergency_stop)}
          </Text>
        ) : null
      }
      reasonHint={t(
        stop ? "agent.estop.reasonHint" : "agent.estop.resumeReasonHint",
      )}
      notice={
        stop ? (
          <div className="grid gap-1 rounded-md border p-3">
            <Text as="p" variant="sub">
              {t("agent.estop.notice")}
            </Text>
            <Text as="p">{t("agent.estop.noticeText")}</Text>
          </div>
        ) : null
      }
      danger={stop}
      submitLabel={t(stop ? "agent.estop.action" : "agent.estop.resumeAction")}
      pendingLabel={t(
        stop ? "agent.estop.submitting" : "agent.estop.resumeSubmitting",
      )}
      refusal={(error) => refusalText(t, error, "agent.manage", role)}
      write={async (reason) => {
        const path = { params: { path: { id: agent.id } }, body: { reason } };
        if (stop) {
          const done = await unwrap(
            client.POST("/v1/agents/{id}/emergency-stop", path),
          );
          return t("agent.estop.done", done.stopped);
        }
        await unwrap(client.POST("/v1/agents/{id}/reenable", path));
        return t("agent.estop.resumed");
      }}
      reread={() => {
        const keys = queryKeysOf(client);
        return Promise.all([
          cache.invalidateQueries({ queryKey: keys.agent(agent.id) }),
          cache.invalidateQueries({ queryKey: keys.agents }),
        ]);
      }}
    />
  );
}
