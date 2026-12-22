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
} from "@werft-ai/ui";
import { type RefObject, useEffect, useRef, useState } from "react";
import { agentQuery, queryKeysOf } from "../../api/queries.ts";
import { useRole } from "../../auth/guard.tsx";
import { PreviewDialog } from "../../components/agent-preview.tsx";
import { agentRefusal } from "../../components/agent-refusal.ts";
import type { Outcome } from "../../components/outcome.tsx";
import { RevisionDiff } from "../../components/revision-diff.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { AgentBudget } from "./budget.tsx";
import { CardEditor } from "./card-editor.tsx";
import { CredentialUnbound, unboundRefs } from "./credentials.tsx";
import { AgentDangerZone } from "./delete-agent.tsx";
import { AgentDocker } from "./docker.tsx";
import { EffectiveBehavior } from "./effective-behavior.tsx";
import { AgentInstructions } from "./instructions.tsx";
import { CardSummary } from "./overview.tsx";
import { AgentPackages } from "./packages.tsx";
import {
  type Place,
  type Placed,
  PlacedOutcome,
  TabSection,
  TakesFocus,
} from "./placement.tsx";
import { Releases } from "./releases.tsx";
import { rolledBackText } from "./rollback-preview.ts";
import { AgentSkills } from "./skills.tsx";
import { AgentWorkspaceMcp } from "./workspace-mcp.tsx";

/** What the screen showed when its activation lost the race. */
interface Conflict {
  readonly seenRevision: number;
  readonly seenActiveReleaseId: string | null;
}

/**
 * Activating a release. Its state outlives the settings tab: the permissions
 * tab reads the credential names a refused activation found unbound.
 */
export function useReleaseActivation({
  detail,
  onOutcome,
  openRelease,
}: {
  readonly detail: AgentDetail;
  readonly onOutcome: (outcome: Outcome | null) => void;
  readonly openRelease: () => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const { agent } = detail;
  const [conflict, setConflict] = useState<Conflict | null>(null);
  // The names the last refused activation found unbound.
  const [unbound, setUnbound] = useState<readonly string[] | null>(null);
  const releaseLabel = (releaseId: string | null) => {
    const release = detail.releases.find((r) => r.id === releaseId);
    return release
      ? t("agent.releaseLabel", {
          release: release.label,
          connection: release.connection_id,
        })
      : t("agent.noActive");
  };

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
    onMutate: () => {
      onOutcome(null);
      setUnbound(null);
    },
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
            ? rolledBackText(t, release)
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
                  text: rolledBackText(t, releaseLabel(release.id)),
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
      const missing = unboundRefs(error, detail);
      if (missing) {
        setUnbound(missing);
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
    unbound,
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
  outcomeAt,
  activation,
  onReload,
  onGoCredentials,
  releaseSection,
}: {
  readonly detail: AgentDetail;
  readonly manages: boolean;
  readonly shown: boolean;
  readonly placed: Placed | null;
  readonly outcomeAt: (at: Place) => (outcome: Outcome | null) => void;
  readonly activation: ReturnType<typeof useReleaseActivation>;
  readonly onReload: () => void;
  readonly onGoCredentials: () => void;
  readonly releaseSection: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useI18n();
  return (
    <>
      <TabSection anchor="set-basic">
        <CardSection
          detail={detail}
          manages={manages}
          placed={placed}
          onOutcome={outcomeAt("card")}
        />
      </TabSection>
      <TabSection anchor="set-instr">
        <AgentInstructions detail={detail} releaseSection={releaseSection} />
      </TabSection>
      <TabSection anchor="set-mcp">
        <AgentWorkspaceMcp
          agentId={detail.agent.id}
          result={<PlacedOutcome placed={placed} at="workspaceMcp" />}
          onOutcome={outcomeAt("workspaceMcp")}
        />
      </TabSection>
      <AgentSkills
        detail={detail}
        result={<PlacedOutcome placed={placed} at="skills" />}
        onOutcome={outcomeAt("skills")}
      />
      <AgentPackages detail={detail} />
      <AgentDocker detail={detail} />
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
          onGoCredentials={onGoCredentials}
        />
      </TabSection>
      <AgentBudget agentId={detail.agent.id} />
      {manages ? <AgentDangerZone agent={detail.agent} /> : null}
    </>
  );
}

function CardSection({
  detail,
  manages,
  placed,
  onOutcome,
}: {
  readonly detail: AgentDetail;
  readonly manages: boolean;
  readonly placed: Placed | null;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const [connectionId, setConnectionId] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [previewing, setPreviewing] = useState<AgentRelease | null>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  // Closing the editor hands the keyboard back to the button that opened it.
  const editReturns = useRef(false);
  useEffect(() => {
    if (!editing && editReturns.current) {
      editReturns.current = false;
      editButton.current?.focus();
    }
  }, [editing]);
  return (
    <>
      <EffectiveBehavior detail={detail} manages={manages} />
      {/* The panel stays mounted, so an open editor keeps its input across tabs. */}
      {editing && manages ? (
        <CardEditor
          detail={detail}
          connectionId={connectionId}
          onConnectionChange={setConnectionId}
          result={<PlacedOutcome placed={placed} at="card" />}
          onOutcome={onOutcome}
          onPreview={setPreviewing}
          onClose={(cancelled) => {
            setEditing(false);
            editReturns.current = cancelled;
          }}
        />
      ) : (
        <>
          <CardSummary
            detail={detail}
            edit={
              manages ? (
                <Button
                  ref={editButton}
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setEditing(true)}
                >
                  {t("agent.card.edit")}
                </Button>
              ) : null
            }
          />
          {placed?.at === "card" ? (
            <PlacedOutcome placed={placed} at="card" />
          ) : null}
        </>
      )}
      <PreviewDialog
        release={previewing}
        agentName={detail.agent.name}
        onClose={() => setPreviewing(null)}
        // The save that opened it closed the form and its button.
        returnTo={editButton}
      />
    </>
  );
}

function ReleaseSection({
  detail,
  shown,
  placed,
  activation,
  onReload,
  onGoCredentials,
}: {
  readonly detail: AgentDetail;
  readonly shown: boolean;
  readonly placed: Placed | null;
  readonly activation: ReturnType<typeof useReleaseActivation>;
  readonly onReload: () => void;
  readonly onGoCredentials: () => void;
}) {
  const { t } = useI18n();
  const { agent } = detail;
  const { conflict, unbound, releaseLabel } = activation;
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
          <TakesFocus on={unbound}>
            {unbound ? (
              <CredentialUnbound missing={unbound} onGo={onGoCredentials} />
            ) : null}
          </TakesFocus>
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
