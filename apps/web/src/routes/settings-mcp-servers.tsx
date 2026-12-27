import { Page } from "@werft-ai/ui";
import { useHasPermission } from "../auth/guard.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { WorkspaceMcpServers } from "./workspace-mcp-servers.tsx";

export function McpServersScreen() {
  const { t } = useI18n();
  if (!useHasPermission("workspace.manage"))
    return <StatusScreen kind="forbidden" />;
  return (
    <Page
      title={t("settings.mcp.title")}
      description={t("settings.mcp.pageDescription")}
    >
      <WorkspaceMcpServers />
    </Page>
  );
}
