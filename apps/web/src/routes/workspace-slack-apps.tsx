import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type { ListWorkspaceSlackAppsResponse } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  buttonVariants,
  Code,
  ConfirmDialog,
  EmptyState,
  FieldError,
  RowAction,
  RowList,
  RowListItem,
  SettingsSection,
  Skeleton,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { Fragment, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { useHasPermission, useMe } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, ResultLine } from "../components/outcome.tsx";
import { SlackAppCheck } from "../components/slack-app-check.tsx";
import { type Translate, useI18n } from "../i18n/i18n.tsx";
import {
  appDeletedKey,
  slackFailure,
  teamsOf,
} from "./agent-detail/slack/shared.ts";
import { sectionTarget } from "./section-target.ts";

type MadeApp = ListWorkspaceSlackAppsResponse["items"][number];

/** The workspace's own app is no agent's: it has a section of its own. */
export const agentSlackApps = (items: readonly MadeApp[]) =>
  items.filter((item) => item.slack_app.kind === "agent");

/** The apps the console made; only owners may read them. */
export function useWorkspaceSlackApps() {
  const { client } = useWerft();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const canManage = useHasPermission("workspace.manage");
  return useQuery({
    queryKey: scopedKey(client, "workspace", workspaceId, "slack-apps"),
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspaces/{id}/slack/apps", {
          params: { path: { id: workspaceId } },
        }),
      ),
    enabled: workspaceId !== "" && canManage,
  });
}

/**
 * The Slack apps the console made: their state, changed elsewhere. Only an
 * owner reads them, so only the Slack card of one shows this.
 */
export function SlackApps() {
  const { t } = useI18n();
  const apps = useWorkspaceSlackApps();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const items = agentSlackApps(apps.data?.items ?? []);
  // An older API does not say.
  const left = apps.data?.left_in_slack ?? [];
  const none = items.length === 0 && left.length === 0;

  return (
    <SettingsSection
      {...sectionTarget("slack-apps")}
      titleAs="h3"
      title={t("workspace.slackApps")}
      box={apps.isPending || apps.isError || none}
      result={<ResultLine outcome={outcome} />}
    >
      {apps.isPending ? (
        <Skeleton width="50%" label={t("status.loading.title")} />
      ) : apps.isError ? (
        <LoadFailure error={apps.error} onRetry={() => void apps.refetch()} />
      ) : none ? (
        <EmptyState size="sm" title={t("workspace.slackAppsEmpty")} />
      ) : (
        <>
          {left.length > 0 ? (
            <LeftInSlack items={left} onOutcome={setOutcome} />
          ) : null}
          <MadeElsewhere items={items} />
          {items.length > 0 ? (
            <AppTable items={items} onOutcome={setOutcome} />
          ) : null}
        </>
      )}
    </SettingsSection>
  );
}

const nameOfApp = (item: MadeApp, t: Translate) =>
  item.slack_app.kind === "link"
    ? t("slackSystem.title")
    : (item.agent?.name ?? t("workspace.slackAppsNoAgent"));

/** The apps the token cannot manage, one alert per Slack workspace they are in. */
function MadeElsewhere({ items }: { readonly items: readonly MadeApp[] }) {
  const { t } = useI18n();
  const names = new Map<string, string[]>();
  let to = "";
  for (const item of items) {
    const change = item.slack_app.token_team_changed;
    if (!change) continue;
    to = change.token_team_id;
    const from = change.made_in_team_id;
    names.set(from, [...(names.get(from) ?? []), nameOfApp(item, t)]);
  }
  return [...names].map(([from, apps]) => (
    <Alert key={from} variant="amber">
      <AlertTitle>{t("slack.teamChanged.title")}</AlertTitle>
      <AlertDescription className="wrap-anywhere">
        {t("workspace.slackAppsTeamChanged", {
          from,
          to,
          apps: apps.join(", "),
        })}
      </AlertDescription>
    </Alert>
  ));
}

