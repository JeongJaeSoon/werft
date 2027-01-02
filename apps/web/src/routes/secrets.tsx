import { useQuery } from "@tanstack/react-query";
import {
  Link as RouterLink,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { useWerft } from "@werft-ai/react";
import {
  EmptyState,
  Link,
  Page,
  RowAction,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { TAB_ROW } from "../components/tab-row.ts";
import { withNodes } from "../components/with-nodes.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { networkAccessQuery } from "./network-access.tsx";
import { allowedText } from "./network-access-rules.tsx";
import { SecretRequests } from "./secret-requests.tsx";
import { secretName, workspaceSecretsQuery } from "./secrets-data.ts";
import { useSecretDialogs } from "./secrets-dialogs.tsx";
import { SecretsTable } from "./secrets-table.tsx";

/** The open tab; the secrets, the first one, go without. */
export const secretsSearch = ({
  tab,
}: Record<string, unknown>): { tab?: "requests" | undefined } => ({
  tab: tab === "requests" ? tab : undefined,
});

/** The workspace's secrets: the workspace owners'. */
export function SecretsScreen() {
  const { t } = useI18n();
  if (!useHasPermission("workspace.manage"))
    return (
      <Page title={t("menu.secrets")}>
        <StatusScreen kind="forbidden" />
      </Page>
    );
  return <Secrets />;
}

function Secrets() {
  const { t } = useI18n();
  const { client } = useWerft();
  const listed = useQuery(workspaceSecretsQuery(client));
  const destinations = useQuery(networkAccessQuery(client));
  const { tab = "list" } = useSearch({
    from: "/authed/settings/workspace/secrets",
  });
  const navigate = useNavigate();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const secrets = listed.data?.connections ?? [];
  const { addButton, change, dialogs } = useSecretDialogs({
    owner: null,
    own: secrets,
    workspace: [],
    addresses: destinations.data?.items.filter(
      ({ agent_id }) => agent_id === null,
    ),
    onOutcome: setOutcome,
  });
  return (
    <Page
      title={t("menu.secrets")}
      description={t("secrets.workspace.description")}
      // On both tabs: under the title on a phone, it holds the tabs' place.
      actions={listed.isSuccess ? addButton : null}
    >
      <OutcomeLine outcome={outcome} live />
      <Tabs
        value={tab}
        onValueChange={(next) => {
          setOutcome(null);
          void navigate({
            to: "/settings/workspace/secrets",
            search: secretsSearch({ tab: next }),
          });
        }}
        className="gap-(--werft-space-tab-gap)"
      >
        <TabsList
          variant="line"
          aria-label={t("menu.secrets")}
          className={TAB_ROW}
        >
          <TabsTrigger value="list">{t("menu.secrets")}</TabsTrigger>
          <TabsTrigger value="requests">
            {t("secrets.requests.title")}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="list" className="flex flex-col gap-2">
          {listed.isPending ? (
            <Skeleton width="60%" label={t("status.loading.title")} />
          ) : listed.isError ? (
            <LoadFailure
              error={listed.error}
              onRetry={() => void listed.refetch()}
            />
          ) : secrets.length === 0 ? (
            <EmptyState framed title={t("secrets.empty.workspace")} />
          ) : (
            <SecretsTable
              requests={(secret) => allowedText(t, secret)}
              rows={secrets.map((secret) => ({
                secret,
                opens: true,
                actions: (
                  <RowAction
                    data-opens-row=""
                    aria-label={t("secrets.change.for", {
                      name: secretName(secret),
                    })}
                    onClick={(event) => change(secret, event.currentTarget)}
                  >
                    {t("secrets.change")}
                  </RowAction>
                ),
              }))}
            />
          )}
          <Text variant="meta">
            {t("secrets.onlyOne")}{" "}
            {withNodes((vars) => t("secrets.elsewhere", vars), {
              mcp: (
                <Link asChild>
                  <RouterLink to="/settings/workspace/mcp-servers">
                    {t("menu.mcp")}
                  </RouterLink>
                </Link>
              ),
              integrations: (
                <Link asChild>
                  <RouterLink to="/settings/workspace/integrations/slack">
                    {t("menu.slack")}
                  </RouterLink>
                </Link>
              ),
              github: (
                <Link asChild>
                  <RouterLink to="/settings/workspace/integrations/github">
                    GitHub
                  </RouterLink>
                </Link>
              ),
            })}
          </Text>
        </TabsContent>
        <TabsContent
          value="requests"
          className="flex flex-col gap-[var(--werft-space-section)]"
        >
          <SecretRequests agentId={null} secrets={secrets} />
        </TabsContent>
      </Tabs>
      {dialogs}
    </Page>
  );
}
