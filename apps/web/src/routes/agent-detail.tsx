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
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Page,
  RelativeTime,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Link as TextLink,
} from "@werft-ai/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { agentQuery } from "../api/queries.ts";
import {
  AdministersAgentProvider,
  ManagesAgentProvider,
  useAgentAccess,
  useAgentAdmin,
} from "../components/agent-access.tsx";
import { AgentAvatar } from "../components/agent-avatar.tsx";
import { useAgentManagerNames } from "../components/agent-manager-names.ts";
import {
  DepartedRequesterSessions,
  OwnerlessAlert,
} from "../components/agent-ownerless.tsx";
import {
  PreviewDialog,
  PublishDialog,
  previewRelease,
} from "../components/agent-preview.tsx";
import { AgentStateText } from "../components/agent-state.tsx";
import { BudgetZeroBanner } from "../components/budget-zero.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { type Outcome, OutcomeLine } from "../components/outcome.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { withNodes } from "../components/with-nodes.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { AgentNotFound } from "./agent-detail/agent-not-found.tsx";
import { ConnectTab } from "./agent-detail/connect-tab.tsx";
import { ConversationsTab } from "./agent-detail/conversations.tsx";
import {
  EmergencyStopBanner,
  useCanEmergencyStop,
} from "./agent-detail/emergency-stop.tsx";
import { saveFailureText } from "./agent-detail/held-settings.tsx";
import { GitHubPanel, SlackPanel } from "./agent-detail/lazy-tabs.tsx";
import { MemoryTab } from "./agent-detail/memory.tsx";
import { MissingConnections } from "./agent-detail/missing-connections.tsx";
import { ModelRemovedAlert } from "./agent-detail/model-removed.tsx";
import {
  AGENT_TABS,
  type AgentTab,
  agentSearch,
  useAgentTabs,
} from "./agent-detail/navigation.ts";
import {
  NewSessionButton,
  NewSessionReason,
  useNewSessionStart,
} from "./agent-detail/new-session.tsx";
import { OverviewTab } from "./agent-detail/overview-tab.tsx";
import { PermissionsTab } from "./agent-detail/permissions-tab.tsx";
import {
  LandOnHash,
  type Place,
  type Placed,
  PlacedOutcome,
} from "./agent-detail/placement.tsx";
import { AgentReadiness } from "./agent-detail/readiness.tsx";
import { RoutinesTab } from "./agent-detail/routines.tsx";
import {
  SettingsTab,
  useReleaseActivation,
} from "./agent-detail/settings-tab.tsx";
import { shownVersion } from "./agent-detail/versions.tsx";

