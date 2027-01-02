import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type {
  Skill,
  SkillAttachmentResponse,
  SkillGitSource,
  SkillSyncTrigger,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Button,
  Code,
  EmptyState,
  Field,
  FieldLabel,
  NativeSelect,
  NativeSelectOption,
  Page,
  PageBreadcrumb,
  PageBreadcrumbLink,
  RelativeTime,
  RowAction,
  SettingRow,
  SettingsSection,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import { useHasPermission, useRole } from "../auth/guard.tsx";
import { settingsChanged } from "../components/agent-settings-conflict.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { SettingsConflict } from "../components/settings-conflict.tsx";
import { SkillSourceIcon } from "../components/skill-source.tsx";
import { ToastProvider } from "../components/toast.tsx";
import { UsingAgentsSection } from "../components/using-agents.tsx";
import { type Translate, useI18n } from "../i18n/i18n.tsx";
import { skillRefusalText, useSkillWrite } from "./settings-skills.tsx";
import { useSkillVersionChange } from "./skill-version-change.tsx";
import {
  type AttachMode,
  attachable,
  digestShort,
  givenToAll,
  MODE_LABEL,
  MODES,
  type PutSkillAttachmentRequest,
  REVIEW_BADGE,
  REVIEW_LABEL,
  skillsQuery,
  versionLabel,
} from "./skills-data.ts";

const LIST = "/settings/workspace/skills";
// The version select's value for "keeps following the current version".
const FOLLOW = "follow";

const TRIGGER_LABEL = {
  register: "skills.sync.trigger.register",
  webhook: "skills.sync.trigger.webhook",
  daily: "skills.sync.trigger.daily",
  manual: "skills.sync.trigger.manual",
  resume: "skills.sync.trigger.resume",
  auto_approve: "skills.sync.trigger.auto_approve",
} as const satisfies Record<SkillSyncTrigger["kind"], string>;

export const triggerText = (t: Translate, trigger: SkillSyncTrigger) =>
  t(TRIGGER_LABEL[trigger.kind]);

export function SkillDetailScreen() {
  const { t } = useI18n();
  const { client } = useWerft();
  const { name } = useParams({
    from: "/authed/settings/workspace/skills/$name",
  });
  const skills = useQuery(skillsQuery(client));
  const skill = skills.data?.items.find((item) => item.name === name);
  const breadcrumb = (
    <PageBreadcrumb label={t("shell.breadcrumb")}>
      <PageBreadcrumbLink asChild>
        <Link to={LIST} activeOptions={{ exact: true }}>
          {t("menu.skills")}
        </Link>
      </PageBreadcrumbLink>
    </PageBreadcrumb>
  );
  if (skills.isPending)
    return (
      <Page title={name} breadcrumb={breadcrumb}>
        <Skeleton width="60%" label={t("status.loading.title")} />
      </Page>
    );
  if (skills.isError)
    return (
      <Page title={name} breadcrumb={breadcrumb}>
        <LoadFailure
          error={skills.error}
          onRetry={() => void skills.refetch()}
        />
      </Page>
    );
  if (skill === undefined)
    return (
      <Page title={name} breadcrumb={breadcrumb}>
        <EmptyState framed title={t("skills.notFound")} />
      </Page>
    );
  return (
    <Page
      title={name}
      breadcrumb={breadcrumb}
      actions={<SkillSourceIcon source={skill.source} />}
    >
      <div className="flex flex-col gap-[var(--werft-space-section)]">
        {/* A repository's skill takes its versions from the repository's
            checks: no workspace attachment of its own. */}
        {skill.git ? (
          <>
            <RepositorySource
              git={skill.git}
              repositoryId={skill.git.skill_repository_id}
            />
            <SettingsSection
              title={t("skills.workspace.title")}
              description={t("skills.workspace.repositorySkill")}
            />
          </>
        ) : (
          // Keyed so a move to another skill starts its form afresh.
          <WorkspaceAttachment key={`attachment:${skill.name}`} skill={skill} />
        )}
        <UsingAgentsSection agents={skill.agents} all={givenToAll(skill)} />
        <ToastProvider dismissLabel={t("common.dismiss")}>
          <Versions skill={skill} readAt={skills.dataUpdatedAt} />
        </ToastProvider>
      </div>
    </Page>
  );
}

function RepositorySource({
  git,
  repositoryId,
}: {
  readonly git: SkillGitSource;
  readonly repositoryId: string;
}) {
  const { t } = useI18n();
  // The repository's page answers managers only.
  const manages = useHasPermission("workspace.manage");
  return (
    <SettingsSection
      title={t("skills.repoSkill.title")}
      description={t("skills.repoSkill.description")}
      rows={
        <>
          <SettingRow
            title={t("skills.repoSkill.repository")}
            status={<Code className="wrap-anywhere">{git.repository}</Code>}
            actions={
              manages ? (
                <Button asChild variant="outline">
                  <Link
                    to="/settings/workspace/skills/repositories/$repositoryId"
                    params={{ repositoryId }}
                  >
                    {t("skills.repoSkill.open")}
                  </Link>
                </Button>
              ) : undefined
            }
          />
          <SettingRow
            title={t("skills.repoSkill.path")}
            status={
              <Code className="wrap-anywhere">
                {git.path === "" ? t("skills.repos.skills.root") : git.path}
              </Code>
            }
          />
        </>
      }
    />
  );
}

function WorkspaceAttachment({ skill }: { readonly skill: Skill }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const manages = useHasPermission("workspace.manage");
  const cache = useQueryClient();
  const attached = skill.workspace_attachment;
  // What the choice below was begun on; the skill may be read again meanwhile.
  const [seen, setSeen] = useState(attached);
  const [conflict, setConflict] = useState(false);
  const version = skill.versions.find(
    (item) => item.id === attached?.version_id,
  );
  const [mode, setMode] = useState<AttachMode>(attached?.mode ?? "required");
  // Start on what the workspace names now, so changing only the mode keeps
  // the version, or keeps following; the newest one otherwise.
  const [versionId, setVersionId] = useState(() =>
    attached?.follows
      ? FOLLOW
      : (attached?.version_id ?? attachable(skill, mode)[0]?.id ?? ""),
  );
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const refused = (text: string) => setOutcome({ kind: "error", text });
  const versions = attachable(skill, mode);
  // Only an attachment that follows already may keep doing so here; starting
  // to follow is a later screen's. Forbidden cannot follow.
  const followable = attached?.follows === true && mode !== "forbidden";
  // The list may have moved (a new approval, an archive) since the pick.
  const picked =
    versionId === FOLLOW && followable
      ? FOLLOW
      : versions.some((item) => item.id === versionId)
        ? versionId
        : (versions[0]?.id ?? "");
  const save = useSkillWrite(
    (body: PutSkillAttachmentRequest) =>
      unwrap(
        client.PUT("/v1/workspace/skills/{name}/attachment", {
          params: { path: { name: skill.name } },
          body,
        }),
      ) as Promise<SkillAttachmentResponse>,
    {
      onDone: ({ attachment }) => {
        setSeen(attachment);
        setOutcome({
          kind: "notice",
          text: t("agentSkills.saved", { name: skill.name }),
        });
      },
      onRefused: (text, error) =>
        settingsChanged(error) ? setConflict(true) : refused(text),
    },
  );
  const detach = useSkillWrite(
    () =>
      unwrap(
        client.DELETE("/v1/workspace/skills/{name}/attachment", {
          params: { path: { name: skill.name } },
        }),
      ) as Promise<SkillAttachmentResponse>,
    {
      onDone: () => {
        setSeen(null);
        setConflict(false);
        setOutcome({
          kind: "notice",
          text: t("agentSkills.removed", { name: skill.name }),
        });
      },
      onRefused: refused,
    },
  );
  const busy = save.isPending || detach.isPending;
  return (
    <SettingsSection
      title={t("skills.workspace.title")}
      description={t("skills.workspace.description")}
      onSubmit={(event) => {
        event.preventDefault();
        if (picked === "" || busy || conflict) return;
        setOutcome(null);
        save.mutate({
          ...(picked === FOLLOW && mode !== "forbidden"
            ? { follow: true as const, mode }
            : { version_id: picked, mode }),
          expected_attachment: seen,
        });
      }}
      rows={
        <SettingRow
          title={t("skills.workspace.scope")}
          status={
            attached === null
              ? t("skills.workspace.none")
              : t("skills.workspace.value", {
                  mode: t(MODE_LABEL[attached.mode]),
                  version: attached.follows
                    ? t("skills.workspace.follows")
                    : version
                      ? versionLabel(t, version)
                      : "",
                })
          }
          actions={
            manages && attached !== null ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                once={true}
                onClick={() => detach.mutate(undefined)}
              >
                {t("agentSkills.remove")}
              </Button>
            ) : undefined
          }
        />
      }
      foot={
        manages ? (
          <div className="flex w-full min-w-0 flex-col gap-3">
            <OutcomeLine outcome={outcome} live />
            {conflict ? (
              <SettingsConflict
                read={() =>
                  cache.fetchQuery({ ...skillsQuery(client), staleTime: 0 })
                }
                refusal={(error) => skillRefusalText(t, error, role)}
                onReloaded={({ items }) => {
                  setSeen(
                    items.find(({ name }) => name === skill.name)
                      ?.workspace_attachment ?? null,
                  );
                  setConflict(false);
                }}
              />
            ) : null}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel>{t("agentSkills.version")}</FieldLabel>
                <NativeSelect
                  value={picked}
                  disabled={versions.length === 0 && !followable}
                  onChange={(event) => setVersionId(event.target.value)}
                >
                  {followable ? (
                    <NativeSelectOption value={FOLLOW}>
                      {t("skills.workspace.follows")}
                    </NativeSelectOption>
                  ) : null}
                  {versions.map((item) => (
                    <NativeSelectOption key={item.id} value={item.id}>
                      {versionLabel(t, item)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel>{t("agentSkills.mode")}</FieldLabel>
                <NativeSelect
                  value={mode}
                  onChange={(event) =>
                    setMode(event.target.value as AttachMode)
                  }
                >
                  {MODES.map((item) => (
                    <NativeSelectOption key={item} value={item}>
                      {t(MODE_LABEL[item])}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            </div>
            <div>
              <Button
                type="submit"
                variant="outline"
                disabled={picked === "" || busy || conflict}
                busy={save.isPending && t("agentSkills.saving")}
              >
                {t("agentSkills.save")}
              </Button>
            </div>
          </div>
        ) : undefined
      }
    />
  );
}

function Versions({
  skill,
  readAt,
}: {
  readonly skill: Skill;
  readonly readAt: number;
}) {
  const { t, locale } = useI18n();
  // The files read behind the link needs workspace.manage.
  const manages = useHasPermission("workspace.manage");
  // Newest first: the one awaiting review is the one read.
  const versions = [...skill.versions].reverse();
  const change = useSkillVersionChange(skill);
  return (
    <SettingsSection
      title={t("skills.versions.title")}
      description={t("skills.versions.description")}
      actions={manages ? change.button : undefined}
    >
      {change.dialog}
      <TableContainer label={t("skills.versions.title")} framed>
        <Table aria-label={t("skills.versions.title")} stackOnPhone>
          <TableHeader>
            <TableRow>
              <TableHead scope="col" ratio={1}>
                {t("skills.versions.column.version")}
              </TableHead>
              <TableHead scope="col" ratio={1}>
                {t("skills.versions.column.source")}
              </TableHead>
              <TableHead scope="col" ratio={0} variant="nowrap">
                {t("skills.versions.column.review")}
              </TableHead>
              <TableHead scope="col" ratio={0} variant="nowrap">
                {t("skills.versions.column.registered")}
              </TableHead>
              <TableHead scope="col" ratio={0} variant="actions">
                <span className="sr-only">
                  {t("skills.versions.column.actions")}
                </span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {versions.map((version) => {
              const label = versionLabel(t, version);
              const review = (
                <Badge
                  variant={
                    version.archived_at ? "gray" : REVIEW_BADGE[version.review]
                  }
                >
                  {t(REVIEW_LABEL[version.review])}
                </Badge>
              );
              const pending =
                version.review === "pending" && version.archived_at === null;
              return (
                <TableRow key={version.id}>
                  <TableCell
                    className="whitespace-normal py-2"
                    summary={review}
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <Code className="wrap-anywhere">{label}</Code>
                      {version.current ? (
                        <Badge>{t("skills.versions.current")}</Badge>
                      ) : null}
                      {version.archived_at ? (
                        <Badge>{t("skills.archived")}</Badge>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    <Text as="span" variant="meta" className="wrap-anywhere">
                      {version.git
                        ? t("skills.versions.commit", {
                            commit: digestShort(version.git.commit),
                          })
                        : t("skills.versions.upload")}
                    </Text>
                  </TableCell>
                  <TableCell variant="nowrap">{review}</TableCell>
                  <TableCell variant="nowrap">
                    <Text as="span" variant="meta">
                      <RelativeTime
                        value={version.registered_at}
                        locale={locale}
                        now={readAt}
                      />
                    </Text>
                  </TableCell>
                  <TableCell variant="actions" keepOnPhone>
                    {!manages ? null : pending ? (
                      <RowAction
                        asChild
                        aria-label={t("skills.versions.reviewFor", {
                          version: label,
                        })}
                      >
                        <Link
                          to="/settings/workspace/skills/$name/versions/$versionId"
                          params={{ name: skill.name, versionId: version.id }}
                        >
                          {t("skills.versions.review")}
                        </Link>
                      </RowAction>
                    ) : (
                      change.menu(version, label)
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
    </SettingsSection>
  );
}
