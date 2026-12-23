import { Page } from "@werft-ai/ui";
import { useState } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { WorkspaceMcpServers } from "./workspace-mcp-servers.tsx";
import { PersonalMcpReview } from "./workspace-settings.tsx";

export function McpServersScreen() {
  const { t } = useI18n();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const manages = useHasPermission("workspace.manage");
  return (
    <Page
      title={t("settings.mcp.title")}
      description={t("settings.mcp.pageDescription")}
    >
      <WorkspaceMcpServers />
      {manages ? (
        <>
          <OutcomeLine outcome={outcome} />
          <PersonalMcpReview onOutcome={setOutcome} />
        </>
      ) : null}
    </Page>
  );
}