// 24px under the tabs, sections 32px apart (40px from 768px up).
const PANEL =
  "@container flex flex-col gap-8 pt-2 [--werft-stack-gap:var(--werft-space-8)] md:gap-[var(--werft-space-settings-section)] md:[--werft-stack-gap:var(--werft-space-settings-section)]";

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
      return <AgentNotFound />;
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
  const { t, locale } = useI18n();
  // Validated again: the root route passes the raw query through, so an
  // unknown `tab` still reaches this route's search.
  const urlTab: AgentTab =
    agentSearch(useSearch({ from: "/authed/agents/$id" })).tab ?? "overview";
  const navigate = useNavigate({ from: "/agents/$id" });
  const { tab, open, openPlace, hasShown } = useAgentTabs(urlTab, (next) => {
    void navigate({
      search: ({ tab: _, ...rest }) =>
        next === "overview" ? rest : { ...rest, tab: next },
      replace: true,
    });
  });
  const outcomeAt = (at: Place) => (outcome: Outcome | null) => {
    onPlaced(outcome ? { at, outcome } : null);
    // A request can finish after the person moved to another tab.
    if (outcome) openPlace(at);
  };
  const { agent } = detail;
  const access = useAgentAccess(agent);
  const administers = useAgentAdmin(agent) === "admin";
  const manages = access === "manage";
  const canStop = useCanEmergencyStop(administers);
  const agentName = useRef<HTMLSpanElement>(null);
  const releaseSection = useRef<HTMLDivElement>(null);
  const activation = useReleaseActivation({
    detail,
    onOutcome: outcomeAt("releases"),
    openRelease: () => open("settings"),
  });
  const newSession = useNewSessionStart(detail);
  const managers = useAgentManagerNames(agent.id);

  // Every panel stays mounted, so leaving a tab never drops an unsaved card;
  // Radix leaves a force-mounted panel visible and in the tab order.
  const tabPanel = (name: AgentTab) => ({
    value: name,
    forceMount: true as const,
    hidden: name !== tab,
    tabIndex: name === tab ? 0 : -1,
    className: PANEL,
  });
  const tabRow = useRef<HTMLDivElement>(null);
  const activeTab = {
    get current() {
      return (
        tabRow.current?.querySelector<HTMLElement>(
          '[role="tab"][data-state="active"]',
        ) ?? null
      );
    },
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the tab changes
  useEffect(() => {
    activeTab.current?.scrollIntoView?.({
      block: "nearest",
      inline: "nearest",
    });
  }, [tab]);
  // The history it opens is where the keyboard goes next, not this link.
  const toHistory = (label: ReactNode) => (
    <TextLink asChild underline="always">
      <Link
        to="/agents/$id"
        params={{ id: agent.id }}
        search={{ tab: "settings" }}
        hash="set-release"
        replace
        onClick={(event) => {
          // A modified click opens the address elsewhere.
          if (
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          )
            return;
          event.preventDefault();
          open("settings", releaseSection);
        }}
      >
        {label}
      </Link>
    </TextLink>
  );
  const releaseLink = toHistory(t("agent.tabs.toRelease"));

  const body = (
    <Tabs
      value={tab}
      onValueChange={(next) => open(next as AgentTab)}
      className="min-w-0 gap-[var(--werft-space-block)]"
    >
      <LandOnHash />
      {/* overflow-y-hidden: the active underline overhangs the row by 1px, and
          overflow-x alone makes y `auto` (a vertical scrollbar where scrollbars
          take space). */}
      <div
        ref={tabRow}
        className="overflow-x-auto overflow-y-hidden border-b [scrollbar-width:none]"
      >
        <TabsList variant="line" aria-label={t("agent.tabs.label")}>
          {AGENT_TABS.map((name) => (
            <TabsTrigger key={name} value={name}>
              {t(`agent.tabs.${name}`)}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      <TabsContent {...tabPanel("overview")}>
        <OverviewTab detail={detail} />
      </TabsContent>
      <TabsContent {...tabPanel("settings")}>
        <SettingsTab
          detail={detail}
          manages={manages}
          shown={tab === "settings"}
          placed={placed}
          activation={activation}
          onReload={onReload}
          releaseSection={releaseSection}
        />
      </TabsContent>
      <TabsContent {...tabPanel("permissions")}>
        <PermissionsTab
          detail={detail}
          manages={manages}
          placed={placed}
          onOpenTab={(next) => open(next, activeTab)}
          outcomeAt={outcomeAt}
        />
      </TabsContent>
      <TabsContent {...tabPanel("memory")}>
        <MemoryTab
          agentId={agent.id}
          manages={manages}
          mounted={hasShown("memory")}
        />
      </TabsContent>
      <TabsContent {...tabPanel("routines")}>
        <RoutinesTab
          agentId={agent.id}
          manages={manages}
          mounted={hasShown("routines")}
        />
      </TabsContent>
      <TabsContent {...tabPanel("connect")}>
        <ConnectTab agent={agent} />
      </TabsContent>
      <TabsContent {...tabPanel("slack")}>
        <SlackPanel
          agent={agent}
          activeRelease={detail.active_release}
          mounted={hasShown("slack")}
        />
      </TabsContent>
      <TabsContent {...tabPanel("github")}>
        <GitHubPanel detail={detail} mounted={hasShown("github")} />
      </TabsContent>
      <TabsContent {...tabPanel("conversations")}>
        <ConversationsTab
          agentId={agent.id}
          manages={manages}
          mounted={hasShown("conversations")}
        />
      </TabsContent>
    </Tabs>
  );

  const card = shownVersion(detail)?.card;
  // A card's earlier role stands in until the agent has a description.
  const description = agent.description ?? card?.role;
  const running = detail.active_release;
  return (
    <Page
      // Below 1024 the button leaves the name too little room to keep its
      // tag beside it, so it goes under the title.
      stackBelow="lg"
      title={
        <span className="flex min-w-0 items-center gap-3">
          <AgentAvatar name={agent.name} />
          <span
            ref={agentName}
            data-page-name=""
            tabIndex={-1}
            className="min-w-0 outline-none [overflow-wrap:anywhere]"
          >
            {agent.name}
          </span>
        </span>
      }
      titleAside={
        <span className="flex flex-wrap items-center gap-2">
          <AgentStateText agent={agent} />
          {card ? (
            <Badge variant="gray" className="font-mono">
              {card.model}
            </Badge>
          ) : null}
        </span>
      }
      description={
        <span className="[overflow-wrap:anywhere]">
          {description ? `${description} · ` : null}
          {agent.managing_team_name}
          {running ? (
            <>
              {" · "}
              {toHistory(
                withNodes((vars) => t("agent.lastChanged", vars), {
                  at: (
                    <RelativeTime
                      value={running.activated_at ?? running.created_at}
                      locale={locale}
                    />
                  ),
                }),
              )}
            </>
          ) : null}
        </span>
      }
      // The way back is the trail above the title alone.
      actions={
        <NewSessionButton
          start={newSession}
          audienceLimited={agent.audience_limited}
        />
      }
    >
      <NewSessionReason
        reason={newSession.line}
        action={newSession.fixedOnReleaseTab ? releaseLink : undefined}
      />
      <OutcomeLine outcome={placed?.at === "page" ? placed.outcome : null} />
      <EmergencyStopBanner
        agent={agent}
        canAct={canStop}
        landing={agentName}
        onDone={(text) =>
          onPlaced({ at: "page", outcome: { kind: "notice", text } })
        }
      />
      <BudgetZeroBanner agent={agent} here={tab === "settings"} />
      <OwnerlessAlert agent={agent} onAdmins={() => open("permissions")} />
      {manages ? <DepartedRequesterSessions agentId={agent.id} /> : null}
      {manages && agent.status !== "archived" ? (
        <MissingConnections agentId={agent.id} onSlack={() => open("slack")} />
      ) : null}
      {manages &&
      agent.active_release_id === null &&
      agent.status !== "archived" ? (
        <UnpublishedAlert detail={detail} activation={activation} />
      ) : null}
      <ModelRemovedAlert release={running} />
      <AgentReadiness detail={detail} releaseLink={releaseLink} />
      {access === "read" ? (
        <Alert>
          <AlertDescription>
            {t("agent.readOnly")}
            {managers ? ` ${t("agent.readOnly.ask", { names: managers })}` : ""}
          </AlertDescription>
        </Alert>
      ) : null}
      <ManagesAgentProvider value={manages}>
        <AdministersAgentProvider value={administers}>
          {body}
        </AdministersAgentProvider>
      </ManagesAgentProvider>
    </Page>
  );
}

/**
 * An agent with no active release is seen only by its admins: the way to
 * try the release it saved, and to publish it to its team.
 */
function UnpublishedAlert({
  detail,
  activation,
}: {
  readonly detail: AgentDetail;
  readonly activation: ReturnType<typeof useReleaseActivation>;
}) {
  const { t } = useI18n();
  const release = previewRelease(detail);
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
      {!release && detail.draft?.failure ? (
        <AlertDescription>
          {t("agent.unpublished.failed", {
            reason: saveFailureText(t, detail.draft.failure),
          })}
        </AlertDescription>
      ) : null}
      {release ? (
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
        release={previewing ? (release ?? null) : null}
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
          if (release) activation.activate(release);
        }}
      />
    </Alert>
  );
}
