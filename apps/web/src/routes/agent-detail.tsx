import { useQuery } from "@tanstack/react-query";
import {
  Link,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { isApiError } from "@werft-ai/client";
import type { AgentDetail } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { AgentFace } from "@werft-ai/react/components";
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  ModelMark,
  Page,
  PageHeadWhile,
  PageSaysContext,
  PhoneHeaderButton,
  Tabs,
  TabsContent,
  Link as TextLink,
} from "@werft-ai/ui";
import { MessageSquare } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { agentQuery } from "../api/queries.ts";
import {
  AgentActionsProvider,
  ManagesAgentProvider,
  useAgentAccess,
} from "../components/agent-access.tsx";
import { useAgentManagerNames } from "../components/agent-manager-names.ts";
import { AgentPhoneMenu } from "../components/agent-menu.tsx";
import {
  DepartedRequesterSessions,
  OwnerlessAlert,
} from "../components/agent-ownerless.tsx";
import {
  PreviewDialog,
  PublishDialog,
  previewSettings,
} from "../components/agent-preview.tsx";
import { AgentStateText, published } from "../components/agent-state.tsx";
import { BudgetZeroBanner } from "../components/budget-zero.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { AgentNotFound } from "./agent-detail/agent-not-found.tsx";
import {
  GeneralPage,
  InstructionsPage,
  McpPage,
  NetworkPage,
  RoutinesPage,
  RuntimePage,
  SecretsPage,
} from "./agent-detail/agent-pages.tsx";
import { AgentBudget } from "./agent-detail/budget.tsx";
import { ConversationsTab } from "./agent-detail/conversations.tsx";
import {
  EmergencyStopBanner,
  EmergencyStopButton,
} from "./agent-detail/emergency-stop.tsx";
import { saveFailureText } from "./agent-detail/held-settings.tsx";
import { GitHubPanel, SlackPanel } from "./agent-detail/lazy-tabs.tsx";
import { MemoryTab } from "./agent-detail/memory.tsx";
import { MissingConnections } from "./agent-detail/missing-connections.tsx";
import { ModelRemovedAlert } from "./agent-detail/model-removed.tsx";
import {
  AGENT_TAB_LABEL,
  type AgentTab,
  agentSearch,
  useAgentTabs,
} from "./agent-detail/navigation.ts";
import { OverviewTab } from "./agent-detail/overview-tab.tsx";
import { PermissionsTab } from "./agent-detail/permissions-tab.tsx";
import {
  LandOnHash,
  type Place,
  type Placed,
  PlacedOutcome,
} from "./agent-detail/placement.tsx";
import { AgentReadiness } from "./agent-detail/readiness.tsx";
import {
  HistorySection,
  useSettingsActivation,
} from "./agent-detail/settings-activation.tsx";
import { AgentSkills } from "./agent-detail/skills.tsx";
import { shownVersion } from "./agent-detail/versions.tsx";
import { useAgentMcpTitle } from "./agent-detail/workspace-mcp-data.ts";

// Sections 32px apart.
const PANEL =
  "@container flex flex-col gap-8 [--werft-stack-gap:var(--werft-space-8)]";

/** The section that says a page's title in other words. */
const SECTION_SAID: Partial<Record<AgentTab, MessageKey>> = {
  conversations: "agent.conversations.title",
  general: "agent.basic.title",
  budget: "agentBudget.title",
};

export function AgentDetailScreen() {
  const { id } = useParams({ from: "/authed/agents/$id" });
  // The route component is reused between agents; a fresh page per id keeps
  // one agent's unsaved edits from being saved onto another.
  return <AgentDetailPage key={id} id={id} />;
}

