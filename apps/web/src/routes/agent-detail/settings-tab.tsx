import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  ActivateAgentResponse,
  AgentDetail,
  SavedSettings,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
  formatSettingLabel,
} from "@werft-ai/ui";
import { type RefObject, useState } from "react";
import { agentQuery, queryKeysOf } from "../../api/queries.ts";
import { useRole } from "../../auth/guard.tsx";
import { agentRefusal } from "../../components/agent-refusal.ts";
import type { Outcome } from "../../components/outcome.tsx";
import { RevisionDiff } from "../../components/revision-diff.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { AgentBasics } from "./basics.tsx";
import {
  AgentBudget,
  BUDGET_ANCHOR,
  budgetWithheld,
  useAgentBudget,
} from "./budget.tsx";
import { AgentDangerZone, useCanEmergencyStop } from "./delete-agent.tsx";
import { AgentDocker } from "./docker.tsx";
import { AgentInstructions } from "./instructions.tsx";
import { AgentIsolation } from "./isolation.tsx";
import { AgentPackages } from "./packages.tsx";
import {
  type Placed,
  PlacedOutcome,
  TabSection,
  TakesFocus,
} from "./placement.tsx";
import { SectionNavLayout } from "./section-nav.tsx";
import { SettingsHistory } from "./settings-history.tsx";
import { AgentSkills } from "./skills.tsx";

/** What the screen showed when its activation lost the race. */
interface Conflict {
  readonly seenRevision: number;
  readonly seenActiveSettingsId: string | null;
}

