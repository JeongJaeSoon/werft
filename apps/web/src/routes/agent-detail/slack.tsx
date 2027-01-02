import { useSearch } from "@tanstack/react-router";
import type { AgentDetail } from "@werft-ai/contracts";
import { EmptyState } from "@werft-ai/ui";
import { useEffect, useRef, useState } from "react";
import { useManagesAgent } from "../../components/agent-access.tsx";
import {
  ConnectionPage,
  ConnectionParts,
  ConnectionSection,
} from "../../components/connection-page.tsx";
import { useToast } from "../../components/toast.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { useInstalledNotice, useSlackApp } from "./slack/actions.ts";
import {
  eventUrl,
  SlackAppSection,
  SlackDangerBody,
  SlackTokenSection,
} from "./slack/app.tsx";
import { SlackAllowedBots } from "./slack/bots.tsx";
import { SlackChannels } from "./slack/channels.tsx";
import { SlackSkeleton } from "./slack/connect.tsx";
import { SlackDayResult } from "./slack/day-result.tsx";
import { SlackAllJudgments, SlackJudgments } from "./slack/judgments.tsx";
import { SlackFirstDay, SlackProactive } from "./slack/proactive.tsx";
import { unverifiedApp, useSlackBindings } from "./slack/queries.ts";
import { SlackSearchRow } from "./slack/search.tsx";
import { isLive, SECTION } from "./slack/shared.ts";
import { SlackHeader } from "./slack/status.tsx";
import { SlackSteps } from "./slack/steps.tsx";

export { SlackConnect } from "./slack/connect.tsx";

/**
 * An agent's Slack tab. Its managers also see the agent's one app, and may take
 * it away. `?judge=all` opens every judgment in place of the tab.
 */
export default function SlackTab({
  agentId,
  slug,
  name,
  active,
  activeSettings,
  dmEnabled,
}: {
  readonly agentId: string;
  /** The app manifest names the bot after it. */
  readonly slug: string;
  /** The agent's name, which its app is listed under. */
  readonly name: string;
  readonly active: boolean;
  /** Whose instruction snapshot M1 judges with. */
  readonly activeSettings: AgentDetail["active_settings"];
  /** Set on the Conversations tab; the card only reports it. */
  readonly dmEnabled: boolean;
}) {
  const { t } = useI18n();
  const { notify, toast } = useToast();
  useInstalledNotice(notify);
  const slack = useSlackApp(agentId);
  const { app, identities } = slack;
  const bindings = useSlackBindings(agentId);
  const unverified = unverifiedApp(app.data);
  const installed =
    identities.data?.items.some((item) => item.status === "active") ?? false;
  const manages = useManagesAgent();
  // Whoever may pick a home for an installed agent with no channel yet does so
  // before anything else in the tab; one with channels may go without a home.
  // A failed refetch keeps the last data, so the step follows the data.
  const homeStep =
    manages &&
    installed &&
    bindings.data !== undefined &&
    !bindings.data.items.some(
      (binding) =>
        binding.home ||
        (binding.surface_kind !== "dm" &&
          binding.status !== "pending_approval" &&
          isLive(binding)),
    );
  const [wasConnected, setWasConnected] = useState(installed);
  useEffect(() => {
    if (installed) setWasConnected(true);
  }, [installed]);
  const connected = installed || wasConnected;
  const allJudgments =
    useSearch({ from: "/authed/agents/$id" }).judge === "all";
  // The link pressed leaves with its view, so focus goes to what it opened.
  const shownAll = useRef(allJudgments);
  useEffect(() => {
    if (shownAll.current === allJudgments) return;
    shownAll.current = allJudgments;
    document.getElementById(SECTION.judgments)?.focus();
  }, [allJudgments]);
  if (allJudgments)
    return (
      <SlackAllJudgments
        agentId={agentId}
        activeSettings={activeSettings}
        manages={manages}
      />
    );
  if (!connected) {
    if (!manages)
      return identities.isPending ? null : (
        <EmptyState title={t("slack.notConnectedReadOnly")} />
      );
    if (app.isPending || identities.isPending) return <SlackSkeleton />;
  }
  // Until the agent hears a channel, the way there comes before the rest.
  const first = manages && app.data !== undefined && (!connected || homeStep);
  return (
    <>
      <ConnectionPage
        status={
          <>
            <SlackHeader
              agentId={agentId}
              slack={slack}
              manages={manages}
              connected={connected}
              dmEnabled={dmEnabled}
            />
            <SlackDayResult agentId={agentId} notify={notify} />
          </>
        }
        steps={
          first ? (
            <SlackSteps
              agentId={agentId}
              slack={slack}
              name={name}
              active={active}
              invite={`/invite @${slug}`}
              notify={notify}
            />
          ) : null
        }
        target={
          connected &&
          !first && {
            id: SECTION.channels,
            // A step of its own while there is nothing else to list.
            ...(homeStep && bindings.data?.items.length === 0
              ? { title: "slack.homeStep" }
              : {}),
            body: (
              <SlackChannels
                agentId={agentId}
                invite={`/invite @${slug}`}
                notify={notify}
                homeStep={homeStep}
                slack={slack}
                // A managing-team member reads the app too and gets the notice.
                lockedApp={unverified}
                // Slack sends the check to an installed app only.
                canRecheck={manages && installed && eventUrl(slack) !== null}
                installed={installed}
              />
            ),
          }
        }
        features={
          connected && {
            id: SECTION.features,
            body: (
              <ConnectionSection
                rows={
                  <>
                    <SlackProactive agentId={agentId} notify={notify} />
                    {installed && !homeStep ? (
                      <SlackAllowedBots agentId={agentId} notify={notify} />
                    ) : null}
                    {manages ? (
                      <SlackSearchRow
                        agentId={agentId}
                        unapproved={
                          app.data?.reauthorization?.missing_scopes.includes(
                            "search:read.public",
                          ) ?? false
                        }
                        notify={notify}
                      />
                    ) : null}
                  </>
                }
              >
                <SlackFirstDay agentId={agentId} />
              </ConnectionSection>
            ),
          }
        }
        app={
          // The steps make the app, so only one that is there is told here.
          manages &&
          (!first || (slack.record != null && !slack.record.uncertain)) && {
            id: SECTION.app,
            title: "connection.app",
            body: (
              <ConnectionParts>
                <SlackAppSection
                  slack={slack}
                  name={name}
                  active={active}
                  stepped={first}
                />
                <SlackTokenSection slack={slack} />
              </ConnectionParts>
            ),
          }
        }
        recent={
          connected &&
          !homeStep && {
            id: SECTION.judgments,
            body: <SlackJudgments agentId={agentId} manages={manages} />,
          }
        }
        danger={
          manages &&
          slack.removable && {
            id: SECTION.danger,
            body: <SlackDangerBody slack={slack} />,
          }
        }
      />
      {toast}
    </>
  );
}
