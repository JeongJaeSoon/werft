import { useQuery } from "@tanstack/react-query";
import {
  Link as RouterLink,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import type { AgentListItem } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { CHAT_FRAME } from "@werft-ai/react/components";
import {
  Avatar,
  avatarInitials,
  Button,
  DetailLayout,
  DetailPanel,
  DetailPanelRoot,
  DetailPanelTrigger,
  PageFrame,
  PhoneHeaderButton,
  Skeleton,
  Text,
  usePageBreadcrumb,
} from "@werft-ai/ui";
import { PanelRight } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { agentsQuery } from "../api/queries.ts";
import { agentTeamText } from "../components/agent-columns.tsx";
import { RosterStateText, rosterState } from "../components/agent-state.tsx";
import { BudgetZeroBanner } from "../components/budget-zero.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { usePhoneHeaderSlot } from "../components/phone-header-slot.tsx";
import { ToastProvider } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { emergencyStopLine } from "./agent-detail/emergency-stop.tsx";
import { DmPanel, type DmPanelTab } from "./dm-panel.tsx";
import { DmConversation } from "./dm-topic.tsx";
import { aboutOf } from "./roster.tsx";

export interface DmSearch {
  /** One topic alone; without it, the whole conversation. */
  readonly topic?: string;
  /** The next message starts a topic of its own. */
  readonly new?: true;
}

export function dmSearch(search: Record<string, unknown>): DmSearch {
  if (typeof search.topic === "string" && search.topic !== "") {
    return { topic: search.topic };
  }
  return search.new === true || search.new === 1 || search.new === "1"
    ? { new: true }
    : {};
}

/** The person's conversation with one agent, its sessions and topics beside it. */
export function DmAgentScreen() {
  const { t } = useI18n();
  const { client } = useWerft();
  const { agentId } = useParams({ from: "/authed/dm/$agentId" });
  const search = useSearch({ from: "/authed/dm/$agentId" });
  const agents = useQuery(agentsQuery(client));
  const agent = agents.data?.items.find((item) => item.id === agentId);
  if (agent === undefined) {
    return (
      <PageFrame>
        {agents.isPending ? (
          <Skeleton lines={4} label={t("status.loading.title")} />
        ) : agents.data === undefined ? (
          <LoadFailure
            error={agents.error}
            onRetry={() => void agents.refetch()}
          />
        ) : (
          // Not among the agents the caller sees: deleted, or never theirs.
          <div data-status="not-found" className="flex flex-col gap-1">
            <Text weight="medium">{t("dm.notFound.agentTitle")}</Text>
            <Text variant="sub">{t("dm.notFound.agentBody")}</Text>
          </div>
        )}
      </PageFrame>
    );
  }
  return (
    <ToastProvider key={agentId} dismissLabel={t("common.dismiss")}>
      <AgentConversation
        agent={agent}
        topicId={search.topic ?? null}
        fresh={search.new === true}
      />
    </ToastProvider>
  );
}

function AgentConversation({
  agent,
  topicId,
  fresh,
}: {
  readonly agent: AgentListItem;
  readonly topicId: string | null;
  readonly fresh: boolean;
}) {
  const { t, locale } = useI18n();
  const breadcrumb = usePageBreadcrumb();
  const phoneHeaderSlot = usePhoneHeaderSlot();
  const [sheetOpen, setSheetOpen] = useState(false);
  // Kept here: the panel is mounted again between column and sheet.
  const [tab, setTab] = useState<DmPanelTab>("sessions");
  const stop = agent.emergency_stop;
  const about = [aboutOf(agent), agentTeamText(t, agent)].filter(Boolean);
  const open = t("dm.panel.open");
  return (
    <PageFrame className={CHAT_FRAME}>
      <DetailPanelRoot open={sheetOpen} onOpenChange={setSheetOpen}>
        <header
          data-slot="page-header"
          className="flex min-w-0 items-start justify-between gap-4"
        >
          <div className="flex min-w-0 flex-col gap-1">
            {breadcrumb}
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              {/* On a phone the header line already says the name. */}
              <h1 className="m-0 flex min-w-0 items-center gap-3 font-medium text-title max-md:sr-only">
                <Avatar
                  size="lg"
                  shape="square"
                  tone={1}
                  initials={avatarInitials(agent.name)}
                />
                <span className="[overflow-wrap:anywhere]">{agent.name}</span>
              </h1>
              <RosterStateText state={rosterState(agent)} />
            </div>
            <Text variant="sub" className="[overflow-wrap:anywhere]">
              {about.join(" · ")}
            </Text>
          </div>
          <div className="flex flex-none items-center gap-2">
            <DetailPanelTrigger
              asChild={true}
              className={phoneHeaderSlot ? "max-md:hidden" : undefined}
            >
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={open}
                title={open}
              >
                <PanelRight strokeWidth={1.5} aria-hidden="true" />
              </Button>
            </DetailPanelTrigger>
            {/* Only who may read the agent's page gets its summary. */}
            {agent.summary ? (
              <Button asChild={true} variant="outline">
                <RouterLink to="/agents/$id" params={{ id: agent.id }}>
                  {t("dm.about")}
                </RouterLink>
              </Button>
            ) : null}
          </div>
          {phoneHeaderSlot
            ? createPortal(
                <DetailPanelTrigger asChild={true}>
                  <PhoneHeaderButton aria-label={open} title={open}>
                    <PanelRight aria-hidden="true" />
                  </PhoneHeaderButton>
                </DetailPanelTrigger>,
                phoneHeaderSlot,
              )
            : null}
        </header>
        <div className="mt-4 flex min-w-0 flex-col gap-2 empty:hidden md:mt-6">
          {stop ? (
            <Text
              as="p"
              role="status"
              data-slot="stop-line"
              className="m-0 rounded-control border border-(color:--werft-tone-danger-border) px-3 py-2.5 [overflow-wrap:anywhere]"
            >
              {emergencyStopLine(t, locale, stop)}
            </Text>
          ) : (
            <BudgetZeroBanner agent={agent} />
          )}
        </div>
        <DetailLayout
          beside="chat"
          // The conversation takes the height left under the head, so only
          // it scrolls and the composer stays on screen.
          className="mt-6 min-h-0 flex-1 *:h-full lg:*:grid-rows-[minmax(0,1fr)] [:not(:empty)+&]:mt-4"
        >
          <DmConversation
            // The pane's own state starts afresh per topic; drafts live in
            // dm-composer's store.
            key={topicId}
            agent={agent}
            topicId={topicId}
            fresh={fresh}
          />
          <DetailPanel
            label={t("dm.panel.label")}
            closeLabel={t("dm.panel.close")}
            className="self-start"
          >
            <DmPanel
              agent={agent}
              topicId={topicId}
              tab={tab}
              onTabChange={setTab}
              onPick={() => setSheetOpen(false)}
            />
          </DetailPanel>
        </DetailLayout>
      </DetailPanelRoot>
    </PageFrame>
  );
}
