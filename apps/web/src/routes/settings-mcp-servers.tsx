import { Page } from "@werft-ai/ui";
import { useState } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { WorkspaceMcpServers } from "./workspace-mcp-servers.tsx";
import { PersonalMcpReview } from "./workspace-settings.tsx";

export function McpServersScreen() {
  const { t } = useI18n();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  if (!useHasPermission("workspace.manage"))
    return <StatusScreen kind="forbidden" />;
  return (
    <Page
      title={t("settings.mcp.title")}
      description={t("settings.mcp.pageDescription")}
    >
      <WorkspaceMcpServers />
      <OutcomeLine outcome={outcome} />
      <PersonalMcpReview onOutcome={setOutcome} />
    </Page>
  );
}
