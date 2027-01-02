import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { type components, unwrap } from "@werft-ai/client";
import { queryKeysOf } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  Link,
  RefusalNote,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import { useEffect, useId, useState } from "react";
import { useHasPermission } from "../../auth/guard.tsx";
import { useLocalFrom, usePerPage } from "../../components/list-pages.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import {
  InstallationSelect,
  InstalledPageNav,
  type InstalledRepository,
  installationUnusable,
  installedUnavailableKey,
  pageHolding,
  retryUnlessUnusable,
} from "../installed-repositories.tsx";
import {
  EnvironmentState,
  useEnvironmentStates,
} from "../repository-environments.tsx";
import type {
  RepositoryTarget,
  useRepositoryToggles,
} from "./github-repository-toggles.ts";
import { CutBadge, useTeamCut } from "./team-review.tsx";

type GitHubTabData = components["schemas"]["AgentGitHubResponse"];
type Option = GitHubTabData["options"]["repositories"][number];

export type RepositoryRow = {
  readonly key: string;
  /**
   * The React key and the key of the row's switch state. The name, because it
   * survives the catalog taking an installed-only repository (`key` changes
   * then); the id is added only for two rows that share a name.
   */
  readonly anchor: string;
  readonly name: string;
  readonly href: string;
  readonly private: boolean;
  readonly on: boolean;
  readonly blocked: Option["reason"] | "no_target" | null;
  readonly appMissing: boolean;
  readonly target: RepositoryTarget | null;
  /** Two GitHub repositories had this name: the catalog's, and the one that has it now. */
  readonly nameTaken?: "before" | "now";
  /** Registered under another name than GitHub has for it now: `to`, and the pick that takes it. */
  readonly renamed?: {
    readonly to: string;
    readonly target: RepositoryTarget;
    /** What becomes of another one registered under that name. */
    readonly other:
      | "agentGitHub.renameTaken"
      | "agentGitHub.renameRemoves"
      | null;
  };
};

const GITHUB = "https://github.com/";
// Repository (name, badges, why it is locked) | the switch.

function pageOf(url: string | undefined, name: string): string {
  if (url?.startsWith("https://")) return url.replace(/\.git$/, "");
  return `${GITHUB}${name}`;
}

export function repositoryRows(
  data: GitHubTabData,
  chosen: readonly string[],
  installed: readonly InstalledRepository[],
  installationId: number | null,
): RepositoryRow[] {
  const rows = new Map<string, RepositoryRow>();
  const refs = new Map<string, string>();
  for (const held of data.selected_repositories ?? [])
    refs.set(held.id, held.ref);
  for (const option of data.options.repositories) {
    const on = chosen.includes(option.id);
    const ref = option.ref ?? refs.get(option.id);
    const name = option.repository ?? option.full_name ?? option.url;
    rows.set(option.id, {
      key: option.id,
      anchor: "",
      name,
      href: pageOf(option.url, name),
      private: option.private === true,
      on,
      blocked: !option.available && !on ? (option.reason ?? "no_target") : null,
      appMissing: option.installed.author === false,
      target: ref === undefined ? null : { ref },
    });
  }
  for (const held of data.selected_repositories ?? []) {
    if (rows.has(held.id)) continue;
    const name = held.repository ?? held.id;
    rows.set(held.id, {
      key: held.id,
      anchor: "",
      name,
      href: `${GITHUB}${name}`,
      private: held.private === true,
      on: chosen.includes(held.id),
      blocked: null,
      appMissing: false,
      target: { ref: held.ref },
    });
  }
  // A page read before the catalog took a repository still says
  // `catalog_id: null`; the name finds the row the catalog now holds.
  const byName = new Map<string, RepositoryRow>();
  for (const row of rows.values()) {
    const name = row.name.toLowerCase();
    if (!byName.has(name)) byName.set(name, row);
  }
  for (const listed of installed) {
    const own =
      listed.catalog_id === null ? undefined : rows.get(listed.catalog_id);
    const renamed =
      own !== undefined &&
      own.name.toLowerCase() !== listed.full_name.toLowerCase();
    const replaces =
      own && !renamed ? undefined : (listed.name_held_by ?? undefined);
    const before =
      replaces === undefined
        ? undefined
        : [...rows.values()].find(
            ({ target }) =>
              target !== null && "ref" in target && target.ref === replaces,
          );
    if (before) rows.set(before.key, { ...before, nameTaken: "before" });
    const target =
      installationId === null
        ? null
        : {
            installation_id: installationId,
            github_repository_id: listed.github_repository_id,
            ...(replaces === undefined ? {} : { replaces }),
          };
    const known =
      own ?? (before ? undefined : byName.get(listed.full_name.toLowerCase()));
    if (known) {
      rows.set(known.key, {
        ...known,
        private: known.private || listed.private,
        target: known.target ?? target,
        blocked:
          known.blocked === "no_target" && installationId !== null
            ? null
            : known.blocked,
        ...(renamed && target !== null
          ? {
              renamed: {
                to: listed.full_name,
                target,
                other:
                  replaces === undefined
                    ? null
                    : listed.name_holder_unnumbered
                      ? "agentGitHub.renameRemoves"
                      : "agentGitHub.renameTaken",
              },
            }
          : {}),
      });
      continue;
    }
    const key = listed.catalog_id ?? `gh:${listed.github_repository_id}`;
    rows.set(key, {
      key,
      anchor: "",
      name: listed.full_name,
      href: `${GITHUB}${listed.full_name}`,
      private: listed.private,
      on: listed.catalog_id !== null && chosen.includes(listed.catalog_id),
      blocked: installationId === null ? "no_target" : null,
      appMissing: false,
      target,
      ...(replaces === undefined ? {} : { nameTaken: "now" as const }),
    });
  }
  const sorted = [...rows.values()].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
  const seen = new Map<string, number>();
  for (const row of sorted) {
    const name = row.name.toLowerCase();
    seen.set(name, (seen.get(name) ?? 0) + 1);
  }
  return sorted.map((row) => {
    const name = row.name.toLowerCase();
    return {
      ...row,
      anchor: (seen.get(name) ?? 0) > 1 ? `${name}#${row.key}` : name,
    };
  });
}

