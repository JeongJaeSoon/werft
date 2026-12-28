import {
  useIsFetching,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type { ListWorkspaceSlackAppsResponse } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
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
import { Fragment, useEffect, useRef, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { useHasPermission, useMe } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { SlackAppCheck } from "../components/slack-app-check.tsx";
import { type Translate, useI18n } from "../i18n/i18n.tsx";
import { appDeletedKey, slackFailure } from "./agent-detail/slack/shared.ts";
import { sectionTarget } from "./integration-sections.tsx";

type MadeApp = ListWorkspaceSlackAppsResponse["items"][number];

const SLACK_APPS_ANCHOR = "slack-apps";

/** The workspace's own app is no agent's: it has a section of its own. */
export const agentSlackApps = (items: readonly MadeApp[]) =>
  items.filter((item) => item.slack_app.kind === "agent");

/** The apps the console made; only admins may read them. */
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
 * admin reads them, so only the Slack card of one shows this.
 */
export function SlackApps() {
  const { t } = useI18n();
  const { client } = useWerft();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const canManage = useHasPermission("workspace.manage");
  const apps = useWorkspaceSlackApps();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const items = agentSlackApps(apps.data?.items ?? []);
  // An older API does not say.
  const left = apps.data?.left_in_slack ?? [];
  const none = items.length === 0 && left.length === 0;
  const anchored = useLocation({
    select: (location) => location.hash === SLACK_APPS_ANCHOR,
  });
  const loading =
    useIsFetching({ queryKey: scopedKey(client, "workspace", workspaceId) }) >
      0 ||
    (canManage && apps.isPending);
  const scrolled = useRef(false);
  // The router scrolls to the hash on render, while the cards above this one
  // are still loading and the page is too short to move; land here once
  // they have settled.
  useEffect(() => {
    if (!anchored || loading || scrolled.current) return;
    scrolled.current = true;
    document.getElementById(SLACK_APPS_ANCHOR)?.scrollIntoView({
      block: "start",
    });
  }, [anchored, loading]);

  return (
    <SettingsSection
      {...sectionTarget(SLACK_APPS_ANCHOR)}
      titleAs="h3"
      title={t("workspace.slackApps")}
      description={t("workspace.slackAppsHint")}
      box={apps.isPending || apps.isError || none}
    >
      {left.length > 0 || outcome ? (
        <OutcomeLine outcome={outcome} live />
      ) : null}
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
          {items.length > 0 ? (
            <AppTable items={items} onOutcome={setOutcome} />
          ) : null}
        </>
      )}
    </SettingsSection>
  );
}

/** What Slack lists the app under. */
const nameInSlack = (item: MadeApp, workspace: string, t: Translate) =>
  item.slack_app.kind === "link"
    ? `Werft · ${workspace}`
    : (item.agent?.name ?? t("workspace.slackAppsNoAgent"));

/** Apps deleted here that wait for an admin to take them out of Slack. */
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
  const workspace = useMe()?.workspace;
  const workspaceId = workspace?.id ?? "";
  const nameOf = (item: MadeApp) => nameInSlack(item, workspace?.name ?? "", t);
  const recheck = useMutation({
    onMutate: () => onOutcome(null),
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
      if (slack_cleanup === null) return;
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
                onClick={() => recheck.mutate(item)}
              >
                {t(
                  recheck.isPending && recheck.variables === item
                    ? "slack.working"
                    : "slack.appCheck.recheck",
                )}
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
        <Text as="span" variant="meta" className="ml-1.5">
          @{item.agent?.slug}
        </Text>
      ) : null}
    </>
  );
}
