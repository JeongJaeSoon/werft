import {
  type UseQueryResult,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type {
  RegisterSkillRepositoryResponse,
  SkillRepositoryDetail,
  SkillRepositoryList,
  SkillRepositoryView,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Button,
  Code,
  EmptyState,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  LinkTab,
  LinkTabs,
  Page,
  RelativeTime,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { Plus } from "lucide-react";
import { useState } from "react";
import { useHasPermission, useRole } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { PHONE_LINE, PHONE_ROW } from "../components/stacked-cells.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { FormDialog } from "./settings-entries.tsx";
import {
  refusedAsUnreachable,
  repositoryRefusalText,
  repositoryUrlOf,
  skillRepositoryKey,
  syncText,
} from "./skill-repositories-data.ts";
import { RepositoryInstallHelp } from "./skill-repository-install-help.tsx";
import { skillRepositoriesKey, skillRepositoriesQuery } from "./skills-data.ts";

const SKILLS = "/settings/workspace/skills";

type AddBody = { url: string; ref?: string };

export type SkillsTab = "library" | "repositories";
/** The skills page's search: absent for the library. */
export type SkillsSearch = { readonly tab?: "repositories" };

/**
 * The library and the repositories are two views of one settings page, the
 * second at `?tab=repositories`: under the page's own path a repository list
 * would take the address of a skill named "repositories".
 */
export function SkillsTabs({ current }: { readonly current: SkillsTab }) {
  const { t } = useI18n();
  return (
    <LinkTabs aria-label={t("skills.tabs.label")}>
      <LinkTab asChild current={current === "library"}>
        {/* Exact, search included: the two tabs share a path. */}
        <Link
          to={SKILLS}
          search={{}}
          activeOptions={{ exact: true }}
          data-skills-tab="library"
        >
          {t("skills.tabs.library")}
        </Link>
      </LinkTab>
      <LinkTab asChild current={current === "repositories"}>
        <Link
          to={SKILLS}
          search={{ tab: "repositories" }}
          activeOptions={{ exact: true }}
          data-skills-tab="repositories"
        >
          {t("skills.tabs.repositories")}
        </Link>
      </LinkTab>
    </LinkTabs>
  );
}

export function SkillRepositoriesScreen() {
  // Admins only, as the API answers; a member's request is not sent.
  if (!useHasPermission("workspace.manage"))
    return <StatusScreen kind="forbidden" />;
  return <Repositories />;
}

function Repositories() {
  const { t } = useI18n();
  const { client } = useWerft();
  const repositories = useQuery(skillRepositoriesQuery(client));
  const [adding, setAdding] = useState(false);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  // A manager whose role was taken away is refused here before the page
  // learns of it; what an earlier read left in the cache is not shown.
  if (isApiError(repositories.error, "FORBIDDEN"))
    return <StatusScreen kind="forbidden" />;
  return (
    <Page
      title={t("skills.title")}
      description={t("skills.repos.description")}
      actions={
        <Button
          type="button"
          variant="outline"
          onClick={(event) => {
            setOpener(event.currentTarget);
            setAdding(true);
          }}
        >
          <Plus aria-hidden="true" />
          {t("skills.repos.add")}
        </Button>
      }
    >
      <SkillsTabs current="repositories" />
      <RepositoryTable repositories={repositories} />
      <AddSkillRepository
        open={adding}
        opener={opener}
        onOpenChange={setAdding}
      />
    </Page>
  );
}

function RepositoryTable({
  repositories,
}: {
  readonly repositories: UseQueryResult<SkillRepositoryList>;
}) {
  const { t } = useI18n();
  if (repositories.isPending)
    return <Skeleton width="60%" label={t("status.loading.title")} />;
  if (repositories.isError)
    return (
      <LoadFailure
        error={repositories.error}
        onRetry={() => void repositories.refetch()}
      />
    );
  if (repositories.data.items.length === 0)
    return <EmptyState framed title={t("skills.repos.empty")} />;
  return (
    <TableContainer label={t("skills.repos.table")} framed>
      <Table aria-label={t("skills.repos.table")} stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={1.4}>
              {t("skills.repos.column.repository")}
            </TableHead>
            <TableHead
              scope="col"
              ratio={0}
              variant="nowrap"
              className="text-right"
            >
              {t("skills.repos.column.skills")}
            </TableHead>
            <TableHead scope="col" ratio={1}>
              {t("skills.repos.column.lastSync")}
            </TableHead>
            <TableHead scope="col" ratio={0} variant="nowrap">
              {t("skills.repos.column.state")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {repositories.data.items.map((repository) => (
            <RepositoryRow
              key={repository.id}
              repository={repository}
              readAt={repositories.dataUpdatedAt}
            />
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function RepositoryRow({
  repository,
  readAt,
}: {
  readonly repository: SkillRepositoryView;
  readonly readAt: number;
}) {
  const { t, locale } = useI18n();
  const sync = repository.last_sync;
  const removed = repository.state === "removed";
  return (
    <TableRow inactive={removed} className={PHONE_ROW}>
      <TableCell className={`${PHONE_LINE} whitespace-normal py-2`}>
        <div className="flex min-w-0 flex-col gap-[var(--werft-row-line-gap)]">
          <TextLink asChild>
            <Link
              to="/settings/workspace/skills/repositories/$repositoryId"
              params={{ repositoryId: repository.id }}
              className="wrap-anywhere"
            >
              {repository.repository}
            </Link>
          </TextLink>
          <Code className="wrap-anywhere">
            {t("skills.repos.refValue", { ref: repository.ref })}
          </Code>
          <Code className="wrap-anywhere">
            {t("skills.repos.sourceValue", { source: repository.source_name })}
          </Code>
        </div>
      </TableCell>
      <TableCell
        keepOnPhone
        variant="nowrap"
        className={`${PHONE_LINE} text-right max-md:text-left`}
        data-label={t("skills.repos.column.skills")}
      >
        {repository.skill_count}
      </TableCell>
      <TableCell
        keepOnPhone
        className={`${PHONE_LINE} whitespace-normal`}
        data-label={t("skills.repos.column.lastSync")}
      >
        <Text as="span" variant="meta" className="wrap-anywhere">
          {sync === null ? (
            t("skills.repos.neverSynced")
          ) : (
            <>
              <RelativeTime value={sync.at} locale={locale} now={readAt} />
              {" · "}
              {syncText(t, sync, locale)}
            </>
          )}
        </Text>
      </TableCell>
      <TableCell
        keepOnPhone
        variant="nowrap"
        className={PHONE_LINE}
        data-label={t("skills.repos.column.state")}
      >
        <Badge variant={removed ? "gray" : "green"}>
          {t(
            removed
              ? "skills.repos.state.removed"
              : "skills.repos.state.active",
          )}
        </Badge>
      </TableCell>
    </TableRow>
  );
}

export function AddSkillRepository({
  open,
  opener,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly opener: HTMLElement | null;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const role = useRole();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  // Refused for want of the App's installation: the dialog says how to add it.
  const [unreachable, setUnreachable] = useState(false);
  const add = useMutation<RegisterSkillRepositoryResponse, ApiError, AddBody>({
    mutationFn: (body) =>
      unwrap(
        client.POST("/v1/workspace/skill-repositories", { body }),
      ) as Promise<RegisterSkillRepositoryResponse>,
    onSuccess: ({ repository, skills }) =>
      // The answer is the page that opens next: every skill, switched off.
      cache.setQueryData<SkillRepositoryDetail>(
        skillRepositoryKey(client, repository.id),
        { repository, skills },
      ),
    onError: (failure) => {
      setError(repositoryRefusalText(t, failure, role, locale));
      setUnreachable(refusedAsUnreachable(failure));
    },
    onSettled: () =>
      cache.invalidateQueries({
        queryKey: skillRepositoriesKey(client),
        exact: true,
      }),
  });
  return (
    <FormDialog
      open={open}
      opener={opener}
      onOpenChange={(next) => {
        setError(null);
        setUnreachable(false);
        onOpenChange(next);
      }}
      pending={add.isPending}
      title={t("skills.repos.addDialog.title")}
      description={t("skills.repos.addDialog.description")}
      gated
      error={error}
      submitLabel={t("skills.repos.addDialog.submit")}
      pendingLabel={t("skills.repos.addDialog.pending")}
      onSubmit={(form) => {
        setError(null);
        setUnreachable(false);
        const url = repositoryUrlOf(String(form.get("repository")));
        if (url === null) {
          setError(t("skills.repos.addDialog.badAddress"));
          return;
        }
        const ref = String(form.get("ref")).trim();
        add.mutate(
          { url, ...(ref === "" ? {} : { ref }) },
          {
            // Only while this dialog is still on the page: an answer that
            // comes after its manager left takes them nowhere.
            onSuccess: ({ repository }) => {
              onOpenChange(false);
              void navigate({
                to: "/settings/workspace/skills/repositories/$repositoryId",
                params: { repositoryId: repository.id },
              });
            },
          },
        );
      }}
    >
      <Field>
        <FieldLabel>{t("skills.repos.addDialog.repository")}</FieldLabel>
        <Input
          name="repository"
          required
          maxLength={300}
          autoComplete="off"
          spellCheck={false}
        />
        <FieldDescription>
          {t("skills.repos.addDialog.repositoryHint")}
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel>{t("skills.repos.addDialog.ref")}</FieldLabel>
        <Input
          name="ref"
          maxLength={255}
          autoComplete="off"
          spellCheck={false}
        />
        <FieldDescription>
          {t("skills.repos.addDialog.refHint")}
        </FieldDescription>
      </Field>
      {unreachable ? <RepositoryInstallHelp /> : null}
    </FormDialog>
  );
}
