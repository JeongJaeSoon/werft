import { Link } from "@tanstack/react-router";
import { MoreLink, RowList, SettingsSection } from "@werft-ai/ui";
import { useHasPermission } from "../../auth/guard.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { AgentPublicWebRead } from "../public-web-read.tsx";
import { AgentWebSearch } from "./web-search.tsx";

/** The agent's web search and public web reading. */
export function AgentWeb({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const managesWorkspace = useHasPermission("workspace.manage");
  const title = t("agentWeb.title");
  return (
    <SettingsSection
      title={title}
      actions={
        managesWorkspace ? (
          <MoreLink asChild size="control" arrow>
            <Link
              to="/settings/workspace/network-access"
              search={{ tab: "web" }}
            >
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
