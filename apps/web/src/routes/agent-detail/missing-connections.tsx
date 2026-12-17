import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  StatusText,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { useI18n } from "../../i18n/i18n.tsx";
import { useGitHubSettings } from "../workspace-github-access.tsx";
import { agentGitHubQuery } from "./github-activity.ts";
import { slackIdentitiesQuery } from "./slack/queries.ts";

/**
 * What the agent still lacks to be reached, for those who manage it: its
 * Slack app, and the workspace's GitHub App while the agent has GitHub on.
 * An agent whose GitHub was turned off chose that; it lacks nothing. A read
 * that has not answered, or failed, names nothing.
 */
export function MissingConnections({
  agentId,
  onSlack,
}: {
  readonly agentId: string;
  /** Opens the agent's Slack tab, where its app is installed. */
  readonly onSlack: () => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const identities = useQuery(slackIdentitiesQuery(client, agentId));
  const github = useQuery(agentGitHubQuery(client, agentId));
  const settings = useGitHubSettings();
  const noSlack =
    identities.isSuccess &&
    !identities.data.items.some((item) => item.status === "active");
  const noGitHubApp =
    github.isSuccess &&
    github.data.enabled &&
    settings.isSuccess &&
    !settings.data.connections.some(
      (connection) => connection.installations.length > 0,
    );
  if (!noSlack && !noGitHubApp) return null;
  const connect = (name: string) => (
    <>
      {t("agent.missing.connect")}
      <span className="sr-only">: {name}</span>
    </>
  );
  return (
    <Alert data-slot="missing-connections">
      <AlertTitle>{t("agent.missing.title")}</AlertTitle>
      <AlertDescription>
        <ul className="flex flex-col gap-2">
          {noSlack ? (
            <Line status={t("agent.missing.slack")}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onSlack}
              >
                {connect("Slack")}
              </Button>
            </Line>
          ) : null}
          {noGitHubApp ? (
            <Line status={t("agent.missing.github")}>
              <Button asChild variant="outline" size="sm">
                <Link to="/settings/workspace/integrations/github">
                  {connect("GitHub")}
                </Link>
              </Button>
            </Line>
          ) : null}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

function Line({
  status,
  children,
}: {
  readonly status: string;
  readonly children: ReactNode;
}) {
  return (
    // The words wrap in their own column, so every button keeps the right edge.
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3">
      <StatusText status="wait" className="min-w-0 whitespace-normal">
        {status}
      </StatusText>
      {children}
    </li>
  );
}