function AgentDetailPage({ id }: { readonly id: string }) {
  const { t } = useI18n();
  const search = useSearch({ from: "/authed/agents/$id" });
  const { client } = useWerft();
  const detail = useQuery(agentQuery(client, id));
  const [placed, setPlaced] = useState<Placed | null>(() =>
    search.notice === "created"
      ? { at: "page", outcome: { kind: "notice", text: t("agent.created") } }
      : null,
  );

  if (detail.isPending) return <StatusScreen kind="loading" />;
  if (detail.error) {
    if (
      isApiError(detail.error, "NOT_FOUND") ||
      isApiError(detail.error, "FORBIDDEN")
    )
      return <AgentNotFound id={id} />;
    // A rollback whose outcome could not be read leaves its notice here too.
    return (
      <>
        <PlacedOutcome placed={placed} at={placed?.at ?? "page"} />
        <LoadFailure
          error={detail.error}
          onRetry={() => void detail.refetch()}
        />
      </>
    );
  }
  return (
    <AgentView
      detail={detail.data}
      placed={placed}
      onPlaced={setPlaced}
      onReload={() => detail.refetch()}
    />
  );
}

function AgentView({
  detail,
  placed,
  onPlaced,
  onReload,
}: {
  readonly detail: AgentDetail;
  readonly placed: Placed | null;
  readonly onPlaced: (placed: Placed | null) => void;
  readonly onReload: () => void;
}) {
  const { t } = useI18n();
  // Validated again: the root route passes the raw query through, so an
  // unknown `tab` still reaches this route's search.
  const { tab: urlTab = "overview", server } = agentSearch(
    useSearch({ from: "/authed/agents/$id" }),
  );
  const navigate = useNavigate({ from: "/agents/$id" });
  const { tab, open, openPlace, hasShown } = useAgentTabs(urlTab, (next) => {
    void navigate({
      search: ({ tab: _, server: __, ...rest }) =>
        next === "overview" ? rest : { ...rest, tab: next },
    });
  });
  const outcomeAt = (at: Place) => (outcome: Outcome | null) => {
    onPlaced(outcome ? { at, outcome } : null);
    // A request can finish after the person moved to another page.
    if (outcome) openPlace(at);
  };
  const { agent } = detail;
  const access = useAgentAccess(agent);
  const actions = detail.actions ?? [];
  const manages = access === "manage";
  const canResume = actions.includes("agent.emergency_resume");
  const pageName = useRef<HTMLSpanElement>(null);
  const activation = useSettingsActivation({
    detail,
    onOutcome: outcomeAt("history"),
    openHistory: () => open("history"),
  });
  // A link in a page that opens another goes out of sight with its page; the
  // keyboard lands on the opened one's name.
  const opened = useRef(tab);
  useEffect(() => {
    if (opened.current === tab) return;
    opened.current = tab;
    const at = document.activeElement;
    if (!at || at === document.body || at.closest("[hidden]"))
      pageName.current?.focus();
  }, [tab]);
  const serverTitle = useAgentMcpTitle(agent.id, server);
  // As the lists: an agent nobody can talk to yet, or any more, has no talk to
  // open. Whoever reads this page is in the talk with its team.
  const talk =
    agent.status !== "archived" &&
    (agent.emergency_stop || (agent.status === "active" && published(agent)))
      ? ({
          to: "/dm/$agentId",
          params: { agentId: agent.id },
          search: { tab: "team" },
        } as const)
      : null;
  const managers = useAgentManagerNames(agent.id);
  const canStop =
    actions.includes("agent.emergency_stop") &&
    !agent.emergency_stop &&
    agent.status !== "archived";

  const panel = (name: AgentTab, content: () => ReactNode) => (
    <TabsContent
      value={name}
      // Kept once shown; Radix leaves a force-mounted panel visible.
      forceMount
      hidden={name !== tab}
      // The menu's links open the pages: there is no tab to lead back to.
      role="presentation"
      tabIndex={-1}
      className={PANEL}
    >
      <PageSaysContext.Provider
        value={t(SECTION_SAID[name] ?? AGENT_TAB_LABEL[name])}
      >
        <PageHeadWhile shown={name === tab}>
          {hasShown(name) ? content() : null}
        </PageHeadWhile>
      </PageSaysContext.Provider>
    </TabsContent>
  );
  const historyLink = (
    <TextLink asChild>
      <Link
        to="/agents/$id"
        params={{ id: agent.id }}
        search={{ tab: "history" }}
      >
        {t("agent.tabs.toHistory")}
      </Link>
    </TextLink>
  );

  const body = (
    <Tabs value={tab} className="min-w-0">
      <LandOnHash />
      {panel("overview", () => (
        <OverviewTab detail={detail} menu={<AgentPhoneMenu agent={agent} />} />
      ))}
      {panel("conversations", () => (
        <ConversationsTab agentId={agent.id} />
      ))}
      {panel("general", () => (
        <GeneralPage detail={detail} manages={manages} />
      ))}
      {panel("instructions", () => (
        <InstructionsPage detail={detail} manages={manages} />
      ))}
      {panel("memory", () => (
        <MemoryTab
          agentId={agent.id}
          teamId={agent.managing_team_id}
          manages={manages}
        />
      ))}
      {panel("skills", () => (
        <AgentSkills agentId={agent.id} />
      ))}
      {panel("routines", () => (
        <RoutinesPage agentId={agent.id} manages={manages} />
      ))}
      {panel("slack", () => (
        <SlackPanel agent={agent} activeSettings={detail.active_settings} />
      ))}
      {panel("github", () => (
        <GitHubPanel detail={detail} />
      ))}
      {panel("mcp", () => (
        <McpPage agent={agent} manages={manages} />
      ))}
      {panel("secrets", () => (
        <SecretsPage agent={agent} manages={manages} />
      ))}
      {panel("network", () => (
        <NetworkPage detail={detail} manages={manages} />
      ))}
      {panel("runtime", () => (
        <RuntimePage detail={detail} />
      ))}
      {panel("permissions", () => (
        <PermissionsTab
          detail={detail}
          manages={manages}
          placed={placed}
          onOpenTab={open}
          outcomeAt={outcomeAt}
        />
      ))}
      {panel("budget", () => (
        <AgentBudget agent={agent} />
      ))}
      {panel("history", () => (
        <HistorySection
          detail={detail}
          shown={tab === "history"}
          placed={placed}
          activation={activation}
          onReload={onReload}
        />
      ))}
    </Tabs>
  );

  const card = shownVersion(detail)?.card;
  // A card's earlier role stands in until the agent has a description.
  const description = agent.description ?? card?.role;
  const running = detail.active_settings;
  const name = (words: string) => (
    <span
      ref={pageName}
      data-page-name=""
      tabIndex={-1}
      className="min-w-0 outline-none [overflow-wrap:anywhere]"
    >
      {words}
    </span>
  );
  const stop = canStop ? (
    <EmergencyStopButton
      agent={agent}
      landing={pageName}
      onDone={(text) =>
        onPlaced({ at: "page", outcome: { kind: "notice", text } })
      }
    />
  ) : null;
  return (
    <Page
      // The way back is the trail above the title alone.
      {...(tab === "overview"
        ? {
            // Below 1024 the buttons leave the name too little room to keep
            // its tag beside it, so they go under the title.
            stackBelow: "lg" as const,
            icon: <AgentFace agent={agent} size="lg" />,
            title: name(agent.name),
            titleAside: (
              <span className="flex flex-wrap items-center gap-2 max-md:[&_[data-state=active]]:hidden">
                <AgentStateText agent={agent} />
                {card ? (
                  <Badge variant="gray" className="font-mono max-md:hidden">
                    <ModelMark model={card.model} />
                    {card.model}
                  </Badge>
                ) : null}
              </span>
            ),
            description: (
              <span className="[overflow-wrap:anywhere]">
                {description ? `${description} · ` : null}
                {agent.managing_team_name}
              </span>
            ),
            actions: (
              <>
                {talk ? (
                  <Button
                    asChild={true}
                    variant="outline"
                    // Pressed often, so what stands beside it is set apart.
                    className="md:not-last:mr-2"
                  >
                    <Link {...talk}>{t("roster.openChat")}</Link>
                  </Button>
                ) : null}
                {stop}
              </>
            ),
            phoneActions: (
              <>
                {stop}
                {talk ? (
                  <PhoneHeaderButton
                    asChild={true}
                    aria-label={t("roster.openChat")}
                    title={t("roster.openChat")}
                  >
                    <Link {...talk}>
                      <MessageSquare aria-hidden="true" />
                    </Link>
                  </PhoneHeaderButton>
                ) : null}
              </>
            ),
          }
        : {
            title: name(
              (tab === "mcp" ? serverTitle : undefined) ??
                t(AGENT_TAB_LABEL[tab]),
            ),
          })}
    >
      <OutcomeLine outcome={placed?.at === "page" ? placed.outcome : null} />
      <EmergencyStopBanner
        agent={agent}
        canAct={canResume}
        landing={pageName}
        onDone={(text) =>
          onPlaced({ at: "page", outcome: { kind: "notice", text } })
        }
      />
      <BudgetZeroBanner agent={agent} here={tab === "budget"} />
      <OwnerlessAlert agent={agent} onAdmins={() => open("permissions")} />
      {manages ? <DepartedRequesterSessions agentId={agent.id} /> : null}
      {manages && agent.status !== "archived" ? (
        <MissingConnections
          agentId={agent.id}
          here={tab === "slack"}
          onSlack={() => open("slack")}
        />
      ) : null}
      {manages && !published(agent) && agent.status !== "archived" ? (
        <UnpublishedAlert detail={detail} activation={activation} />
      ) : null}
      <ModelRemovedAlert settings={running} />
      {tab === "overview" ? (
        <AgentReadiness detail={detail} historyLink={historyLink} />
      ) : null}
      {access === "read" ? (
        <Alert>
          <AlertDescription>
            {t("agent.readOnly")}
            {managers ? ` ${t("agent.readOnly.ask", { names: managers })}` : ""}
          </AlertDescription>
        </Alert>
      ) : null}
      <ManagesAgentProvider value={manages}>
        <AgentActionsProvider value={actions}>{body}</AgentActionsProvider>
      </ManagesAgentProvider>
    </Page>
  );
}

