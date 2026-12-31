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
import { ToastProvider } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { MaskingRules } from "./masking-rules.tsx";
import type { RuleLink as RuleLinkType } from "./masking-rules-data.ts";
import { networkAccessQuery } from "./network-access.tsx";
import { allowedText } from "./network-access-rules.tsx";
import { SecretRequests } from "./secret-requests.tsx";
import { secretName, workspaceSecretsQuery } from "./secrets-data.ts";
import { useSecretDialogs } from "./secrets-dialogs.tsx";
import { SecretsTable } from "./secrets-table.tsx";

/**
 * The open tab, the secrets, the first one, going without, and on the masking
 * rules' the form that is open.
 */
export const secretsSearch = ({
  tab,
  rule,
}: Record<string, unknown>): {
  tab?: "requests" | "rules" | undefined;
  rule?: string | undefined;
} => ({
  tab: tab === "requests" || tab === "rules" ? tab : undefined,
  rule: tab === "rules" && typeof rule === "string" ? rule : undefined,
});

const RuleLink: RuleLinkType = ({ rule, ...props }) => (
  <RouterLink
    {...props}
    to="/settings/workspace/secrets"
    search={secretsSearch({ tab: "rules", rule })}
  />
);

/** Settings > Connections and tools > Secrets: the workspace owners'. */
export function SecretsScreen() {
  const { t } = useI18n();
  if (!useHasPermission("workspace.manage"))
    return (
      <Page title={t("secrets.title")}>
        <StatusScreen kind="forbidden" />
      </Page>
    );
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <Secrets />
    </ToastProvider>
  );
}

function Secrets() {
  const { t } = useI18n();
  const { client } = useWerft();
  const listed = useQuery(workspaceSecretsQuery(client));
  const destinations = useQuery(networkAccessQuery(client));
  const { tab = "list", rule = null } = useSearch({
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
  const [before, between, after] = t("secrets.elsewhere").split(
    /\{(?:mcp|integrations)\}/,
  );
  const rules = (
    <MaskingRules
      open={rule}
      RuleLink={RuleLink}
      onLeave={() =>
        void navigate({
          to: "/settings/workspace/secrets",
          search: secretsSearch({ tab: "rules" }),
        })
      }
    />
  );
  // A rule's form has the page to itself, with its own way back to the list.
  if (rule !== null) return <Page title={t("secrets.title")}>{rules}</Page>;
  return (
    <Page
      title={t("secrets.title")}
      description={
        tab === "rules" ? undefined : t("secrets.workspace.description")
      }
      // On both its tabs: under the title on a phone, it holds the tabs' place.
      actions={
        listed.isSuccess && tab !== "rules" ? addButton("default") : null
      }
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
        className="gap-[var(--werft-space-section)]"
      >
        <TabsList
          variant="line"
          aria-label={t("secrets.title")}
          className={TAB_ROW}
        >
          <TabsTrigger value="list">{t("secrets.title")}</TabsTrigger>
          <TabsTrigger value="requests">
            {t("secrets.requests.title")}
          </TabsTrigger>
          <TabsTrigger value="rules">{t("maskingRules.title")}</TabsTrigger>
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
              // An older API does not tell it.
              requests={
                secrets.some(({ methods }) => methods !== undefined)
                  ? (secret) => allowedText(t, secret)
                  : undefined
              }
              rows={secrets.map((secret) => ({
                secret,
                actions: (
                  <RowAction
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
            {t("secrets.onlyOne")} {before}
            <Link asChild>
              <RouterLink to="/settings/workspace/mcp-servers">
                {t("settings.mcp.nav")}
              </RouterLink>
            </Link>
            {between}
            <Link asChild>
              <RouterLink to="/settings/workspace/integrations/slack">
                {t("integrations.nav")}
              </RouterLink>
            </Link>
            {after}
          </Text>
        </TabsContent>
        <TabsContent
          value="requests"
          className="flex flex-col gap-[var(--werft-space-section)]"
        >
          <SecretRequests agentId={null} secrets={secrets} />
        </TabsContent>
        <TabsContent value="rules">{rules}</TabsContent>
      </Tabs>
      {dialogs}
    </Page>
  );
}
