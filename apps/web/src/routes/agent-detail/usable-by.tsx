import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type { AgentUsage, PutAgentUsageResponse } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  RadioGroup,
  RadioGroupItem,
  Section,
  Text,
} from "@werft-ai/ui";
import { useId, useRef, useState } from "react";
import { agentListsFilter, queryKeysOf } from "../../api/queries.ts";
import { refusalText, useRole } from "../../auth/guard.tsx";
import { FormError } from "../../components/auth-page.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { useTeamChoices } from "../../components/managing-team.tsx";
import { reasonCode } from "../../components/refusal.ts";
import { SECTION_BODY } from "../../components/section-body.ts";
import type { Notify } from "../../components/toast.tsx";
import { useI18n } from "../../i18n/i18n.tsx";

type Scope = AgentUsage["scope"];

interface Draft {
  readonly scope: Scope;
  readonly teamIds: readonly string[];
  /** The revision the draft began over, so a refetch cannot move `If-Match`. */
  readonly revision: number;
}

/**
 * Who may use the agent. Only those who manage it may read or change this, so
 * nobody else gets the section, and a refused read leaves it out too.
 */
export function UsableBy({
  agentId,
  manages,
  notify,
}: {
  readonly agentId: string;
  readonly manages: boolean;
  readonly notify: Notify;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const key = [...queryKeysOf(client).agent(agentId), "usage"] as const;
  const usage = useQuery({
    queryKey: key,
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/usage", {
          params: { path: { id: agentId } },
        }),
      ),
    enabled: manages,
  });
  if (!manages) return null;
  if (!usage.data) {
    // Refused, or an API from before the setting.
    if (
      !usage.error ||
      isApiError(usage.error, "FORBIDDEN") ||
      isApiError(usage.error, "NOT_FOUND")
    )
      return null;
    return (
      <Section title={t("agentUsage.title")}>
        <div className={SECTION_BODY}>
          <LoadFailure
            error={usage.error}
            onRetry={() => void usage.refetch()}
          />
        </div>
      </Section>
    );
  }
  return (
    <Section title={t("agentUsage.title")}>
      <div className={SECTION_BODY}>
        <UsageForm
          agentId={agentId}
          usage={usage.data}
          usageKey={key}
          notify={notify}
        />
      </div>
    </Section>
  );
}

