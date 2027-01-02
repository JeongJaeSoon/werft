import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink, useParams } from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import { agentQuery } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { formatSpan } from "@werft-ai/react/blocks";
import {
  Button,
  CodeBlock,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DisabledReason,
  Field,
  FieldDescription,
  FieldLabel,
  formatTableDateTime,
  Link,
  NativeSelect,
  NativeSelectOption,
  Page,
  PageBreadcrumb,
  PageBreadcrumbLink,
  RefusalNote,
  RowAction,
  RowLines,
  RowListItem,
  SettingRow,
  SettingsSection,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useRef, useState } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { reasonKey } from "../components/refusal.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { errorKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { AGENT_TAB_LABEL } from "./agent-detail/navigation.ts";
import { dateOf } from "./package-security-words.tsx";
import {
  EnvironmentState,
  environmentQuery,
  environmentsKey,
  fromList,
  type RepositoryEnvironment,
} from "./repository-environments.tsx";

const GITHUB = "https://github.com/";

type Latest = NonNullable<RepositoryEnvironment["latest"]>;
type Locale = ReturnType<typeof useI18n>["locale"];

/** A repository opened from an agent's list. */
export function AgentRepositoryScreen() {
  const { id, repositoryId } = useParams({
    from: "/authed/agents/$id/repositories/$repositoryId",
  });
  const { t } = useI18n();
  const { client } = useWerft();
  // The sidebar reads it too.
  const agent = useQuery(agentQuery(client, id)).data?.agent;
  return (
    <RepositoryPage
      key={repositoryId}
      repositoryId={repositoryId}
      agentId={id}
      breadcrumb={
        <PageBreadcrumb label={t("shell.breadcrumb")}>
          {agent ? (
            <PageBreadcrumbLink asChild>
              <RouterLink to="/agents/$id" params={{ id }}>
                {agent.name}
              </RouterLink>
            </PageBreadcrumbLink>
          ) : null}
          <PageBreadcrumbLink asChild>
            <RouterLink
              to="/agents/$id"
              params={{ id }}
              search={{ tab: "github" }}
            >
              {t(AGENT_TAB_LABEL.github)}
            </RouterLink>
          </PageBreadcrumbLink>
        </PageBreadcrumb>
      }
    />
  );
}

/** The same, opened from the workspace's list: every agent that uses it. */
export function WorkspaceRepositoryScreen() {
  const { repositoryId } = useParams({
    from: "/authed/settings/workspace/integrations/github/repositories/$repositoryId",
  });
  const { t } = useI18n();
  if (!useHasPermission("workspace.manage"))
    return <StatusScreen kind="forbidden" />;
  return (
    <RepositoryPage
      key={repositoryId}
      repositoryId={repositoryId}
      breadcrumb={
        <PageBreadcrumb label={t("shell.breadcrumb")}>
          <PageBreadcrumbLink asChild>
            <RouterLink to="/settings/workspace/integrations/github">
              {t(AGENT_TAB_LABEL.github)}
            </RouterLink>
          </PageBreadcrumbLink>
        </PageBreadcrumb>
      }
    />
  );
}

