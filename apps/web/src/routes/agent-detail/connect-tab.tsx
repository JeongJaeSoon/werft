import { Link } from "@tanstack/react-router";
import type { Agent } from "@werft-ai/contracts";
import { MoreLink, RowList, SettingsSection } from "@werft-ai/ui";
import { useHasPermission } from "../../auth/guard.tsx";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { AgentPublicWebRead } from "../public-web-read.tsx";
import { AgentAccountChannels } from "./agent-account-channels.tsx";
import { AgentAddresses } from "./egress.tsx";
import { TabSection } from "./placement.tsx";
import { AgentSecrets, HiddenSecrets } from "./secrets.tsx";
import { SectionNavLayout } from "./section-nav.tsx";
import { CutSecrets } from "./team-review.tsx";
import { AgentWebSearch } from "./web-search.tsx";
import { AgentWorkspaceMcp } from "./workspace-mcp.tsx";

/** What the agent reaches outside, but Slack and GitHub, which have tabs of their own. */
export function ConnectTab({ agent }: { readonly agent: Agent }) {
  const { t } = useI18n();
  const manages = useManagesAgent();
  // An older server has no such setting.
  const accountChannels = agent.agent_account_public_channels !== undefined;
  return (
    <SectionNavLayout
      label={t("integrations.sectionNav")}
      groups={[
        {
          items: [
            { id: "con-mcp", label: t("agentWorkspaceMcp.title") },
            ...(accountChannels
              ? [{ id: "con-account", label: t("agentAccountChannels.title") }]
              : []),
            ...(manages
              ? [{ id: "con-addr", label: t("agentEgress.allowed.title") }]
              : []),
            { id: "con-secret", label: t("secrets.title") },
            ...(manages ? [{ id: "con-web", label: t("agentWeb.title") }] : []),
          ],
        },
      ]}
    >
      <TabSection anchor="con-mcp">
        <AgentWorkspaceMcp agentId={agent.id} />
      </TabSection>
      {accountChannels ? (
        <TabSection anchor="con-account">
          <AgentAccountChannels agent={agent} manages={manages} />
        </TabSection>
      ) : null}
      {/* Its admins and the workspace's; the server refuses anyone else. */}
      {manages ? (
        <TabSection anchor="con-addr">
          <AgentAddresses agentId={agent.id} />
        </TabSection>
      ) : null}
      <TabSection anchor="con-secret">
        {manages ? (
          <>
            <CutSecrets agentId={agent.id} />
            <AgentSecrets agent={agent} />
          </>
        ) : (
          <HiddenSecrets />
        )}
      </TabSection>
      {manages ? (
        <TabSection anchor="con-web">
          <AgentWeb agentId={agent.id} />
        </TabSection>
      ) : null}
    </SectionNavLayout>
  );
}

function AgentWeb({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const managesWorkspace = useHasPermission("workspace.manage");
  const title = t("agentWeb.title");
  return (
    <SettingsSection
      title={title}
      actions={
        managesWorkspace ? (
          <MoreLink asChild size="control" arrow>
            <Link to="/settings/workspace/network-access">
              {t("agentEgress.settings")}
            </Link>
          </MoreLink>
        ) : null
      }
    >
      <RowList variant="joined" aria-label={title}>
        <AgentWebSearch agentId={agentId} />
        <AgentPublicWebRead agentId={agentId} />
      </RowList>
    </SettingsSection>
  );
}
