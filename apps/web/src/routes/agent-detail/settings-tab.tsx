import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  ActivateAgentResponse,
  AgentDetail,
  AgentRelease,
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
import { AgentDangerZone } from "./delete-agent.tsx";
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
import { Releases } from "./releases.tsx";
import { SectionNavLayout } from "./section-nav.tsx";
import { AgentSkills } from "./skills.tsx";

/** What the screen showed when its activation lost the race. */
interface Conflict {
  readonly seenRevision: number;
  readonly seenActiveReleaseId: string | null;
}

/** Activating a release. */
export function useReleaseActivation({
  detail,
  onOutcome,
  openRelease,
}: {
  readonly detail: AgentDetail;
  readonly onOutcome: (outcome: Outcome | null) => void;
  readonly openRelease: () => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const { agent } = detail;
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const releaseLabel = (releaseId: string | null) => {
    const release = detail.releases.find((r) => r.id === releaseId);
    return release
      ? t("agent.releaseLabel", {
          release: formatSettingLabel(release.label, locale),
          connection: release.connection_id,
        })
      : t("agent.noActive");
  };
  const rolledBack = (release: string) =>
    `${t("agent.rolledBack", { release })} ${t("agent.rollback.settingsKept")}`;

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
      release: AgentRelease;
      expected: number;
      seenActive: string | null;
    }
  >({
    mutationFn: ({ release, expected }) =>
      unwrap(
        client.POST("/v1/agents/{id}/activate", {
          params: { path: { id: agent.id } },
          body: { release_id: release.id, expected_revision: expected },
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: async (result) => {
      setConflict(null);
      if (result.receipt_id === null) {
        onOutcome({ kind: "notice", text: t("agent.alreadyActive") });
      } else if (result.previous_release_id === null) {
        // The agent's first release: publishing, not a rollback.
        await readAfterRollback();
        onOutcome({
          kind: "notice",
          text: t("agent.published", { team: agent.managing_team_name }),
        });
      } else {
        // Every row of the history was in use once, newer or older.
        const after = await readAfterRollback();
        const release = releaseLabel(result.active_release_id);
        onOutcome({
          kind: "notice",
          text: after
            ? rolledBack(release)
            : t("agent.rolledBack.unchecked", { release }),
        });
      }
      await queryClient.invalidateQueries({
        queryKey: queryKeysOf(client).agents,
      });
    },
    onError: async (error, { release, expected, seenActive }) => {
      // The server may have committed before the answer was lost, so the
      // outcome is read, never assumed.
      if (error.code === "NETWORK_ERROR") {
        const after = await readAfterRollback();
        const done = after?.agent.active_release_id === release.id;
        onOutcome(
          after === null
            ? {
                kind: "error",
                text: t("agent.rollback.unknown", {
                  release: releaseLabel(release.id),
                }),
              }
            : done
              ? {
                  kind: "notice",
                  text: rolledBack(releaseLabel(release.id)),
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
                      release: releaseLabel(release.id),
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
          seenActiveReleaseId: seenActive,
        });
        openRelease();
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
    releaseLabel,
    activating: activate.isPending ? activate.variables?.release.id : undefined,
    activate: (release: AgentRelease) =>
      activate.mutate({
        release,
        expected: agent.activation_revision,
        seenActive: agent.active_release_id,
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
  releaseSection,
}: {
  readonly detail: AgentDetail;
  readonly manages: boolean;
  readonly shown: boolean;
  readonly placed: Placed | null;
  readonly activation: ReturnType<typeof useReleaseActivation>;
  readonly onReload: () => void;
  readonly releaseSection: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useI18n();
  const budget = useAgentBudget(detail.agent.id);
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
            { id: "set-release", label: t("agent.releases.title") },
            ...(budgetWithheld(budget)
              ? []
              : [{ id: BUDGET_ANCHOR, label: t("agentBudget.title") }]),
            ...(manages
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
        <AgentInstructions detail={detail} releaseSection={releaseSection} />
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
        ref={releaseSection}
        label={t("agent.releases.title")}
      >
        <ReleaseSection
          detail={detail}
          shown={shown}
          placed={placed}
          activation={activation}
          onReload={onReload}
        />
      </TabSection>
      <AgentBudget agent={detail.agent} />
      {manages ? (
        <AgentDangerZone anchor="set-danger" agent={detail.agent} />
      ) : null}
    </SectionNavLayout>
  );
}

function ReleaseSection({
  detail,
  shown,
  placed,
  activation,
  onReload,
}: {
  readonly detail: AgentDetail;
  readonly shown: boolean;
  readonly placed: Placed | null;
  readonly activation: ReturnType<typeof useReleaseActivation>;
  readonly onReload: () => void;
}) {
  const { t } = useI18n();
  const { agent } = detail;
  const { conflict, releaseLabel } = activation;
  const seenRelease = detail.releases.find(
    (release) => release.id === conflict?.seenActiveReleaseId,
  );
  const reloaded =
    conflict !== null && agent.activation_revision !== conflict.seenRevision;
  return (
    <Releases
      detail={detail}
      shown={shown}
      result={
        <>
          <PlacedOutcome placed={placed} at="releases" />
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
                          seen: releaseLabel(conflict.seenActiveReleaseId),
                          now: releaseLabel(agent.active_release_id),
                        })
                      : t("agent.conflict.body")}
                  </AlertDescription>
                  {reloaded ? (
                    <RevisionDiff
                      before={
                        detail.versions.find(
                          (v) => v.id === seenRelease?.version_id,
                        )?.card ?? null
                      }
                      after={
                        detail.active_release
                          ? (detail.versions.find(
                              (v) => v.id === detail.active_release?.version_id,
                            )?.card ?? null)
                          : null
                      }
                      beforeLabel={releaseLabel(conflict.seenActiveReleaseId)}
                      afterLabel={releaseLabel(agent.active_release_id)}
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