function RepositoryPage({
  repositoryId,
  agentId,
  breadcrumb,
}: {
  readonly repositoryId: string;
  readonly agentId?: string;
  readonly breadcrumb: ReactNode;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const read = useQuery(environmentQuery(client, repositoryId, agentId));
  // Turned off or disconnected, even while the page is open.
  if (isApiError(read.error, "NOT_FOUND"))
    return <StatusScreen kind="not-found" />;
  const data = read.data;
  if (data === undefined)
    return (
      <Page title={t(AGENT_TAB_LABEL.github)} breadcrumb={breadcrumb}>
        {read.isError ? (
          <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
        ) : (
          <Skeleton width="60%" label={t("status.loading.title")} />
        )}
      </Page>
    );
  return (
    <Page
      title={data.name}
      titleAside={<EnvironmentState state={data.state} />}
      description={nextSession(t, locale, data)}
      breadcrumb={breadcrumb}
      actions={
        <Link
          href={`${GITHUB}${data.name}`}
          target="_blank"
          rel="noopener noreferrer"
          className="max-md:mr-2 max-md:text-control"
        >
          {t("repoEnv.github")}
        </Link>
      }
    >
      {read.isError ? (
        <LoadFailure
          error={read.error}
          kept
          onRetry={() => void read.refetch()}
        />
      ) : null}
      <Environment data={data} agentId={agentId} />
    </Page>
  );
}

/** What the next session starts from. */
function nextSession(
  t: Translate,
  locale: Locale,
  { state, starts_from, latest, commands }: RepositoryEnvironment,
): ReactNode {
  switch (state) {
    case "ready":
      return t("repoEnv.next.ready");
    case "running":
      return t(starts_from ? "repoEnv.next.while" : "repoEnv.next.scratch");
    case "failed": {
      if (!starts_from) return t("repoEnv.next.scratch");
      const time = formatTableDateTime(starts_from.made_at, locale, {
        now: Date.now(),
        inSentence: true,
      });
      return t("repoEnv.next.last", {
        // "yesterday at 18:40", "Dec 9 at 09:02"
        time: locale === "en" ? time.replace(/,? (\S+)$/, " at $1") : time,
      });
    }
    case "secret":
      return t("repoEnv.secret");
    case "outside": {
      const files = latest?.unverified_files ?? latest?.hosts ?? [];
      return (
        <>
          {t("repoEnv.outside")}
          {files.length > 0 ? (
            <span className="block wrap-anywhere">
              {t("repoEnv.outside.files", { files: files.join(", ") })}
            </span>
          ) : null}
        </>
      );
    }
    default:
      return t(
        state === "none" && commands.length > 0
          ? "repoEnv.next.scratch"
          : "repoEnv.about",
      );
  }
}

function Environment({
  data,
  agentId,
}: {
  readonly data: RepositoryEnvironment;
  readonly agentId: string | undefined;
}) {
  const { t, locale } = useI18n();
  const [asking, setAsking] = useState(false);
  const { state, commands, tools, latest, session, pull_request } = data;
  const failed = state === "failed";
  // The same files would not be verified in seven days either.
  const byTime = data.can_prepare && state !== "outside";
  const ask = (variant: "default" | "outline") =>
    data.agents.length === 0 ? null : (
      <DisabledReason
        mode="control"
        reason={
          askable(data) === undefined
            ? t("repoEnv.ask.shellBlocked")
            : undefined
        }
      >
        <Button
          type="button"
          size="sm"
          variant={variant}
          aria-haspopup="dialog"
          onClick={() => setAsking(true)}
        >
          {t(failed ? "repoEnv.fix" : "repoEnv.ask")}
        </Button>
      </DisabledReason>
    );

  let body: ReactNode;
  if (state === "finding")
    body = session && (
      <SettingsSection
        title={t("repoEnv.title")}
        rows={
          <SettingRow
            title={session.agent?.name ?? t("repoEnv.state.finding")}
            description={startedText(t, locale, session.started_at)}
            actions={
              <RowAction asChild>
                <RouterLink
                  to="/sessions/$id"
                  params={{ id: session.session_id }}
                >
                  {t("repoEnv.session")}
                </RouterLink>
              </RowAction>
            }
          />
        }
      />
    );
  else if (state === "proposal")
    body = pull_request && (
      <SettingsSection
        title={t("repoEnv.proposal")}
        description={t("repoEnv.proposal.body", {
          number: objectOf(pull_request.number, locale),
        })}
        actions={
          <Button asChild size="sm">
            <Link
              href={pull_request.url}
              target="_blank"
              newTabLabel={t("github.newTab")}
              className="text-primary-foreground hover:no-underline"
            >
              {t("repoEnv.proposal.open")}
            </Link>
          </Button>
        }
      >
        {pull_request.commands && pull_request.commands.length > 0 ? (
          <Lines>{pull_request.commands.join("\n")}</Lines>
        ) : null}
      </SettingsSection>
    );
  else if (commands.length === 0)
    body = (
      <SettingsSection
        title={t("repoEnv.none.title")}
        description={t("repoEnv.none.body")}
      >
        <div className="empty:hidden">{ask("default")}</div>
      </SettingsSection>
    );
  else
    body = (
      <>
        {state === "secret" || !(byTime || latest) ? null : (
          <SettingsSection
            title={t("repoEnv.title")}
            description={byTime ? t("repoEnv.when") : undefined}
            rows={
              latest && (
                <LastSetup data={data} latest={latest} agentId={agentId} />
              )
            }
          />
        )}
        {failed && latest ? (
          <Stopped latest={latest} fix={ask("default")} />
        ) : null}
        <SettingsSection
          title={t("repoEnv.commands")}
          description={t("repoEnv.commands.source")}
          actions={failed ? null : ask("outline")}
        >
          <Lines>{commands.join("\n")}</Lines>
        </SettingsSection>
        {tools.length > 0 ? (
          <SettingsSection
            title={t("repoEnv.tools")}
            rows={tools.map(({ tool, version, file }) => (
              <RowListItem key={tool}>
                <RowLines>
                  <span className="font-medium text-control">
                    {TOOL_NAME[tool] ?? tool}
                  </span>
                  <Text as="span" variant="sub">
                    {file}
                  </Text>
                </RowLines>
                <Text as="span" variant="sub">
                  {version}
                </Text>
              </RowListItem>
            ))}
          />
        ) : null}
      </>
    );

  return (
    <>
      {body}
      <AskDialog
        data={data}
        agentId={agentId}
        open={asking}
        onOpenChange={setAsking}
      />
    </>
  );
}

/** The first agent that can be asked, or the one picked. */
const askable = ({ agents }: RepositoryEnvironment, picked?: string) => {
  const can = agents.filter((agent) => !agent.shell_blocked);
  return can.find(({ id }) => id === picked) ?? can[0];
};

const Lines = ({ children }: { readonly children: string }) => (
  <CodeBlock dir="ltr" translate="no">
    {children}
  </CodeBlock>
);

/** As their makers write them; the others are written as they are typed. */
const TOOL_NAME: Readonly<Record<string, string>> = {
  node: "Node.js",
  python: "Python",
  ruby: "Ruby",
  bun: "Bun",
  deno: "Deno",
  yarn: "Yarn",
};

/** The number as the sentence takes it: Korean's particle follows its last digit. */
const objectOf = (number: number, locale: Locale) =>
  locale === "ko"
    ? `${number}${[2, 4, 5, 9].includes(number % 10) ? "를" : "을"}`
    : number;

const timeText = (at: string, locale: Locale) =>
  formatTableDateTime(at, locale, { now: Date.now() });
const startedText = (t: Translate, locale: Locale, at: string) =>
  Date.now() - Date.parse(at) < 60_000
    ? t("repoEnv.justStarted")
    : timeText(at, locale);

function LastSetup({
  data,
  latest,
  agentId,
}: {
  readonly data: RepositoryEnvironment;
  readonly latest: Latest;
  readonly agentId: string | undefined;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const [reading, setReading] = useState(false);
  const of = {
    path: { repository_id: data.repository_id },
    query: fromList(agentId),
  };
  const again = useMutation<unknown, ApiError>({
    mutationFn: () =>
      unwrap(
        client.POST(
          "/v1/repository-environments/{repository_id}/preparations",
          {
            params: of,
          },
        ),
      ),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: environmentsKey(client, agentId),
      }),
  });
  const log = useQuery({
    queryKey: [
      ...environmentsKey(client, agentId),
      data.repository_id,
      "log",
      latest.started_at,
    ],
    queryFn: () =>
      unwrap(
        client.GET("/v1/repository-environments/{repository_id}/log", {
          params: of,
        }),
      ),
    enabled: reading,
  });
  const { started_at, finished_at, commit_sha } = latest;
  const time =
    finished_at === null
      ? startedText(t, locale, started_at)
      : timeText(finished_at, locale);
  return (
    <>
      <SettingRow
        title={t("repoEnv.last")}
        description={
          <>
            {time} · {data.branch}{" "}
            <Link
              href={`${GITHUB}${data.name}/commit/${commit_sha}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {commit_sha.slice(0, 7)}
            </Link>
            {finished_at === null
              ? null
              : ` · ${formatSpan(
                  Math.round(
                    (Date.parse(finished_at) - Date.parse(started_at)) / 1_000,
                  ),
                  locale,
                )}`}
          </>
        }
        status={
          <span className="md:hidden in-[[role=dialog]]:hidden">{time}</span>
        }
        actions={
          data.can_manage && data.state !== "running" ? (
            <>
              <RowAction
                aria-haspopup="dialog"
                onClick={() => setReading(true)}
              >
                {t("repoEnv.log")}
              </RowAction>
              {data.can_prepare ? (
                <RowAction
                  aria-disabled={again.isPending || undefined}
                  onClick={() => {
                    if (!again.isPending) again.mutate();
                  }}
                >
                  {t("repoEnv.again")}
                </RowAction>
              ) : null}
            </>
          ) : undefined
        }
        result={
          again.error ? (
            <RefusalNote>{t(errorKey(again.error.code))}</RefusalNote>
          ) : null
        }
      />
      <Dialog open={reading} onOpenChange={setReading}>
        <DialogContent closeLabel={t("common.close")}>
          <DialogHeader>
            <DialogTitle>{t("repoEnv.log.title")}</DialogTitle>
          </DialogHeader>
          {log.data ? (
            <Lines>{log.data.log}</Lines>
          ) : log.isError ? (
            <LoadFailure error={log.error} onRetry={() => void log.refetch()} />
          ) : (
            <Skeleton width="60%" label={t("status.loading.title")} />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

const nthText = (nth: number, locale: Locale) => {
  if (locale !== "en") return nth;
  const { [new Intl.PluralRules("en", { type: "ordinal" }).select(nth)]: end } =
    { one: "st", two: "nd", few: "rd" } as Partial<
      Record<Intl.LDMLPluralRule, string>
    >;
  return `${nth}${end ?? "th"}`;
};

/** Where the last preparation stopped, or what kept it from being used. */
function Stopped({
  latest,
  fix,
}: {
  readonly latest: Latest;
  readonly fix: ReactNode;
}) {
  const { t, locale } = useI18n();
  const { stopped_at, blocked_files = [], again_at, log_end } = latest;
  const blocked = [
    ...latest.blocked.map(({ name, version, reason }) =>
      t("repoEnv.blocked.package", {
        name,
        version: version === "*" ? t("packageSecurity.everyVersion") : version,
        reason: t(
          reason === "known_malware"
            ? "packageSecurity.reason.malware"
            : "packageSecurity.reason.tooNew",
        ),
      }),
    ),
    ...blocked_files.map(({ name, reason }) =>
      t("repoEnv.blocked.file", {
        name,
        reason: t(
          reason === "differs"
            ? "repoEnv.blocked.differs"
            : "repoEnv.blocked.withdrawn",
        ),
      }),
    ),
  ];
  return (
    <SettingsSection
      title={
        stopped_at !== null
          ? t("repoEnv.stopped", { nth: nthText(stopped_at, locale) })
          : t(blocked.length > 0 ? "repoEnv.blocked" : "repoEnv.state.failed")
      }
      description={
        <>
          {blocked.length > 0 ? (
            <span className="block wrap-anywhere">
              {t("repoEnv.blocked.packages", {
                packages: blocked.join(", "),
              })}
            </span>
          ) : null}
          {again_at ? (
            <span className="block">
              {t("repoEnv.blocked.again", { day: dateOf(again_at, locale) })}
            </span>
          ) : null}
          {fix ? t("repoEnv.stopped.body") : null}
        </>
      }
      actions={fix}
    >
      {log_end ? <Lines>{log_end}</Lines> : null}
    </SettingsSection>
  );
}

function AskDialog({
  data,
  agentId,
  open,
  onOpenChange,
}: {
  readonly data: RepositoryEnvironment;
  readonly agentId: string | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const [picked, setPicked] = useState<string>();
  const agent = askable(data, picked);
  // An answer that never came may still have started the session: the same key
  // and agent get that one back.
  const unanswered = useRef<{ key: string; agent: string } | null>(null);
  const ask = useMutation<unknown, ApiError, string>({
    mutationFn: (id) => {
      if (unanswered.current?.agent !== id)
        unanswered.current = { key: crypto.randomUUID(), agent: id };
      return unwrap(
        client.POST("/v1/repository-environments/{repository_id}/sessions", {
          params: {
            path: { repository_id: data.repository_id },
            query: fromList(agentId),
            header: { "Idempotency-Key": unanswered.current.key },
          },
          body: { agent_id: id, locale },
        }),
      );
    },
    // Where another session was at it already, the page says so once read.
    onSuccess: async () => {
      unanswered.current = null;
      await queryClient.invalidateQueries({
        queryKey: environmentsKey(client, agentId),
      });
      onOpenChange(false);
    },
    onError: ({ status }) => {
      if (status < 400 || status >= 500) return;
      unanswered.current = null;
      // Its shell may have been blocked since the page was read.
      void queryClient.invalidateQueries({
        queryKey: environmentsKey(client, agentId),
      });
    },
  });
  const fix = data.state === "failed";
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        ask.reset();
        onOpenChange(next);
      }}
      title={t(fix ? "repoEnv.fix.title" : "repoEnv.ask.title")}
      consequence={t(fix ? "repoEnv.fix.body" : "repoEnv.ask.body")}
      confirmLabel={t("repoEnv.ask.confirm")}
      cancelLabel={t("common.cancel")}
      busy={ask.isPending}
      onConfirm={() => {
        if (agent) ask.mutate(agent.id);
      }}
    >
      {agentId === undefined ? (
        <Field>
          <FieldLabel>{t("repoEnv.ask.agent")}</FieldLabel>
          <NativeSelect
            value={agent?.id}
            disabled={ask.isPending}
            onChange={(event) => setPicked(event.target.value)}
          >
            {data.agents.map(({ id, name, shell_blocked }) => (
              <NativeSelectOption key={id} value={id} disabled={shell_blocked}>
                {name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          {data.agents.some(({ shell_blocked }) => shell_blocked) ? (
            <FieldDescription>{t("repoEnv.ask.shellBlocked")}</FieldDescription>
          ) : null}
        </Field>
      ) : null}
      <RefusalNote>
        {ask.error &&
          t(
            reasonKey(ask.error, {
              shell_blocked: "repoEnv.ask.shellBlocked",
            }) ?? errorKey(ask.error.code),
          )}
      </RefusalNote>
    </ConfirmDialog>
  );
}
