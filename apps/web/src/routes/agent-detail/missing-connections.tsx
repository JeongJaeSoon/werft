import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  StatusText,
  Text,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { useHasPermission } from "../../auth/guard.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import {
  githubAppState,
  useGitHubSettings,
} from "../workspace-github-access.tsx";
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
  here = false,
  onSlack,
}: {
  readonly agentId: string;
  /** On the Slack tab, whose steps say it already. */
  readonly here?: boolean;
  /** Opens the agent's Slack tab, where its app is installed. */
  readonly onSlack: () => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const admin = useHasPermission("workspace.manage");
  const identities = useQuery(slackIdentitiesQuery(client, agentId));
  const github = useQuery(agentGitHubQuery(client, agentId));
  const wantsApp = github.data?.enabled === true;
  const settings = useGitHubSettings(wantsApp);
  // Drawn once every read it waits on has settled, so it never grows a line.
  if (identities.isPending || github.isPending) return null;
  if (wantsApp && settings.isPending) return null;
  const unconnected =
    identities.isSuccess &&
    !identities.data.items.some((item) => item.status === "active");
  // One thing at a time: Slack's own steps come before what else is missing.
  if (here && unconnected) return null;
  const noSlack = unconnected;
  const noGitHubApp =
    wantsApp &&
    settings.isSuccess &&
    githubAppState(settings.data) === "pending";
  if (!noSlack && !noGitHubApp) return null;
  const connect = (name: string) => (
    <>
      {t("agent.missing.connect")}
      <span className="sr-only">: {name}</span>
    </>
  );
  return (
    <Alert data-slot="missing-connections">
      <AlertTitle>
        {t("agent.missing.title", {
          count: Number(noSlack) + Number(noGitHubApp),
        })}
      </AlertTitle>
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
              {admin ? (
                <Button asChild variant="outline" size="sm">
                  <Link to="/settings/workspace/integrations/github">
                    {connect("GitHub")}
                  </Link>
                </Button>
              ) : (
                <Text as="span" variant="sub">
                  {t("agentGitHub.askAdmin")}
                </Text>
              )}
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
      <StatusText
        status="wait"
        className="min-w-0 whitespace-normal text-pretty"
      >
        {status}
      </StatusText>
      {children}
    </li>
  );
}
