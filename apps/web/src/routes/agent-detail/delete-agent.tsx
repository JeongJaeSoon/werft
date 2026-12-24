import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { Agent } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { ConfirmDialog, DangerZone, DangerZoneRow } from "@werft-ai/ui";
import { useRef, useState } from "react";
import { queryKeysOf } from "../../api/queries.ts";
import { refusalText, useRole } from "../../auth/guard.tsx";
import { useAdministersAgent } from "../../components/agent-access.tsx";
import { OutcomeLine } from "../../components/outcome.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { EmergencyStopRow, useCanEmergencyStop } from "./emergency-stop.tsx";

/**
 * Last in the agent's settings, for whoever manages it: its emergency stop
 * (or turning it on again), then deleting it.
 */
export function AgentDangerZone({
  anchor,
  agent,
}: {
  /** What the page's section links point at. */
  readonly anchor: string;
  readonly agent: Agent;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const role = useRole();
  const [confirming, setConfirming] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [stopNotice, setStopNotice] = useState<string | null>(null);
  const zone = useRef<HTMLElement>(null);
  const canStop =
    useCanEmergencyStop(useAdministersAgent()) && agent.status !== "archived";

  const remove = useMutation<unknown, ApiError>({
    mutationFn: () =>
      unwrap(
        client.DELETE("/v1/agents/{id}", {
          params: { path: { id: agent.id } },
        }),
      ),
    onMutate: () => setRefused(null),
    onSuccess: async () => {
      setConfirming(false);
      const keys = queryKeysOf(client);
      queryClient.removeQueries({ queryKey: keys.agent(agent.id) });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.agents }),
        queryClient.invalidateQueries({ queryKey: keys.administeredAgents }),
      ]);
      // The list no longer shows it; there is no page left to say more.
      await navigate({ to: "/agents" });
    },
    onError: (error) => {
      setConfirming(false);
      setRefused(refusalText(t, error, "agent.manage", role));
    },
  });

  return (
    <>
      <OutcomeLine
        outcome={refused === null ? null : { kind: "error", text: refused }}
      />
      <OutcomeLine
        outcome={
          stopNotice === null ? null : { kind: "notice", text: stopNotice }
        }
      />
      <DangerZone
        id={anchor}
        ref={zone}
        tabIndex={-1}
        className="scroll-mt-4 outline-none"
        title={t("workspace.danger")}
      >
        {canStop ? (
          <EmergencyStopRow
            agent={agent}
            landing={zone}
            onDone={setStopNotice}
          />
        ) : null}
        <DangerZoneRow
          stackOnPhone
          title={t("agent.delete")}
          description={t("agent.deleteHint")}
          actionLabel={t("workspace.delete")}
          disabled={remove.isPending}
          onAction={() => setConfirming(true)}
        />
      </DangerZone>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("agent.deleteTitle", { name: agent.name })}
        consequence={t("agent.deleteConsequence")}
        confirmLabel={t("agent.delete")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={remove.isPending}
        onConfirm={() => remove.mutate()}
      />
    </>
  );
}
