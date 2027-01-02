import { useQuery } from "@tanstack/react-query";
import { Link, Navigate } from "@tanstack/react-router";
import { useSessions, useWerft } from "@werft-ai/react";
import { useMinute } from "@werft-ai/react/components";
import {
  Button,
  Page,
  RefusalNote,
  Section,
  Skeleton,
  StepActions,
  Steps,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import {
  agentCountsQuery,
  firstMembersQuery,
  invitesQuery,
} from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { useInstallationLimits } from "./execution-now.tsx";
import { HomeAgents } from "./home-agents.tsx";
import { HomeCost } from "./home-cost.tsx";
import {
  overviewQuery,
  useAgentMonths,
  useOverviewReader,
} from "./home-overview.ts";
import {
  githubStep,
  type Step,
  type StepState,
  slackStep,
  stateOf,
  useGitHubSkip,
} from "./home-steps.ts";
import { HomeToday } from "./home-today.tsx";
import { HomeTodos, useHomeTodos } from "./home-todos.tsx";
import { settingsConnectionsQuery } from "./settings-entries.tsx";
import { useGitHubSettings } from "./workspace-github-access.tsx";

const STEP_ACTION = {
  "/members": "home.checklist.toMembers",
  "/agents": "home.checklist.toAgents",
  "/sessions": "home.checklist.toSessions",
  "/settings/workspace/model-connections": "menu.models",
  "/settings/workspace/integrations/github": "home.checklist.toGitHub",
} as const satisfies Record<NonNullable<Step["to"]>, MessageKey>;

/**
 * The overview, for whoever looks after agents: a workspace owner all of them,
 * an agent manager their own. Anyone else goes on to the inbox.
 */
export function HomeScreen() {
  const { t } = useI18n();
  const { reader, administered } = useOverviewReader();
  if (reader === "none") return <Navigate to="/inbox" replace />;
  return (
    <Page title={t("menu.home")}>
      {reader !== undefined ? (
        <Overview admin={reader === "admin"} />
      ) : administered.isError ? (
        <LoadFailure
          error={administered.error}
          onRetry={() => void administered.refetch()}
        />
      ) : (
        <HomeSkeleton />
      )}
    </Page>
  );
}

/**
 * What needs a person, today, the agents and the cost, under the bootstrap
 * checklist until every step is done. Each step is read from the server:
 * someone was invited once an invite exists or a second member joined, an
 * agent is ready once one has active settings, and a session started once the
 * viewer's own session list has one.
 */
function Overview({ admin }: { readonly admin: boolean }) {
  const { client } = useWerft();
  const now = useMinute(true);
  const overview = useQuery(overviewQuery(client, now));
  const limits = useInstallationLimits(admin);
  const budgets = useAgentMonths(
    admin,
    (overview.data?.agents ?? []).map(({ agent }) => agent),
  );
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
  // An empty installation's first steps are the owners' alone.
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
  // Installing the GitHub App is the workspace owners' alone.
  const installsGitHub = useHasPermission("workspace.manage");
  const githubApp = useGitHubSettings(installsGitHub);
  const githubSkip = useGitHubSkip();
  const github = githubStep(githubApp, githubSkip.skip);
  // Skipped, it comes back once the App is connected after all.
  const githubSteps: readonly Step[] =
    installsGitHub && (!githubSkip.skipped || github.state === "done")
      ? [github]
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

  // The to-dos and the checklist sit above everything else and their height
  // waits on these reads. Until they have answered the body is one
  // placeholder, so nothing drawn early is pushed down when they do. Once
  // shown it stays, through later reads and retries.
  const [settled, setSettled] = useState(false);
  if (
    !settled &&
    !todos.pending &&
    [members, invites, agentCounts, sessions].every((query) => !query.isLoading)
  )
    setSettled(true);

  if (!settled) return <HomeSkeleton />;
  const shown = overview.data;
  // Nothing has worked yet: the first steps are all there is to look at.
  if (checklistShown && shown?.agents.length === 0)
    return <Checklist steps={steps} failure={githubSkip.failure} />;
  const scope = admin ? {} : { relation: "assigned" as const };
  return (
    <>
      {checklistShown ? (
        <Checklist steps={steps} failure={githubSkip.failure} />
      ) : null}
      <HomeTodos list={todos} />
      {shown ? (
        <>
          <HomeToday
            day={shown.day}
            limits={limits.isError ? undefined : limits.data}
            scope={scope}
          />
          {shown.agents.length > 0 ? (
            <HomeAgents
              agents={shown.agents}
              months={budgets.months}
              admin={admin}
              scope={scope}
              now={now}
            />
          ) : null}
        </>
      ) : null}
      {admin ? <HomeCost months={budgets.months} /> : null}
    </>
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

function Checklist({
  steps,
  failure,
}: {
  readonly steps: readonly Step[];
  readonly failure: string | null;
}) {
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
      <Steps
        completedLabel={t("common.done")}
        nowLabel={t("steps.now")}
        unknownLabel={t("home.checklist.unknown")}
        items={steps.map((step) => {
          const isNext = step === next;
          const skip = step.state === "done" ? undefined : step.onSkip;
          return {
            id: step.key,
            // The next step has a button; any other opens by its name.
            title:
              step.to && !isNext ? (
                <Link
                  to={step.to}
                  className="text-inherit no-underline hover:underline"
                >
                  {t(step.key)}
                </Link>
              ) : (
                t(step.key)
              ),
            description: isNext ? t(step.hint) : undefined,
            state:
              step.state !== "pending" ? step.state : isNext ? "now" : "todo",
            body:
              isNext || skip ? (
                <StepActions>
                  {isNext && step.to ? (
                    <Button asChild>
                      <Link to={step.to}>{t(STEP_ACTION[step.to])}</Link>
                    </Button>
                  ) : null}
                  {skip ? (
                    <Button variant="outline" onClick={skip}>
                      {t("home.checklist.skip")}
                    </Button>
                  ) : null}
                </StepActions>
              ) : undefined,
          };
        })}
      />
      <RefusalNote>{failure}</RefusalNote>
    </Section>
  );
}