/** Apps deleted here that wait for an owner to take them out of Slack. */
function LeftInSlack({
  items,
  onOutcome,
}: {
  readonly items: readonly MadeApp[];
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const nameOf = (item: MadeApp) => nameOfApp(item, t);
  const recheck = useMutation({
    onMutate: () =>
      onOutcome({ kind: "notice", text: t("slack.eventsUrl.checking") }),
    mutationFn: (item: MadeApp) =>
      unwrap(
        client.POST("/v1/workspaces/{id}/slack/apps/{app_id}/cleanup", {
          params: { path: { id: workspaceId, app_id: item.slack_app.id } },
        }),
      ),
    onSuccess: async ({ slack_cleanup }, item) => {
      const name = nameOf(item);
      await cache.invalidateQueries({
        queryKey: scopedKey(client, "workspace", workspaceId, "slack-apps"),
      });
      if (slack_cleanup === null) return onOutcome(null);
      onOutcome(
        slack_cleanup.outcome === "done"
          ? { kind: "notice", text: t("slack.appCheck.gone", { name }) }
          : slack_cleanup.retrying
            ? { kind: "notice", text: t("slack.appCheck.retrying", { name }) }
            : { kind: "error", text: t("slack.appCheck.stillLeft", { name }) },
      );
    },
    onError: (error) =>
      onOutcome({ kind: "error", text: slackFailure(error, t) }),
  });
  return (
    <RowList variant="joined" aria-label={t("slack.state.uncertain")}>
      {items.map((item) => (
        <RowListItem key={item.slack_app.id}>
          <SlackAppCheck
            name={nameOf(item)}
            appId={item.slack_app.app_id}
            action={
              <Button
                type="button"
                disabled={recheck.isPending}
                busy={
                  recheck.isPending &&
                  recheck.variables === item &&
                  t("slack.working")
                }
                onClick={() => recheck.mutate(item)}
              >
                {t("slack.appCheck.recheck")}
              </Button>
            }
          >
            {t(
              item.slack_app.secrets.slack_bot_token.configured
                ? "slack.appCheck.tokenLeft"
                : "slack.appCheck.left",
            )}
          </SlackAppCheck>
        </RowListItem>
      ))}
    </RowList>
  );
}

/** Takes a deleted agent's app out of Slack: no page of the agent is left to. */
function DeleteApp({
  item,
  name,
  onOutcome,
}: {
  readonly item: MadeApp;
  readonly name: string;
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const [asking, setAsking] = useState(false);
  const remove = useMutation({
    onMutate: () => onOutcome(null),
    mutationFn: () =>
      unwrap(
        client.DELETE("/v1/workspaces/{id}/slack/apps/{app_id}", {
          params: { path: { id: workspaceId, app_id: item.slack_app.id } },
        }),
      ),
    onSuccess: async ({ slack_cleanup }) => {
      onOutcome({ kind: "notice", text: t(appDeletedKey(slack_cleanup)) });
      setAsking(false);
      await cache.invalidateQueries({
        queryKey: scopedKey(client, "workspace", workspaceId, "slack-apps"),
      });
    },
  });
  return (
    <>
      <RowAction
        aria-label={`${t("slack.delete")}: ${name}`}
        onClick={() => {
          remove.reset();
          setAsking(true);
        }}
      >
        {t("slack.delete")}
      </RowAction>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t("workspace.slackAppsDeleteTitle", { name })}
        consequence={t("workspace.slackAppsDeleteWarning")}
        target={
          item.slack_app.app_id
            ? `${t("slack.appId")} ${item.slack_app.app_id}`
            : undefined
        }
        confirmLabel={t("slack.delete")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={remove.isPending}
        onConfirm={() => remove.mutate()}
      >
        {item.slack_app.token_team_changed ? (
          <Text>
            {t(
              "slack.teamChanged.delete",
              teamsOf(item.slack_app.token_team_changed),
            )}
          </Text>
        ) : null}
        {remove.error ? (
          <FieldError>{slackFailure(remove.error, t)}</FieldError>
        ) : null}
      </ConfirmDialog>
    </>
  );
}

function AppTable({
  items,
  onOutcome,
}: {
  readonly items: readonly MadeApp[];
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t, locale } = useI18n();
  return (
    <TableContainer label={t("workspace.slackAppsList")} framed>
      <Table stackOnPhone aria-label={t("workspace.slackAppsList")}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={1.4}>
              {t("workspace.slackAppsApp")}
            </TableHead>
            <TableHead scope="col" ratio={1}>
              {t("workspace.slackAppsState")}
            </TableHead>
            <TableHead scope="col" ratio={1}>
              {t("workspace.slackAppsUpdated")}
            </TableHead>
            <TableHead scope="col" ratio={0} variant="actions">
              <span className="sr-only">{t("workspace.slackAppsMore")}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => {
            const name = item.agent?.name ?? t("workspace.slackAppsNoAgent");
            const updated = (
              <TableTime
                value={item.slack_app.updated_at}
                locale={locale}
                dateAlone
              />
            );
            const appId = item.slack_app.app_id;
            return (
              <TableRow key={item.slack_app.id}>
                <TableCell
                  summary={
                    <TableFacts
                      facts={[
                        <AppState key="state" item={item} />,
                        <Fragment key="updated">{updated}</Fragment>,
                      ]}
                    />
                  }
                >
                  {name}{" "}
                  {appId ? (
                    <Code className="text-muted-foreground">{appId}</Code>
                  ) : (
                    <Text as="span" variant="meta">
                      {t("workspace.slackAppsNoId")}
                    </Text>
                  )}
                </TableCell>
                <TableCell>
                  <AppState item={item} />
                </TableCell>
                <TableCell>{updated}</TableCell>
                <TableCell variant="actions" keepOnPhone>
                  {item.agent?.deleted ? (
                    item.slack_app.state === "created" ? (
                      <DeleteApp
                        item={item}
                        name={name}
                        onOutcome={onOutcome}
                      />
                    ) : null
                  ) : item.agent ? (
                    <Link
                      to="/agents/$id"
                      params={{ id: item.agent.id }}
                      search={{ tab: "slack" }}
                      className={buttonVariants({
                        variant: "outline",
                        size: "sm",
                      })}
                    >
                      {t("workspace.slackAppsMore")}
                      <span className="sr-only">: {name}</span>
                    </Link>
                  ) : null}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function AppState({ item }: { readonly item: MadeApp }) {
  const { t } = useI18n();
  const { state } = item.slack_app;
  const connected = state === "created" && !!item.agent?.installed;
  return (
    <>
      {item.agent?.deleted ? (
        <StatusText status="idle">
          {t("workspace.slackAppsAgentDeleted")}
        </StatusText>
      ) : item.slack_app.uncertain ? (
        <StatusText status="wait">{t("slack.state.uncertain")}</StatusText>
      ) : state === "creating" ? (
        <StatusText status="run">{t("workspace.slackAppsCreating")}</StatusText>
      ) : state === "deleting" ? (
        <StatusText status="failed">
          {t("workspace.slackAppsDeleting")}
        </StatusText>
      ) : connected ? (
        <StatusText status="done">
          {t("workspace.slackAppsConnected")}
        </StatusText>
      ) : (
        <StatusText status="idle">
          {t("workspace.slackAppsNotInstalled")}
        </StatusText>
      )}
      {connected ? (
        <Text as="span" variant="meta" className="ml-2">
          @{item.agent?.slug}
        </Text>
      ) : null}
    </>
  );
}
