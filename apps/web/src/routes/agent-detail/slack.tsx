import { useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import type { AgentDetail } from "@werft-ai/contracts";
import { EmptyState, SettingsSection } from "@werft-ai/ui";
import { useEffect, useRef, useState } from "react";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { useToast } from "../../components/toast.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { SectionNavLayout } from "./section-nav.tsx";
import { useSlackApp } from "./slack/actions.ts";
import {
  eventUrl,
  SlackAppSection,
  SlackDangerSection,
  SlackTokenSection,
} from "./slack/app.tsx";
import { SlackAllowedBots } from "./slack/bots.tsx";
import { SlackChannels } from "./slack/channels.tsx";
import { SlackSkeleton } from "./slack/connect.tsx";
import { SlackDayResult } from "./slack/day-result.tsx";
import { SlackAllJudgments, SlackJudgments } from "./slack/judgments.tsx";
import { SlackFirstDay, SlackProactive } from "./slack/proactive.tsx";
import { unverifiedApp, useSlackBindings } from "./slack/queries.ts";
import { SlackSearchSection } from "./slack/search.tsx";
import {
  isLive,
  SECTION,
  SECTION_LABEL,
  SECTION_TARGET,
  type SectionKey,
} from "./slack/shared.ts";
import { SlackHeader } from "./slack/status.tsx";

export { SlackConnect } from "./slack/connect.tsx";

/**
 * An agent's Slack tab, in the GitHub tab's frame: the Slack card, then what
 * this agent does in Slack (how it converses, its channels, its latest
 * judgments), then for its managers the token and the agent's one app, and last
 * the danger zone. `?judge=all` opens every judgment in place of the tab.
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
  const navigate = useNavigate();
  const justInstalled = useLocation({
    select: (location) => location.state.slackInstalled === true,
  });
  useEffect(() => {
    if (!justInstalled) return;
    notify(t("slack.installed"));
    // A reload or Back must not repeat the notice.
    void navigate({
      to: ".",
      search: true,
      replace: true,
      state: ({ slackInstalled: _, ...rest }) => rest,
    });
  }, [justInstalled, notify, navigate, t]);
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
  const searchShown = connected && manages;
  // The card and what this agent does in Slack, then the danger zone, which
  // exists only while there is an app to revoke or delete. Before the first
  // install there are no channels yet.
  const keys: readonly SectionKey[] = [
    "slack",
    ...(connected ? (["mode", "channels"] as const) : []),
    ...(searchShown ? (["search"] as const) : []),
    ...(connected && !homeStep ? (["judgments"] as const) : []),
    ...(manages ? (["token", "app"] as const) : []),
    ...(manages && slack.removable ? (["danger"] as const) : []),
  ];
  const item = (key: SectionKey) => ({
    id: SECTION[key],
    label: t(SECTION_LABEL[key]),
  });
  return (
    <>
      <SectionNavLayout
        label={t("integrations.sectionNav")}
        groups={[{ items: keys.map(item) }]}
        quiet
      >
        <SlackDayResult agentId={agentId} notify={notify} />
        <SlackHeader
          agentId={agentId}
          slack={slack}
          manages={manages}
          connected={connected}
          dmEnabled={dmEnabled}
        />
        {connected ? (
          <SettingsSection
            id={SECTION.mode}
            tabIndex={-1}
            className={SECTION_TARGET}
            titleAs="h3"
            title={t("agentSlack.conversation")}
            rows={
              <>
                <SlackProactive agentId={agentId} notify={notify} />
                {installed && !homeStep ? (
                  <SlackAllowedBots agentId={agentId} notify={notify} />
                ) : null}
              </>
            }
          >
            <SlackFirstDay agentId={agentId} />
          </SettingsSection>
        ) : null}
        {connected ? (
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
        ) : null}
        {searchShown ? (
          <SlackSearchSection
            agentId={agentId}
            unapproved={
              app.data?.reauthorization?.missing_scopes.includes(
                "search:read.public",
              ) ?? false
            }
            notify={notify}
          />
        ) : null}
        {connected && !homeStep ? (
          <SlackJudgments agentId={agentId} manages={manages} />
        ) : null}
        {/* What the workspace screen also has, then the danger zone. */}
        {manages ? (
          <>
            <SlackTokenSection slack={slack} />
            <SlackAppSection slack={slack} name={name} active={active} />
            <SlackDangerSection slack={slack} />
          </>
        ) : null}
      </SectionNavLayout>
      {toast}
    </>
  );
}
