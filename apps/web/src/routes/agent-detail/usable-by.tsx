import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type ApiClient,
  type ApiError,
  isApiError,
  unwrap,
} from "@werft-ai/client";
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
  RefusalNote,
  RowListItem,
  SegmentedControl,
  SegmentedControlItem,
  SettingRow,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import { useId, useRef, useState } from "react";
import { queryKeysOf } from "../../api/queries.ts";
import { refusalText, useRole } from "../../auth/guard.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { useTeamChoices } from "../../components/managing-team.tsx";
import { reasonCode } from "../../components/refusal.ts";
import type { Notify } from "../../components/toast.tsx";
import { useI18n } from "../../i18n/i18n.tsx";

type Scope = AgentUsage["scope"];

interface Draft {
  readonly scope: Scope;
  readonly teamIds: readonly string[];
  /** The revision the draft began over, so a refetch cannot move `If-Match`. */
  readonly revision: number;
}

/** Who may use the agent; the server answers only those who manage it. */
export const agentUsageQuery = (client: ApiClient, agentId: string) => ({
  queryKey: [...queryKeysOf(client).agent(agentId), "usage"] as const,
  queryFn: () =>
    unwrap(
      client.GET("/v1/agents/{id}/usage", {
        params: { path: { id: agentId } },
      }),
    ),
});

/**
 * The read of who may use the agent, or null where there is nothing to show:
 * only those who manage it may read or change this, and a refused read (or an
 * API from before the setting) leaves the row out too.
 */
export function useAgentUsage(agentId: string, manages: boolean) {
  const { client } = useWerft();
  const usage = useQuery({
    ...agentUsageQuery(client, agentId),
    enabled: manages,
  });
  if (!manages) return null;
  if (usage.data) return { usage: usage.data };
  if (!usage.error) return { loading: true } as const;
  if (
    isApiError(usage.error, "FORBIDDEN") ||
    isApiError(usage.error, "NOT_FOUND")
  )
    return null;
  return { error: usage.error, retry: () => void usage.refetch() };
}

/** Who may use the agent, as rows of the list its responsible team is in. */
export function UsableByRows({
  agentId,
  read,
  notify,
  note,
}: {
  readonly agentId: string;
  readonly read: NonNullable<ReturnType<typeof useAgentUsage>>;
  readonly notify: Notify;
  /** Who may use it whatever is chosen, where that is not an agent's own rule. */
  readonly note?: string;
}) {
  const { t } = useI18n();
  if ("usage" in read)
    return (
      <UsageRows
        agentId={agentId}
        usage={read.usage}
        notify={notify}
        note={note ?? t("agentUsage.note")}
        keeps={note ?? t("agentUsage.confirmKeeps")}
      />
    );
  return (
    <SettingRow
      title={t("agentUsage.title")}
      meta={
        "loading" in read ? (
          <Skeleton lines={2} label={t("status.loading.title")} />
        ) : (
          <LoadFailure error={read.error} onRetry={read.retry} />
        )
      }
    />
  );
}

function UsageRows({
  agentId,
  usage,
  notify,
  note,
  keeps,
}: {
  readonly agentId: string;
  readonly usage: AgentUsage;
  readonly notify: Notify;
  readonly note: string;
  /** Who can still use it once it is narrowed. */
  readonly keeps: string;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const { choices, error: choicesError } = useTeamChoices();
  const usageKey = agentUsageQuery(client, agentId).queryKey;
  const id = useId();
  const choice = useRef<HTMLSpanElement>(null);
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
  const narrows =
    scope === "private" &&
    (usage.scope !== "private" ||
      savedIds.some((teamId) => !teamIds.includes(teamId)));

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
      await queryClient.invalidateQueries({
        queryKey: queryKeysOf(client).agent(agentId),
      });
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
        setFailure(refusalText(t, problem, "agent.managers.manage", role));
      }
    },
  });

  const chosenTeams = (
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
                refused.includes(team.id) ? `${id}-no-${team.id}` : undefined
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
        {choices || choicesError ? null : (
          <Skeleton lines={2} label={t("status.loading.title")} />
        )}
      </div>
      {/* The responsible team's row above says a list that could not be read. */}
      {choices && rows.length === 0 ? (
        <Text variant="meta">{t("agentUsage.teamsNone")}</Text>
      ) : null}
      {missing ? (
        <FieldDescription id={`${id}-required`}>
          {t("agentUsage.teamsRequired")}
        </FieldDescription>
      ) : null}
    </FieldSet>
  );
  return (
    <>
      <SettingRow
        title={t("agentUsage.title")}
        description={<span id={`${id}-note`}>{note}</span>}
        stackOnPhone={true}
        actions={
          <span ref={choice} className="contents">
            <SegmentedControl
              aria-label={t("agentUsage.title")}
              aria-describedby={`${id}-note`}
              value={scope}
              onValueChange={(next) => edit({ scope: next as Scope })}
            >
              {(["workspace", "private"] as const).map((value) => (
                <SegmentedControlItem
                  key={value}
                  value={value}
                  disabled={save.isPending}
                >
                  {t(
                    value === "workspace"
                      ? "agentUsage.workspace"
                      : "agentUsage.chosen",
                  )}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </span>
        }
      />
      {scope === "private" || changed || failure ? (
        <RowListItem className="flex-col items-stretch gap-3">
          {scope === "private" ? chosenTeams : null}
          <RefusalNote>{failure}</RefusalNote>
          {changed ? (
            <Button
              type="button"
              className="self-start"
              disabled={missing || save.isPending}
              onClick={() => setConfirming(true)}
            >
              {t("agentUsage.save")}
            </Button>
          ) : null}
        </RowListItem>
      ) : null}
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open && !save.isPending) setConfirming(false);
        }}
        title={t("agentUsage.confirmTitle")}
        consequence={[
          t("agentUsage.confirm"),
          ...(narrows ? [t("agentUsage.confirmNarrow"), keeps] : []),
        ].join(" ")}
        confirmLabel={t("agentUsage.save")}
        cancelLabel={t("common.cancel")}
        busy={save.isPending}
        // A saved change takes away the button that opened this.
        fallbackFocus={() =>
          choice.current?.querySelector<HTMLElement>('[aria-pressed="true"]') ??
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