/** Activating saved settings. */
export function useSettingsActivation({
  detail,
  onOutcome,
  openHistory,
}: {
  readonly detail: AgentDetail;
  readonly onOutcome: (outcome: Outcome | null) => void;
  readonly openHistory: () => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const { agent } = detail;
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const settingsLabel = (settingsId: string | null) => {
    const settings = detail.settings_history.find((r) => r.id === settingsId);
    return settings
      ? t("agent.settingsLabel", {
          settings: formatSettingLabel(settings.label, locale),
          connection: settings.connection_id,
        })
      : t("agent.noActive");
  };
  const rolledBack = (settings: string) =>
    `${t("agent.rolledBack", { settings })} ${t("agent.rollback.settingsKept")}`;

  // A read in flight began before the rollback and would answer with the old
  // values, so it is dropped first. Null when the read fails.
  const readAfterRollback = async () => {
    const options = agentQuery(client, agent.id);
    await queryClient.cancelQueries({ queryKey: options.queryKey });
    return queryClient
      .fetchQuery({ ...options, staleTime: 0, retry: false })
      .catch(() => null);
  };

  const activate = useMutation<
    ActivateAgentResponse,
    ApiError,
    {
      settings: SavedSettings;
      expected: number;
      seenActive: string | null;
    }
  >({
    mutationFn: ({ settings, expected }) =>
      unwrap(
        client.POST("/v1/agents/{id}/activate", {
          params: { path: { id: agent.id } },
          body: { settings_id: settings.id, expected_revision: expected },
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: async (result) => {
      setConflict(null);
      if (result.receipt_id === null) {
        onOutcome({ kind: "notice", text: t("agent.alreadyActive") });
      } else if (result.previous_settings_id === null) {
        // The agent's first settings: publishing, not a rollback.
        await readAfterRollback();
        onOutcome({
          kind: "notice",
          text: t("agent.published", { team: agent.managing_team_name }),
        });
      } else {
        // Every row of the history was in use once, newer or older.
        const after = await readAfterRollback();
        const settings = settingsLabel(result.active_settings_id);
        onOutcome({
          kind: "notice",
          text: after
            ? rolledBack(settings)
            : t("agent.rolledBack.unchecked", { settings }),
        });
      }
      await queryClient.invalidateQueries({
        queryKey: queryKeysOf(client).agents,
      });
    },
    onError: async (error, { settings, expected, seenActive }) => {
      // The server may have committed before the answer was lost, so the
      // outcome is read, never assumed.
      if (error.code === "NETWORK_ERROR") {
        const after = await readAfterRollback();
        const done = after?.agent.active_settings_id === settings.id;
        onOutcome(
          after === null
            ? {
                kind: "error",
                text: t("agent.rollback.unknown", {
                  settings: settingsLabel(settings.id),
                }),
              }
            : done
              ? {
                  kind: "notice",
                  text: rolledBack(settingsLabel(settings.id)),
                }
              : after.agent.activation_revision === expected
                ? {
                    kind: "error",
                    text: `${agentRefusal(t, error, role)} ${t("agent.rollback.kept")}`,
                  }
                : {
                    // The pointer moved but not to the target: this rollback
                    // may have applied and then been replaced.
                    kind: "error",
                    text: t("agent.rollback.movedMeanwhile", {
                      settings: settingsLabel(settings.id),
                    }),
                  },
        );
        await queryClient.invalidateQueries({
          queryKey: queryKeysOf(client).agents,
        });
        return;
      }
      // Someone else moved the pointer since this page loaded. Retrying with
      // a fresh revision would silently undo their choice, so stop and let
      // the person look at what changed first.
      if (error.code === "REVISION_CONFLICT") {
        setConflict({
          seenRevision: expected,
          seenActiveSettingsId: seenActive,
        });
        openHistory();
        return;
      }
      onOutcome({
        kind: "error",
        text: `${agentRefusal(t, error, role)} ${t("agent.rollback.kept")}`,
      });
    },
  });

  return {
    conflict,
    settingsLabel,
    activating: activate.isPending
      ? activate.variables?.settings.id
      : undefined,
    activate: (settings: SavedSettings) =>
      activate.mutate({
        settings,
        expected: agent.activation_revision,
        seenActive: agent.active_settings_id,
      }),
  };
}

export function SettingsTab({
  detail,
  manages,
  shown,
  placed,
  activation,
  onReload,
  historySection,
}: {
  readonly detail: AgentDetail;
  readonly manages: boolean;
  readonly shown: boolean;
  readonly placed: Placed | null;
  readonly activation: ReturnType<typeof useSettingsActivation>;
  readonly onReload: () => void;
  readonly historySection: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useI18n();
  const budget = useAgentBudget(detail.agent.id);
  const stops = useCanEmergencyStop(detail.agent);
  const danger = manages || stops;
  return (
    <SectionNavLayout
      label={t("integrations.sectionNav")}
      groups={[
        {
          items: [
            { id: "set-basic", label: t("agent.basic.title") },
            { id: "set-isolation", label: t("agent.isolation.title") },
            { id: "set-instr", label: t("agent.instructions.title") },
            { id: "set-skills", label: t("agentSkills.title") },
          ],
        },
        {
          label: t("agent.settings.others"),
          items: [
            { id: "set-docker", label: t("agent.docker.title") },
            { id: "set-packages", label: t("agent.packages.title") },
            { id: "set-release", label: t("agent.settingsHistory.title") },
            ...(budgetWithheld(budget)
              ? []
              : [{ id: BUDGET_ANCHOR, label: t("agentBudget.title") }]),
            ...(danger
              ? [{ id: "set-danger", label: t("workspace.danger") }]
              : []),
          ],
        },
      ]}
    >
      <TabSection anchor="set-basic">
        <AgentBasics detail={detail} manages={manages} />
      </TabSection>
      <TabSection anchor="set-isolation">
        <AgentIsolation detail={detail} />
      </TabSection>
      <TabSection anchor="set-instr">
        <AgentInstructions detail={detail} historySection={historySection} />
      </TabSection>
      <TabSection anchor="set-skills">
        <AgentSkills agentId={detail.agent.id} />
      </TabSection>
      <TabSection anchor="set-docker">
        <AgentDocker detail={detail} />
      </TabSection>
      <TabSection anchor="set-packages">
        <AgentPackages detail={detail} />
      </TabSection>
      <TabSection
        anchor="set-release"
        ref={historySection}
        label={t("agent.settingsHistory.title")}
      >
        <HistorySection
          detail={detail}
          shown={shown}
          placed={placed}
          activation={activation}
          onReload={onReload}
        />
      </TabSection>
      <AgentBudget agent={detail.agent} />
      {danger ? (
        <AgentDangerZone
          anchor="set-danger"
          agent={detail.agent}
          manages={manages}
        />
      ) : null}
    </SectionNavLayout>
  );
}

function HistorySection({
  detail,
  shown,
  placed,
  activation,
  onReload,
}: {
  readonly detail: AgentDetail;
  readonly shown: boolean;
  readonly placed: Placed | null;
  readonly activation: ReturnType<typeof useSettingsActivation>;
  readonly onReload: () => void;
}) {
  const { t } = useI18n();
  const { agent } = detail;
  const { conflict, settingsLabel } = activation;
  const seenSettings = detail.settings_history.find(
    (settings) => settings.id === conflict?.seenActiveSettingsId,
  );
  const reloaded =
    conflict !== null && agent.activation_revision !== conflict.seenRevision;
  return (
    <SettingsHistory
      detail={detail}
      shown={shown}
      result={
        <>
          <PlacedOutcome placed={placed} at="history" />
          <TakesFocus on={conflict}>
            {conflict ? (
              <Alert asChild variant="red" data-status="conflict" role="alert">
                <section>
                  <AlertTitle asChild>
                    <h3 className="m-0">{t("agent.conflict.title")}</h3>
                  </AlertTitle>
                  <AlertDescription>
                    {reloaded
                      ? t("agent.conflict.reloaded", {
                          seen: settingsLabel(conflict.seenActiveSettingsId),
                          now: settingsLabel(agent.active_settings_id),
                        })
                      : t("agent.conflict.body")}
                  </AlertDescription>
                  {reloaded ? (
                    <RevisionDiff
                      before={
                        detail.versions.find(
                          (v) => v.id === seenSettings?.version_id,
                        )?.card ?? null
                      }
                      after={
                        detail.active_settings
                          ? (detail.versions.find(
                              (v) =>
                                v.id === detail.active_settings?.version_id,
                            )?.card ?? null)
                          : null
                      }
                      beforeLabel={settingsLabel(conflict.seenActiveSettingsId)}
                      afterLabel={settingsLabel(agent.active_settings_id)}
                    />
                  ) : (
                    <AlertActions>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={onReload}
                      >
                        {t("agent.conflict.reload")}
                      </Button>
                    </AlertActions>
                  )}
                </section>
              </Alert>
            ) : null}
          </TakesFocus>
        </>
      }
      activating={activation.activating}
      onActivate={activation.activate}
    />
  );
}
