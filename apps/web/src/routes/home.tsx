import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { privateChannelsPending } from "@werft-ai/core";
import { useSessions, useWerft } from "@werft-ai/react";
import { useMinute } from "@werft-ai/react/components";
import {
  Card,
  MoreLink,
  Page,
  RowAction,
  Section,
  Skeleton,
  Steps,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import {
  agentCountsQuery,
  firstMembersQuery,
  invitesQuery,
  myTeamsQuery,
} from "../api/queries.ts";
import { useHasPermission, useMe, useRole } from "../auth/guard.tsx";
import { AdministeredAgents } from "../components/agent-admins.tsx";
import { MyTeams } from "../components/my-teams.tsx";
import { PrivateChannelsPending } from "../components/private-channels-pending.tsx";
import { UnansweredAgentsNotice } from "../components/unanswered-agents.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { HomeDayResult } from "./home-day-result.tsx";
import { HomeCost, HomeNow } from "./home-figures.tsx";
import {
  githubStep,
  type Step,
  type StepState,
  slackStep,
  stateOf,
  useGitHubSkip,
} from "./home-steps.ts";
import { HomeTimeline } from "./home-timeline.tsx";
import { HomeTodos, useHomeTodos } from "./home-todos.tsx";
import { settingsConnectionsQuery } from "./settings-entries.tsx";
import { useGitHubSettings } from "./workspace-github-access.tsx";

const STEP_ACTION = {
  "/members": "home.checklist.toMembers",
  "/agents": "home.checklist.toAgents",
  "/sessions": "home.checklist.toSessions",
  "/settings/workspace/model-connections": "home.setup.toConnections",
  "/settings/workspace/integrations/github": "home.checklist.toGitHub",
} as const satisfies Record<NonNullable<Step["to"]>, MessageKey>;

/**
 * The bootstrap checklist until every step is done, then what runs now, what
 * waits on whoever looks after the workspace, the last 30 days' cost and what
 * changed since the reader last looked. Each checklist step is read from the
 * server: someone was invited once an invite exists or a second member
 * joined, an agent is ready once one has an active release, and a session
 * started once the viewer's own session list has one.
 */
export function HomeScreen() {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const now = useMinute(true);
  // The server refuses these lists to anyone else; a member asks for none.
  const managesMembers = useHasPermission("member.manage");
  const managesAgents = useHasPermission("agent.manage");
  const members = useQuery({
    ...firstMembersQuery(client),
    select: (page) => page.items.length > 1,
    enabled: managesMembers,
  });
  const invites = useQuery({
    ...invitesQuery(client),
    select: (page) => page.items.length > 0,
    enabled: managesMembers,
  });
  const agentCounts = useQuery({
    ...agentCountsQuery(client),
    enabled: managesAgents,
  });
  const sessions = useSessions();
  const todos = useHomeTodos(now);
  // Either list can show the step done; to call it not done, both must answer.
  const invited: StepState =
    members.data || invites.data
      ? "done"
      : members.isError || invites.isError
        ? "unknown"
        : stateOf(members);
  const firstPage = sessions.data?.pages[0];
  // An empty installation's first steps are the admins' alone.
  const installs = useHasPermission("installation.settings.manage");
  const connections = useQuery({
    ...settingsConnectionsQuery(client, installs),
    select: (page) => page.items.some((item) => item.state === "active"),
  });
  const models = useQuery({
    ...settingsConnectionsQuery(client, installs),
    select: (page) =>
      page.items.some(
        (item) => item.state === "active" && item.models.length > 0,
      ),
  });
  const installSteps: readonly Step[] = installs
    ? [
        {
          key: "home.setup.connection",
          state: stateOf(connections),
          to: "/settings/workspace/model-connections",
          hint: "home.setup.connectionHint",
        },
        {
          key: "home.setup.models",
          state: stateOf(models),
          to: "/settings/workspace/model-connections",
          hint: "home.setup.modelsHint",
        },
      ]
    : [];
  // Installing the GitHub App is the workspace managers' alone.
  const installsGitHub = useHasPermission("workspace.manage");
  const githubApp = useGitHubSettings(installsGitHub);
  const githubSkip = useGitHubSkip(useMe()?.workspace?.id ?? "");
  const githubSteps: readonly Step[] =
    installsGitHub && !githubSkip.skipped
      ? [githubStep(githubApp, githubSkip.skip)]
      : [];
  const steps: readonly Step[] = [
    {
      key: "home.checklist.admin",
      state: "done",
      hint: "home.checklist.adminHint",
    },
    ...installSteps,
    ...githubSteps,
    {
      key: "home.checklist.invite",
      state: invited,
      to: "/members",
      hint: "home.checklist.inviteHint",
    },
    {
      key: "home.checklist.agent",
      state: stateOf({
        isSuccess: agentCounts.isSuccess,
        isError: agentCounts.isError,
        data:
          agentCounts.data === undefined
            ? undefined
            : agentCounts.data.counts.active > 0,
      }),
      to: "/agents",
      hint: "home.checklist.agentHint",
    },
    slackStep(agentCounts),
    {
      key: "home.checklist.session",
      state: stateOf({
        isSuccess: sessions.isSuccess,
        isError: sessions.isError,
        data: (firstPage?.items.length ?? 0) > 0,
      }),
      to: "/sessions",
      hint: "home.checklist.sessionHint",
    },
  ];

  // Only for those who can do the steps; shown once every list has answered,
  // so it does not flash in and out while loading, and gone once every step
  // is done.
  const checklistShown =
    managesMembers &&
    managesAgents &&
    [members, invites, agentCounts, sessions].every(
      (query) => !query.isPending,
    ) &&
    (!installs || !connections.isPending) &&
    (!installsGitHub || !githubApp.isPending) &&
    steps.some((step) => step.state !== "done");

  const teams = useQuery(myTeamsQuery(client));
  // The checklist and the to-dos sit above everything else and their height
  // waits on these reads. Until they have answered the body is one
  // placeholder, so nothing drawn early is pushed down when they do. Once
  // shown it stays, through later reads and retries.
  const [settled, setSettled] = useState(false);
  if (
    !settled &&
    todos.settled &&
    [members, invites, agentCounts, sessions, teams].every(
      (query) => !query.isLoading,
    )
  )
    setSettled(true);

  return (
    <Page
      title={t("nav.home")}
      description={role === "admin" ? t("home.intro") : undefined}
    >
      {settled ? null : <HomeSkeleton />}
      {/* Mounted from the start, so each section's own read is the one
          already on its way rather than a second one asked when it shows. */}
      <div hidden={!settled} className="contents">
        <PrivateChannelsPending
          pending={[sessions.data, ...todos.privateChannels].some(
            privateChannelsPending,
          )}
        />
        <UnansweredAgentsNotice />
        {checklistShown ? <Checklist steps={steps} /> : null}
        <HomeDayResult />
        <HomeNow now={now} />
        <HomeTodos list={todos} />
        <HomeCost />
        <HomeTimeline />
        {/* A workspace admin reaches every agent and team from the menu. */}
        {role === "admin" ? null : (
          <>
            <AdministeredAgents showEmpty={false} />
            {/* Without member.manage there is no 구성원 item in the sidebar;
                this is the way to the teams list, so it stays even with no
                team. */}
            <MyTeams
              showEmpty={!managesMembers}
              action={
                <MoreLink asChild size="control" arrow>
                  <Link to="/members/teams">{t("home.teams.all")}</Link>
                </MoreLink>
              }
            />
          </>
        )}
      </div>
    </Page>
  );
}

/** Stands in for the whole body while it is read. */
function HomeSkeleton() {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-[var(--werft-space-section)]">
      <Skeleton shape="block" height="6rem" label={t("status.loading.title")} />
      <div aria-hidden="true">
        <Skeleton shape="block" height="12rem" decorative />
      </div>
      <div aria-hidden="true">
        <Skeleton shape="block" height="17rem" decorative />
      </div>
    </div>
  );
}

