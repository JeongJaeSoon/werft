import { useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import type { Agent, AgentDetail } from "@werft-ai/contracts";
import {
  EmptyState,
  PageSaysContext,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { useAgentAction } from "../../components/agent-access.tsx";
import { AllowRules } from "../../components/allow-rules.tsx";
import { TAB_ROW, useActiveTabInView } from "../../components/tab-row.ts";
import { useI18n } from "../../i18n/i18n.tsx";
import { AccessLog } from "../access-log.tsx";
import { SecretRequests } from "../secret-requests.tsx";
import { useAgentSecrets } from "../secrets-data.ts";
import { AgentAccountChannels } from "./agent-account-channels.tsx";
import { AgentMcpServerPage } from "./agent-mcp-server.tsx";
import { AgentWeb } from "./agent-web.tsx";
import { AgentBasics, AgentModel } from "./basics.tsx";
import { AgentBuiltinToolsSection } from "./builtin-tools.tsx";
import { AgentDangerZone } from "./delete-agent.tsx";
import { AgentDocker } from "./docker.tsx";
import { AllowedAddresses } from "./egress.tsx";
import { FollowUpsSection } from "./follow-ups.tsx";
import { AgentInstructions } from "./instructions.tsx";
import { AgentIsolation } from "./isolation.tsx";
import { AgentPackages } from "./packages.tsx";
import { TabSection } from "./placement.tsx";
import { RoutinesTab } from "./routines.tsx";
import { AgentSecrets } from "./secrets.tsx";
import { CutSecrets } from "./team-review.tsx";
import { AgentWorkspaceMcp } from "./workspace-mcp.tsx";

interface PageProps {
  readonly detail: AgentDetail;
  readonly manages: boolean;
}

export function GeneralPage({ detail, manages }: PageProps) {
  return (
    <>
      <TabSection anchor="set-basic">
        <AgentBasics detail={detail} manages={manages} />
      </TabSection>
      {manages ? (
        <AgentDangerZone anchor="set-danger" agent={detail.agent} />
      ) : null}
    </>
  );
}

export function InstructionsPage({ detail, manages }: PageProps) {
  return (
    <>
      <TabSection anchor="set-model">
        <AgentModel detail={detail} manages={manages} />
      </TabSection>
      <TabSection anchor="set-instr">
        <AgentInstructions detail={detail} />
      </TabSection>
      <TabSection anchor="set-allow-rules">
        <AllowRules
          place={{
            kind: "agent",
            id: detail.agent.id,
            settingsId: detail.agent.active_settings_id,
          }}
        />
      </TabSection>
    </>
  );
}

export function RuntimePage({ detail }: { readonly detail: AgentDetail }) {
  return (
    <>
      <TabSection anchor="set-tools">
        <AgentBuiltinToolsSection
          agentId={detail.agent.id}
          settingsId={detail.agent.active_settings_id}
        />
      </TabSection>
      <TabSection anchor="set-isolation">
        <AgentIsolation detail={detail} />
      </TabSection>
      <TabSection anchor="set-docker">
        <AgentDocker detail={detail} />
      </TabSection>
    </>
  );
}

export function McpPage({
  agent,
  manages,
}: {
  readonly agent: Agent;
  readonly manages: boolean;
}) {
  const { server } = useSearch({ strict: false });
  if (server !== undefined)
    return <AgentMcpServerPage agent={agent} name={server} />;
  return (
    <>
      <AgentWorkspaceMcp agentId={agent.id} />
      <TabSection anchor="con-account">
        <AgentAccountChannels agent={agent} manages={manages} />
      </TabSection>
    </>
  );
}

/** A page's own tabs. The hash names the one on show; the first goes without. */
function PageTabs({
  label,
  tabs,
}: {
  readonly label: string;
  readonly tabs: readonly [PageTab, ...PageTab[]];
}) {
  const hash = useLocation({ select: (location) => location.hash });
  const navigate = useNavigate();
  const shown = tabs.find((tab) => tab.id === hash) ?? tabs[0];
  const row = useActiveTabInView(shown.id);
  return (
    <Tabs
      value={shown.id}
      onValueChange={(next) =>
        void navigate({
          to: ".",
          search: true,
          hash: next === tabs[0].id ? "" : next,
          replace: true,
          resetScroll: false,
        })
      }
      className="min-w-0 gap-(--werft-space-tab-gap)"
    >
      <TabsList ref={row} variant="line" aria-label={label} className={TAB_ROW}>
        {tabs.map((tab) => (
          <TabsTrigger key={tab.id} value={tab.id}>
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((tab) => (
        <TabsContent
          key={tab.id}
          value={tab.id}
          className="flex flex-col gap-8"
        >
          <PageSaysContext.Provider value={tab.label}>
            {tab.body}
          </PageSaysContext.Provider>
        </TabsContent>
      ))}
    </Tabs>
  );
}

interface PageTab {
  readonly id: string;
  readonly label: string;
  readonly body: ReactNode;
}

export function RoutinesPage({
  agentId,
  manages,
}: {
  readonly agentId: string;
  readonly manages: boolean;
}) {
  const { t } = useI18n();
  return (
    <PageTabs
      label={t("menu.routines")}
      tabs={[
        {
          id: "routines",
          label: t("menu.routines"),
          body: <RoutinesTab agentId={agentId} manages={manages} />,
        },
        {
          id: "watching",
          label: t("agent.followUps.title"),
          body: <FollowUpsSection agentId={agentId} manages={manages} />,
        },
      ]}
    />
  );
}

/** What stands in place of a page for someone who may not read it. */
function ManagersOnly() {
  const { t } = useI18n();
  return <EmptyState framed size="sm" title={t("agent.onlyManagers")} />;
}

export function SecretsPage({
  agent,
  manages,
}: {
  readonly agent: Agent;
  readonly manages: boolean;
}) {
  const { t } = useI18n();
  if (!manages) return <ManagersOnly />;
  return (
    <PageTabs
      label={t("menu.secrets")}
      tabs={[
        {
          id: "con-secret",
          label: t("menu.secrets"),
          body: (
            <>
              <CutSecrets agentId={agent.id} />
              <AgentSecrets agent={agent} />
            </>
          ),
        },
        {
          id: "con-secret-log",
          label: t("secrets.requests.title"),
          body: <AgentSecretRequests agentId={agent.id} />,
        },
      ]}
    />
  );
}

function AgentSecretRequests({ agentId }: { readonly agentId: string }) {
  const secrets = useAgentSecrets(agentId).data?.connections ?? [];
  return <SecretRequests agentId={agentId} secrets={secrets} />;
}

export function NetworkPage({ detail, manages }: PageProps) {
  const { t } = useI18n();
  const readsLog = useAgentAction("egress_access.read");
  const agentId = detail.agent.id;
  const packages = (
    <TabSection anchor="set-packages">
      <AgentPackages detail={detail} />
    </TabSection>
  );
  const log = {
    id: "con-log",
    label: t("accessLog.title"),
    body: <AccessLog agentId={agentId} />,
  } as const;
  if (!manages) {
    const allowed = (
      <>
        <ManagersOnly />
        {packages}
      </>
    );
    return readsLog ? (
      <PageTabs
        label={t("menu.network")}
        tabs={[
          {
            id: "con-addr",
            label: t("agentEgress.allowed.title"),
            body: allowed,
          },
          log,
        ]}
      />
    ) : (
      allowed
    );
  }
  return (
    <PageTabs
      label={t("menu.network")}
      tabs={[
        {
          id: "con-addr",
          label: t("agentEgress.allowed.title"),
          body: (
            <>
              <AllowedAddresses agentId={agentId} />
              {packages}
            </>
          ),
        },
        log,
        {
          id: "con-web",
          label: t("networkAccess.tab.web"),
          body: <AgentWeb agentId={agentId} />,
        },
      ]}
    />
  );
}
