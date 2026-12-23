import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  AgentDetail,
  DockerPolicy,
  RepositoryConfigStatus,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  ConfirmDialog,
  Field,
  FieldLabel,
  formatTimestamp,
  RadioGroup,
  RadioGroupItem,
  RowLines,
  RowList,
  RowListItem,
  Section,
  StatusText,
  Text,
} from "@werft-ai/ui";
import { useId, useState } from "react";
import { agentListsFilter, queryKeysOf } from "../../api/queries.ts";
import { useRole } from "../../auth/guard.tsx";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { agentRefusal } from "../../components/agent-refusal.ts";
import { SECTION_BODY } from "../../components/section-body.ts";
import { useI18n } from "../../i18n/i18n.tsx";

function RepositoryStatus({ read }: Pick<RepositoryConfigStatus, "read">) {
  const { t, locale } = useI18n();
  const fallback = t(
    read?.docker == null ? "agent.docker.default" : "agent.docker.previous",
  );
  const label = () => {
    if (!read) return t("agent.docker.unread");
    switch (read.outcome) {
      case "absent":
        return t(
          read.wrong_name ? "agent.docker.rename" : "agent.docker.absent",
        );
      case "ok":
        return t("agent.docker.ok", {
          commit: read.commit ?? "",
          time: formatTimestamp(read.checked_at, locale),
        });
      case "unknown_version":
        return t("agent.docker.version");
      case "unreachable":
        return t("agent.docker.unreachable", { fallback });
      case "invalid":
        return read.line == null
          ? t("agent.docker.invalid", { fallback })
          : t("agent.docker.line", { line: read.line, fallback });
    }
  };
  const status =
    !read || (read.outcome === "absent" && !read.wrong_name)
      ? "idle"
      : read.outcome === "ok"
        ? "done"
        : "failed";
  return (
    <StatusText className="whitespace-normal" status={status}>
      {label()}
    </StatusText>
  );
}

export function AgentDocker({ detail }: { readonly detail: AgentDetail }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const manages = useManagesAgent();
  const group = useId();
  const [confirming, setConfirming] = useState(false);
  const {
    agent,
    repository_configs: configs,
    docker_available: available,
  } = detail;
  const policy = agent.docker_policy ?? "repository";
  const names = configs
    ?.filter((row) => row.read?.docker)
    .map((row) => row.repository)
    .join(", ");
  const enabled = policy === "repository" && available && !!names;
  const save = useMutation<unknown, ApiError, DockerPolicy>({
    mutationFn: (docker_policy) =>
      unwrap(
        client.PATCH("/v1/agents/{id}", {
          params: { path: { id: agent.id } },
          body: { docker_policy },
        }),
      ),
    onSettled: async () => {
      await queryClient.invalidateQueries({
        queryKey: queryKeysOf(client).agent(agent.id),
        exact: true,
      });
      await queryClient.invalidateQueries(agentListsFilter(client));
    },
  });
  const summary =
    policy === "blocked"
      ? t("agent.docker.off")
      : !configs
        ? t("agent.docker.unknown")
        : !names
          ? t("agent.docker.none")
          : !available
            ? t("agent.docker.notInstalled")
            : t("agent.docker.on", { names });
  const title = t("agent.docker.title");
  return (
    <Section title={title} description={t("agent.docker.description")}>
      <div className={SECTION_BODY}>
        <RowList variant="joined" aria-label={title}>
          <RowListItem>
            <RowLines className="basis-auto wrap-anywhere">
              <StatusText
                status={enabled ? "done" : "idle"}
                className="whitespace-normal"
              >
                {summary}
              </StatusText>
              {names && !enabled ? (
                <Text as="span" variant="sub">
                  {t("agent.docker.requested", { names })}
                </Text>
              ) : null}
              {!available ? (
                <Text as="span" variant="sub">
                  {t("agent.docker.unavailable")}
                </Text>
              ) : null}
            </RowLines>
            <RadioGroup
              aria-label={title}
              value={policy}
              disabled={!manages || save.isPending}
              onValueChange={(next) => {
                if (next === "blocked") setConfirming(true);
                else if (next === "repository") save.mutate(next);
              }}
            >
              {(["repository", "blocked"] as const).map((value) => (
                <Field key={value} orientation="horizontal" className="w-auto">
                  <RadioGroupItem id={`${group}-${value}`} value={value} />
                  <FieldLabel htmlFor={`${group}-${value}`}>
                    {t(
                      value === "blocked"
                        ? "agent.docker.blocked"
                        : "agent.docker.repository",
                    )}
                  </FieldLabel>
                </Field>
              ))}
            </RadioGroup>
          </RowListItem>
        </RowList>
        {save.error ? (
          <Text as="p" variant="sub" role="alert">
            {agentRefusal(t, save.error, role)}
          </Text>
        ) : null}
        {configs?.length ? (
          <RowList variant="joined" aria-label={t("agent.docker.list")}>
            {configs.map(({ repository, read }) => (
              <RowListItem key={repository}>
                <RowLines className="wrap-anywhere">
                  <span>
                    {repository}
                    {read?.docker == null
                      ? null
                      : ` · ${t(read.docker ? "agent.docker.yes" : "agent.docker.no")}`}
                  </span>
                  <Text as="span" variant="sub">
                    <RepositoryStatus read={read} />
                  </Text>
                  {read?.unusable_names?.length ? (
                    <Text as="span" variant="sub">
                      {t("agent.docker.unusableNames", {
                        names: read.unusable_names.join(", "),
                      })}
                    </Text>
                  ) : null}
                </RowLines>
              </RowListItem>
            ))}
          </RowList>
        ) : null}
        <ConfirmDialog
          role="alertdialog"
          open={confirming && manages}
          onOpenChange={setConfirming}
          title={t("agent.docker.confirm")}
          consequence={t("agent.docker.effect")}
          confirmLabel={t("agent.docker.block")}
          cancelLabel={t("common.cancel")}
          onConfirm={() => {
            setConfirming(false);
            save.mutate("blocked");
          }}
        />
      </div>
    </Section>
  );
}