function UsageForm({
  agentId,
  usage,
  usageKey,
  notify,
}: {
  readonly agentId: string;
  readonly usage: AgentUsage;
  readonly usageKey: readonly unknown[];
  readonly notify: Notify;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const { choices, error, refetch } = useTeamChoices();
  const id = useId();
  const radios = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState("");
  const [refused, setRefused] = useState<readonly string[]>([]);

  const savedIds = usage.teams.map((team) => team.id);
  // A team already listed stays in view, and removable, even when it is not
  // one the viewer may add.
  const rows = [
    ...(choices ?? []),
    ...usage.teams.filter(
      (team) => !choices?.some((choice) => choice.id === team.id),
    ),
  ];
  const scope = draft?.scope ?? usage.scope;
  const teamIds = (draft?.teamIds ?? savedIds).filter((teamId) =>
    rows.some((team) => team.id === teamId),
  );
  const changed =
    scope !== usage.scope ||
    (scope === "private" &&
      (teamIds.length !== savedIds.length ||
        teamIds.some((teamId) => !savedIds.includes(teamId))));
  const missing = scope === "private" && teamIds.length === 0;

  const edit = (next: Partial<Omit<Draft, "revision">>) => {
    setFailure("");
    setRefused([]);
    setDraft({
      scope,
      teamIds,
      revision: draft?.revision ?? usage.revision,
      ...next,
    });
  };

  const save = useMutation<PutAgentUsageResponse, ApiError, Draft>({
    mutationFn: (next) =>
      unwrap(
        client.PUT("/v1/agents/{id}/usage", {
          params: {
            path: { id: agentId },
            header: { "If-Match": String(next.revision) },
          },
          body: {
            scope: next.scope,
            teams:
              next.scope === "private"
                ? next.teamIds.map((teamId) => ({ id: teamId }))
                : [],
          },
        }),
      ),
    onSettled: () => setConfirming(false),
    onSuccess: async (answer) => {
      queryClient.setQueryData(usageKey, answer.usage);
      setDraft(null);
      notify(t("agentUsage.saved"));
      // The agent and the lists say whether its audience is limited.
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeysOf(client).agent(agentId),
        }),
        queryClient.invalidateQueries(agentListsFilter(client)),
      ]);
    },
    onError: async (problem, sent) => {
      if (isApiError(problem, "VERSION_MISMATCH")) {
        setDraft(null);
        await queryClient.invalidateQueries({ queryKey: usageKey });
        setFailure(t("agentUsage.conflict"));
      } else if (reasonCode(problem) === "team_not_allowed") {
        setRefused(sent.teamIds.filter((teamId) => !savedIds.includes(teamId)));
      } else if (isApiError(problem, "NOT_FOUND")) {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: usageKey }),
          queryClient.invalidateQueries({
            queryKey: queryKeysOf(client).teams,
          }),
        ]);
        setFailure(t("agentUsage.teamGone"));
      } else {
        setFailure(refusalText(t, problem, "agent.admin.manage", role));
      }
    },
  });

  return (
    <>
      <FieldSet>
        {/* The section's heading says it on screen already. */}
        <FieldLegend id={`${id}-legend`} variant="label" className="sr-only">
          {t("agentUsage.title")}
        </FieldLegend>
        <RadioGroup
          ref={radios}
          value={scope}
          onValueChange={(next) => edit({ scope: next as Scope })}
          disabled={save.isPending}
          aria-labelledby={`${id}-legend`}
          aria-describedby={`${id}-note`}
          className="grid gap-2"
        >
          {(["workspace", "private"] as const).map((value) => (
            <Field key={value} orientation="horizontal" className="w-auto">
              <RadioGroupItem id={`${id}-${value}`} value={value} />
              <FieldLabel htmlFor={`${id}-${value}`}>
                {t(
                  value === "workspace"
                    ? "agentUsage.workspace"
                    : "agentUsage.chosen",
                )}
              </FieldLabel>
            </Field>
          ))}
        </RadioGroup>
      </FieldSet>
      {scope === "private" ? (
        <FieldSet aria-describedby={missing ? `${id}-required` : undefined}>
          <FieldLegend variant="label">{t("agentUsage.teams")}</FieldLegend>
          <div className="grid gap-2">
            {rows.map((team) => (
              <Field
                key={team.id}
                orientation="horizontal"
                className="flex-wrap [overflow-wrap:anywhere]"
              >
                <Checkbox
                  id={`${id}-team-${team.id}`}
                  checked={teamIds.includes(team.id)}
                  disabled={save.isPending}
                  aria-describedby={
                    refused.includes(team.id)
                      ? `${id}-no-${team.id}`
                      : undefined
                  }
                  onCheckedChange={(checked) =>
                    edit({
                      teamIds:
                        checked === true
                          ? [...teamIds, team.id]
                          : teamIds.filter((teamId) => teamId !== team.id),
                    })
                  }
                />
                <FieldLabel htmlFor={`${id}-team-${team.id}`}>
                  {team.name}
                </FieldLabel>
                {refused.includes(team.id) ? (
                  <FieldError id={`${id}-no-${team.id}`}>
                    {t("agentUsage.notAllowed")}
                  </FieldError>
                ) : null}
              </Field>
            ))}
          </div>
          {error ? (
            <LoadFailure error={error} onRetry={refetch} />
          ) : choices && rows.length === 0 ? (
            <Text variant="meta">{t("agentUsage.teamsNone")}</Text>
          ) : null}
          {missing ? (
            <FieldDescription id={`${id}-required`}>
              {t("agentUsage.teamsRequired")}
            </FieldDescription>
          ) : null}
        </FieldSet>
      ) : null}
      <Text id={`${id}-note`} variant="meta">
        {t("agentUsage.note")}
      </Text>
      {failure ? <FormError>{failure}</FormError> : null}
      <Button
        type="button"
        className="self-start"
        disabled={!changed || missing || save.isPending}
        onClick={() => setConfirming(true)}
      >
        {t("agentUsage.save")}
      </Button>
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open && !save.isPending) setConfirming(false);
        }}
        title={t("agentUsage.confirmTitle")}
        consequence={t("agentUsage.confirm")}
        confirmLabel={t("agentUsage.save")}
        cancelLabel={t("common.cancel")}
        busy={save.isPending}
        // A saved change disables the button that opened this.
        fallbackFocus={() =>
          radios.current?.querySelector<HTMLElement>('[aria-checked="true"]') ??
          null
        }
        onConfirm={() =>
          save.mutate({
            scope,
            teamIds,
            revision: draft?.revision ?? usage.revision,
          })
        }
      />
    </>
  );
}
