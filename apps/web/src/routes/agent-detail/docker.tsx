import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  AgentDetail,
  DockerPolicy,
  RepositoryConfigStatus,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Code,
  ConfirmDialog,
  formatTimestamp,
  PHONE_QUERY,
  RefusalNote,
  RowLines,
  RowList,
  RowListItem,
  Section,
  SegmentedControl,
  SegmentedControlItem,
  SettingRow,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import { useState } from "react";
import { agentListsFilter, queryKeysOf } from "../../api/queries.ts";
import { useRole } from "../../auth/guard.tsx";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { agentRefusal } from "../../components/agent-refusal.ts";
import { DockerGuide } from "../../components/docker-guide.tsx";
import { SECTION_BODY } from "../../components/section-body.ts";
import { useI18n } from "../../i18n/i18n.tsx";
import { runsAt } from "./isolation.tsx";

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

/** The read's status, and under it the names in the file no session can take. */
function RepositoryState({ read }: Pick<RepositoryConfigStatus, "read">) {
  const { t } = useI18n();
  return (
    <span className="flex flex-col">
      <RepositoryStatus read={read} />
      {read?.unusable_names?.length ? (
        <Text as="span" variant="sub">
          {t("agent.docker.unusableNames", {
            names: read.unusable_names.join(", "),
          })}
        </Text>
      ) : null}
    </span>
  );
}

export function AgentDocker({ detail }: { readonly detail: AgentDetail }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const manages = useManagesAgent();
  const phone = useMediaQuery(PHONE_QUERY, false);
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
  const agentLevel = runsAt(detail);
  // The file moves a repository to a VM only where Docker really starts.
  const levelOf = (read: RepositoryConfigStatus["read"]) => {
    const level =
      read?.docker && policy === "repository" && available
        ? "highest"
        : agentLevel;
    return t(level ? `agent.isolation.${level}` : "agent.docker.waits");
  };
  const pick = (next: string) => {
    if (next === policy) return;
    if (next === "blocked") setConfirming(true);
    else if (next === "repository") save.mutate(next);
  };
  const options = [
    { value: "repository", label: t("agent.docker.repository") },
    { value: "blocked", label: t("agent.docker.blocked") },
  ] as const;
  const now = (
    <>
      <StatusText
        status={enabled ? "done" : "idle"}
        className="whitespace-normal"
      >
        {summary}
      </StatusText>
      {!available ? (
        <Text as="span" variant="sub">
          {t("agent.docker.unavailable")}
        </Text>
      ) : null}
      {names && !enabled ? (
        <Text as="span" variant="sub">
          {t("agent.docker.requested", { names })}
        </Text>
      ) : null}
    </>
  );
  return (
    <Section
      title={title}
      description={
        <>
          {t("agent.docker.description")} <DockerGuide />
        </>
      }
    >
      {/* Once it is on, the guide alone says what a session with it can read. */}
      {enabled ? null : (
        <Text as="p" variant="sub" className="-mt-2 mb-2">
          {t("agent.docker.description.more")}
        </Text>
      )}
      <div className={SECTION_BODY}>
        <RowList variant="joined" aria-label={title}>
          {phone ? (
            <SettingRow
              title={t("agent.docker.use")}
              details={now}
              locked={manages ? undefined : t("guard.only.agentManager")}
              choice={{
                value: policy,
                options,
                onChange: pick,
                busy: save.isPending,
              }}
            />
          ) : (
            <RowListItem>
              <RowLines className="basis-auto wrap-anywhere">
                <Text as="span" weight="medium">
                  {t("agent.docker.use")}
                </Text>
                {now}
              </RowLines>
              <SegmentedControl
                aria-label={title}
                value={policy}
                onValueChange={pick}
              >
                {options.map(({ value, label }) => (
                  <SegmentedControlItem
                    key={value}
                    value={value}
                    disabled={!manages || save.isPending}
                  >
                    {label}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </RowListItem>
          )}
        </RowList>
        <RefusalNote>
          {save.error ? agentRefusal(t, save.error, role) : null}
        </RefusalNote>
        {configs?.length ? (
          <>
            <h3 className="mt-2 font-semibold text-control">
              {t("agent.docker.list")}
            </h3>
            <TableContainer label={t("agent.docker.list")} framed>
              <Table stackOnPhone aria-label={t("agent.docker.list")}>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col" ratio={2}>
                      {t("agent.docker.column.repository")}
                    </TableHead>
                    <TableHead scope="col" ratio={1}>
                      {title}
                    </TableHead>
                    <TableHead scope="col" ratio={2}>
                      {t("agent.docker.column.level")}
                    </TableHead>
                    <TableHead scope="col" ratio={3}>
                      {t("agent.docker.column.status")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {configs.map(({ repository, read }) => (
                    <TableRow key={repository}>
                      <TableCell
                        summary={
                          <span className="flex flex-col whitespace-normal wrap-anywhere">
                            <span>
                              {read?.docker == null
                                ? null
                                : `${t(
                                    read.docker
                                      ? "agent.docker.yes"
                                      : "agent.docker.no",
                                  )} · `}
                              {levelOf(read)}
                            </span>
                            <RepositoryState read={read} />
                          </span>
                        }
                      >
                        <Code size="inherit">{repository}</Code>
                      </TableCell>
                      <TableCell>
                        {read?.docker == null
                          ? "—"
                          : t(
                              read.docker
                                ? "limits.switch.on"
                                : "limits.switch.off",
                            )}
                      </TableCell>
                      <TableCell>{levelOf(read)}</TableCell>
                      <TableCell className="whitespace-normal wrap-anywhere">
                        <RepositoryState read={read} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          </>
        ) : null}
        <ConfirmDialog
          role="alertdialog"
          open={confirming && manages}
          onOpenChange={setConfirming}
          title={t("agent.docker.confirm")}
          consequence={t("agent.docker.effect")}
          confirmLabel={t("agent.docker.block")}
          cancelLabel={t("common.cancel")}
          busy={save.isPending}
          onConfirm={() =>
            save.mutate("blocked", { onSuccess: () => setConfirming(false) })
          }
        />
      </div>
    </Section>
  );
}