/**
 * An agent with no active settings is seen only by its managers: the way to
 * try the settings it saved, and to publish it to its team.
 */
function UnpublishedAlert({
  detail,
  activation,
}: {
  readonly detail: AgentDetail;
  readonly activation: ReturnType<typeof useSettingsActivation>;
}) {
  const { t } = useI18n();
  const settings = previewSettings(detail);
  const [previewing, setPreviewing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const busy = activation.activating !== undefined;
  // The confirmation stays until the server answers.
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy) setConfirming(false);
    wasBusy.current = busy;
  }, [busy]);
  return (
    <Alert variant="blue" data-status="unpublished">
      <AlertTitle>{t("agent.unpublished.title")}</AlertTitle>
      <AlertDescription>{t("agent.unpublished.body")}</AlertDescription>
      {!settings && detail.draft?.failure ? (
        <AlertDescription>
          {t("agent.unpublished.failed", {
            reason: saveFailureText(t, detail.draft.failure),
          })}
        </AlertDescription>
      ) : null}
      {settings ? (
        <AlertActions>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setPreviewing(true)}
          >
            {t("agents.flow.preview")}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => setConfirming(true)}
          >
            {t("agents.publish.confirm")}
          </Button>
        </AlertActions>
      ) : null}
      <PreviewDialog
        settings={previewing ? (settings ?? null) : null}
        agentName={detail.agent.name}
        onClose={() => setPreviewing(false)}
      />
      <PublishDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!busy) setConfirming(open);
        }}
        agent={detail.agent.name}
        team={detail.agent.managing_team_name}
        teamId={detail.agent.managing_team_id}
        busy={busy}
        onConfirm={() => {
          if (settings) activation.activate(settings);
        }}
      />
    </Alert>
  );
}