function Checklist({ steps }: { readonly steps: readonly Step[] }) {
  const { t } = useI18n();
  const done = steps.filter((step) => step.state === "done").length;
  const next = steps.find((step) => step.state !== "done");
  return (
    <Section
      className="min-w-0"
      data-slot="home-checklist"
      title={t("home.checklist.title")}
      actions={
        <Text as="span" variant="meta">
          {t("home.checklist.progress", { done, total: steps.length })}
        </Text>
      }
    >
      <Card className="p-4">
        <Steps
          completedLabel={t("common.done")}
          unknownLabel={t("home.checklist.unknown")}
          items={steps.map((step) => ({
            id: step.key,
            title: t(step.key),
            description: t(step.hint),
            state: step.state === "pending" ? "todo" : step.state,
            action: (
              <>
                {step.onSkip && step.state !== "done" ? (
                  <RowAction variant="outline" onClick={step.onSkip}>
                    {t("home.checklist.skip")}
                  </RowAction>
                ) : null}
                {step.to ? (
                  <RowAction
                    asChild
                    variant={step === next ? "default" : "outline"}
                  >
                    <Link to={step.to}>{t(STEP_ACTION[step.to])}</Link>
                  </RowAction>
                ) : null}
              </>
            ),
          }))}
        />
      </Card>
    </Section>
  );
}
