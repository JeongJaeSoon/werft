import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { Agent } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Checkbox,
  ConfirmDialog,
  DangerZone,
  DangerZoneRow,
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  Text,
} from "@werft-ai/ui";
import { useRef, useState } from "react";
import { queryKeysOf } from "../../api/queries.ts";
import { refusalText, useRole } from "../../auth/guard.tsx";
import { useAgentAction } from "../../components/agent-access.tsx";
import { OutcomeLine } from "../../components/outcome.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { EmergencyStopRow } from "./emergency-stop.tsx";
import {
  filesIn,
  memoryFilesQuery,
  unplacedQuery,
} from "./memory-files-data.ts";
import { slackAppQuery, slackKey } from "./slack/queries.ts";

export const useCanEmergencyStop = (agent: Pick<Agent, "status">): boolean =>
  useAgentAction("agent.emergency_stop") && agent.status !== "archived";

/**
 * Last in the agent's settings: its emergency stop (or turning it on again)
 * for whoever may stop it, then deleting it for whoever manages it.
 */
export function AgentDangerZone({
  anchor,
  agent,
  manages,
  assistant = false,
}: {
  /** What the page's section links point at. */
  readonly anchor: string;
  readonly manages: boolean;
  /** The workspace's assistant: what goes with it is each person's own. */
  readonly assistant?: boolean;
  readonly agent: Pick<
    Agent,
    "id" | "name" | "status" | "emergency_stop" | "workspace_id"
  >;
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
  const canStop = useCanEmergencyStop(agent);
  const canResume = useAgentAction("agent.emergency_resume");
  const appRead = useQuery({
    ...slackAppQuery(client, agent.id),
    enabled: confirming,
  });
  const slackApp = appRead.data?.slack_app;
  // Only an app known to be of Werft's making is offered.
  const deletableApp =
    slackApp?.state === "created" && slackApp.created_by_token_user !== null
      ? slackApp
      : null;
  const files = useQuery({
    ...memoryFilesQuery(client, agent.id, confirming && !assistant),
    staleTime: 0,
  });
  const unplaced = useQuery({
    ...unplacedQuery(client, agent.id, confirming && !assistant),
    staleTime: 0,
  });
  // Only what this person may read: that there is more is said to everyone,
  // whether or not there is.
  const memoryCount =
    files.data && unplaced.data
      ? filesIn(files.data.folders).length + unplaced.data.files.length
      : 0;
  const [withApp, setWithApp] = useState(false);
  const appDeleted = useRef(false);

  const remove = useMutation<unknown, ApiError>({
    mutationFn: async () => {
      // The app first: nothing reaches it once its agent is gone.
      if (withApp && deletableApp) {
        await unwrap(
          client.DELETE("/v1/workspaces/{id}/slack/apps/{app_id}", {
            params: {
              path: { id: agent.workspace_id, app_id: deletableApp.id },
            },
          }),
        );
        appDeleted.current = true;
      }
      return unwrap(
        client.DELETE("/v1/agents/{id}", {
          params: { path: { id: agent.id } },
        }),
      );
    },
    onMutate: () => {
      setRefused(null);
      appDeleted.current = false;
    },
    onSuccess: async () => {
      setConfirming(false);
      const keys = queryKeysOf(client);
      queryClient.removeQueries({ queryKey: keys.agent(agent.id) });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.agents }),
        queryClient.invalidateQueries({ queryKey: keys.assignedAgents }),
      ]);
      // The list no longer shows it; there is no page left to say more.
      await navigate({ to: "/agents" });
    },
    onError: (error) => {
      setConfirming(false);
      const reason = refusalText(t, error, "agent.manage", role);
      setRefused(
        appDeleted.current
          ? t("agent.deleteOnlyAppDeleted", { reason })
          : reason,
      );
      if (withApp) {
        void queryClient.invalidateQueries({
          queryKey: slackKey(client, agent.id),
        });
      }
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
            canResume={canResume}
            landing={zone}
            onDone={setStopNotice}
          />
        ) : null}
        {manages ? (
          <DangerZoneRow
            stackOnPhone
            title={t("agent.delete")}
            description={t("agent.deleteHint")}
            actionLabel={t("workspace.delete")}
            disabled={remove.isPending}
            onAction={() => {
              setWithApp(false);
              setConfirming(true);
            }}
          />
        ) : null}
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
        // Not before it is known what goes, and whether there is a choice.
        confirmDisabled={
          appRead.isLoading || files.isLoading || unplaced.isLoading
        }
        onConfirm={() => remove.mutate()}
      >
        <div className="flex flex-col gap-2 text-control leading-5">
          {assistant ? <Text>{t("assistant.settings.deleteWhat")}</Text> : null}
          <Text>{t("agent.deleteMemory")}</Text>
          {memoryCount > 0 ? (
            <Text weight="medium">
              {t("agent.deleteMemoryCount", { count: memoryCount })}
            </Text>
          ) : null}
          <Text>{t("agent.deleteOrStop")}</Text>
        </div>
        {deletableApp ? (
          <Field orientation="horizontal">
            <Checkbox
              checked={withApp}
              disabled={remove.isPending}
              onCheckedChange={(checked) => setWithApp(checked === true)}
            />
            <FieldContent>
              <FieldLabel>{t("agent.deleteSlackApp")}</FieldLabel>
              <FieldDescription>
                {t("agent.deleteSlackAppHint")}
              </FieldDescription>
            </FieldContent>
          </Field>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
