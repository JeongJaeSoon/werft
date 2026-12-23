import { useIsFetching, useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type { ListWorkspaceSlackAppsResponse } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Code,
  cn,
  EmptyState,
  linkVariants,
  RelativeTime,
  RowLines,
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
import { useEffect, useRef } from "react";
import { scopedKey } from "../api/queries.ts";
import { useHasPermission, useMe } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { sectionTarget } from "./integration-sections.tsx";

type MadeApp = ListWorkspaceSlackAppsResponse["items"][number];

const SLACK_APPS_ANCHOR = "slack-apps";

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
      box={apps.isPending || apps.isError || apps.data.items.length === 0}
    >
      {apps.isPending ? (
        <Skeleton width="50%" label={t("status.loading.title")} />
      ) : apps.isError ? (
        <LoadFailure error={apps.error} onRetry={() => void apps.refetch()} />
      ) : apps.data.items.length === 0 ? (
        <EmptyState size="sm" title={t("workspace.slackAppsEmpty")} />
      ) : (
        <AppTable items={apps.data.items} />
      )}
    </SettingsSection>
  );
}

function AppTable({ items }: { readonly items: readonly MadeApp[] }) {
  const { t, locale } = useI18n();
  return (
    <TableContainer label={t("workspace.slackAppsList")} framed>
      <Table aria-label={t("workspace.slackAppsList")}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={1.4}>
              {t("workspace.slackAppsApp")}
            </TableHead>
            <TableHead scope="col" ratio={1} className="max-md:hidden">
              {t("workspace.slackAppsAgent")}
            </TableHead>
            <TableHead scope="col" ratio={0} variant="nowrap">
              {t("workspace.slackAppsState")}
            </TableHead>
            <TableHead
              scope="col"
              ratio={0}
              variant="nowrap"
              className="max-md:hidden"
            >
              {t("workspace.slackAppsUpdated")}
            </TableHead>
            <TableHead scope="col" ratio={0} variant="actions">
              <span className="sr-only">{t("workspace.slackAppsMore")}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => {
            const name =
              item.slack_app.kind === "link"
                ? t("workspace.slackAppsLinkApp")
                : t("workspace.slackAppsAgentApp", {
                    name: item.agent?.name ?? t("workspace.slackAppsNoAgent"),
                  });
            const updated = (
              <RelativeTime
                value={item.slack_app.updated_at}
                locale={locale}
                className="whitespace-nowrap"
              />
            );
            return (
              <TableRow key={item.slack_app.id}>
                <TableCell className="whitespace-normal py-2">
                  <RowLines>
                    <Text
                      as="span"
                      weight="medium"
                      className="[overflow-wrap:anywhere]"
                    >
                      {name}
                    </Text>
                    <Code className="text-muted-foreground">
                      {item.slack_app.app_id ?? t("workspace.slackAppsNoId")}
                    </Code>
                    {/* Plain text: the row's details link already opens the agent.
                    A phone drops those two columns. */}
                    <Text as="span" variant="meta" className="md:hidden">
                      {item.agent?.name ?? t("workspace.slackAppsNoAgent")}
                      {" · "}
                      {updated}
                    </Text>
                  </RowLines>
                </TableCell>
                <TableCell className="whitespace-normal text-muted-foreground max-md:hidden">
                  {item.agent ? (
                    <Link
                      to="/agents/$id"
                      params={{ id: item.agent.id }}
                      className={cn(linkVariants(), "[overflow-wrap:anywhere]")}
                    >
                      {item.agent.name}
                    </Link>
                  ) : (
                    t("workspace.slackAppsNoAgent")
                  )}
                </TableCell>
                <TableCell variant="nowrap" className="max-w-48">
                  <AppState item={item} />
                </TableCell>
                <TableCell
                  variant="nowrap"
                  className="text-caption text-muted-foreground max-md:hidden"
                >
                  {updated}
                </TableCell>
                <TableCell variant="actions">
                  {item.agent ? (
                    <Link
                      to="/agents/$id"
                      params={{ id: item.agent.id }}
                      search={{ tab: "slack" }}
                      className={linkVariants()}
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
  const { state, kind, secrets } = item.slack_app;
  const link = kind === "link";
  // Sign in with Slack needs the client secret; an agent app needs its bot installed.
  const connected =
    state === "created" &&
    (link ? secrets.slack_client_secret.configured : !!item.agent?.installed);
  return (
    <RowLines>
      {state === "creating" ? (
        <Badge>{t("workspace.slackAppsCreating")}</Badge>
      ) : state === "deleting" ? (
        <Badge variant="red">{t("workspace.slackAppsDeleting")}</Badge>
      ) : connected ? (
        <Badge variant="green">{t("workspace.slackAppsConnected")}</Badge>
      ) : link ? (
        <Badge>{t("workspace.slackAppsNoSecret")}</Badge>
      ) : (
        <Badge>{t("workspace.slackAppsNotInstalled")}</Badge>
      )}
      {connected ? (
        <Text as="span" variant="meta" truncate className="max-w-full">
          {link ? t("workspace.slackAppsSignIn") : `@${item.agent?.slug}`}
        </Text>
      ) : null}
    </RowLines>
  );
}