export function RepositoryList({
  agentId,
  data,
  chosen,
  manages,
  editable,
  toggles,
}: {
  readonly agentId: string;
  readonly data: GitHubTabData;
  readonly chosen: readonly string[];
  readonly manages: boolean;
  readonly editable: boolean;
  readonly toggles: ReturnType<typeof useRepositoryToggles>;
}) {
  const { t } = useI18n();
  const admin = useHasPermission("workspace.manage");
  const idBase = useId();
  const { client } = useWerft();
  const cut = useTeamCut(agentId)?.repositories;
  const environments = useEnvironmentStates(agentId);
  const [installation, setInstallation] = useState<number | undefined>();
  const [replacing, setReplacing] = useState<RepositoryRow | null>(null);
  const renaming = replacing?.renamed;
  const [from, setFrom] = useLocalFrom();
  const perPage = usePerPage();
  const page = pageHolding(from, perPage);
  const list = useQuery({
    queryKey: [
      ...queryKeysOf(client).agent(agentId),
      "github",
      "repositories",
      installation ?? null,
      page,
      perPage,
    ],
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/github/repositories", {
          params: {
            path: { id: agentId },
            query: {
              ...(installation === undefined
                ? {}
                : { installation_id: installation }),
              page,
              per_page: perPage,
            },
          },
        }),
      ),
    placeholderData: (previous) => previous,
    retry: retryUnlessUnusable,
    enabled: manages,
  });
  const gone = installation !== undefined && installationUnusable(list.error);
  useEffect(() => {
    if (!gone) return;
    setInstallation(undefined);
    setFrom(1);
  }, [gone, setFrom]);

  const own = list.data?.unavailable === "ceiling_listed";
  const shown = own || list.data === undefined ? [] : list.data.repositories;
  const rows = repositoryRows(
    data,
    chosen,
    shown,
    list.data?.installation_id ?? null,
  );
  const unavailable = own
    ? null
    : installedUnavailableKey(list.data?.unavailable ?? null, admin);

  return (
    <div className="flex flex-col gap-3">
      {list.isError ? (
        <LoadFailure error={list.error} onRetry={() => void list.refetch()} />
      ) : null}
      {unavailable ? (
        <Text as="span" variant="sub">
          {t(unavailable)}
        </Text>
      ) : null}
      {manages && list.data ? (
        <InstallationSelect
          page={list.data}
          onInstallation={(next) => {
            setInstallation(next);
            setFrom(1);
          }}
        />
      ) : null}
      {rows.length === 0 ? (
        <EmptyState
          framed
          size="sm"
          title={
            admin
              ? `${t("agentGitHub.repositoriesNone")} ${t("agentGitHub.repositoriesNoneNext")}`
              : // The notice above already says whom to ask.
                unavailable
                ? t("agentGitHub.repositoriesNone")
                : `${t("agentGitHub.repositoriesNone")} ${t("agentGitHub.askAdmin")}`
          }
        />
      ) : (
        <TableContainer label={t("agentGitHub.section.repositories")} framed>
          <Table aria-label={t("agentGitHub.section.repositories")}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">
                  {t("agentGitHub.table.repository")}
                </TableHead>
                <TableHead scope="col" variant="switch">
                  {t("agentGitHub.table.use")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row, index) => {
                const on = toggles.wanted[row.anchor] ?? row.on;
                const environment = environments?.get(row.key);
                // Until the states come, one in use is taken to have one.
                const opens =
                  environments === undefined
                    ? data.enabled && row.on
                    : environment !== undefined;
                const disabled =
                  !editable || row.blocked !== null || row.target === null;
                const reason =
                  row.blocked !== null && row.blocked !== "no_target"
                    ? t(`agentGitHub.repositoryReason.${row.blocked}`)
                    : row.renamed
                      ? t("agentGitHub.repositoryRenamed", {
                          name: row.renamed.to,
                        })
                      : row.nameTaken === undefined
                        ? undefined
                        : row.nameTaken === "before"
                          ? t("agentGitHub.repositoryNameTaken.before")
                          : t("agentGitHub.repositoryNameTaken.now");
                const refusal = toggles.errors[row.anchor];
                // The row's text reaches its switch, not only the live region.
                const reasonId = `${idBase}-${index}-reason`;
                const errorId = `${idBase}-${index}-error`;
                const described = [
                  reason === undefined ? null : reasonId,
                  refusal ? errorId : null,
                ]
                  .filter((id) => id !== null)
                  .join(" ");
                return (
                  <TableRow
                    // Not the catalog id: a new key after adoption drops focus.
                    key={row.anchor}
                  >
                    <TableCell className="whitespace-normal py-2">
                      {/* 12px or more over the name, for its 44px under a finger: with the
                          row's 8px on a phone, the cell's 7.5px on a tablet. */}
                      <div className="flex min-w-0 flex-col gap-1 max-md:py-1 md:max-lg:py-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          {opens ? (
                            <Link
                              asChild
                              className="font-medium [overflow-wrap:anywhere]"
                            >
                              <RouterLink
                                to="/agents/$id/repositories/$repositoryId"
                                params={{ id: agentId, repositoryId: row.key }}
                              >
                                {row.name}
                              </RouterLink>
                            </Link>
                          ) : (
                            <Link
                              href={row.href}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={t("agentGitHub.repositoryOpen", {
                                name: row.name,
                              })}
                              className="font-medium [overflow-wrap:anywhere]"
                            >
                              {row.name}
                            </Link>
                          )}
                          {row.private ? (
                            <Badge variant="gray">
                              {t("agentGitHub.private")}
                            </Badge>
                          ) : null}
                          {row.appMissing ? (
                            <Badge variant="amber">
                              {t("agentGitHub.appNotInstalled")}
                            </Badge>
                          ) : null}
                          {!on && cut?.some((one) => one.id === row.key) ? (
                            <CutBadge />
                          ) : null}
                        </div>
                        {environment ? (
                          <EnvironmentState
                            state={environment}
                            className="text-caption text-muted-foreground"
                          />
                        ) : null}
                        {reason === undefined ? null : (
                          <Text as="span" variant="meta" id={reasonId}>
                            {reason}
                          </Text>
                        )}
                        {/* One that is off takes the name as it is turned on. */}
                        {row.renamed && on ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="mt-1 self-start"
                            aria-describedby={reasonId}
                            disabled={disabled}
                            onClick={() => setReplacing(row)}
                          >
                            {t("agentGitHub.renameConfirm")}
                          </Button>
                        ) : null}
                        <span id={errorId} hidden={true}>
                          {refusal}
                        </span>
                        <RefusalNote>{refusal}</RefusalNote>
                      </div>
                    </TableCell>
                    <TableCell variant="switch">
                      {manages ? (
                        <Switch
                          aria-label={t("agentGitHub.repositoryToggle", {
                            name: row.name,
                          })}
                          aria-describedby={described || undefined}
                          aria-invalid={refusal ? true : undefined}
                          checked={on}
                          disabled={disabled}
                          onCheckedChange={(checked) => {
                            if (
                              checked &&
                              (row.renamed || row.nameTaken === "now")
                            ) {
                              setReplacing(row);
                            } else if (row.target) {
                              toggles.toggle(row.anchor, row.target, checked);
                            }
                          }}
                        />
                      ) : (
                        <Text as="span" variant="sub">
                          {t(on ? "agentGitHub.on" : "agentGitHub.off")}
                        </Text>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      {list.data && !own ? (
        <InstalledPageNav
          page={list.data}
          busy={list.isPlaceholderData}
          goTo={setFrom}
        />
      ) : null}
      <ConfirmDialog
        open={replacing !== null}
        onOpenChange={(open) => {
          if (!open) setReplacing(null);
        }}
        title={t(
          renaming ? "agentGitHub.renameTitle" : "agentGitHub.replaceTitle",
        )}
        consequence={
          renaming
            ? [
                t("agentGitHub.renameBody"),
                renaming.other ? t(renaming.other) : "",
              ]
                .join(" ")
                .trim()
            : t("agentGitHub.replaceBody")
        }
        target={
          renaming ? `${replacing?.name} → ${renaming.to}` : replacing?.name
        }
        confirmLabel={t(
          renaming ? "agentGitHub.renameConfirm" : "agentGitHub.replaceConfirm",
        )}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          const target = renaming?.target ?? replacing?.target;
          if (replacing && target) {
            toggles.toggle(replacing.anchor, target, true);
          }
          setReplacing(null);
        }}
      />
    </div>
  );
}
