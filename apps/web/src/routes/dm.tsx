import { useQuery } from "@tanstack/react-query";
import {
  Link as RouterLink,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import type { AgentListItem } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  AgentFigure,
  CHAT_FRAME,
  CHAT_LAYOUT,
  CHAT_PANEL,
} from "@werft-ai/react/components";
import {
  Button,
  ChatHead,
  DetailLayout,
  DetailPanel,
  DetailPanelRoot,
  DetailPanelTrigger,
  PageFrame,
  PHONE_QUERY,
  PhoneHeaderButton,
  Skeleton,
  Text,
  useMediaQuery,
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
import { useOpened } from "../components/window-steps.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { emergencyStopLine } from "./agent-detail/emergency-stop.tsx";
import { useUnsaved } from "./agent-detail/memory-actions.tsx";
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
  // The conversation has gone under the head.
  const [under, setUnder] = useState(false);
  const phoneHeaderSlot = usePhoneHeaderSlot();
  const panel = useOpened("panel");
  const phone = useMediaQuery(PHONE_QUERY, false);
  // Kept here: the panel is mounted again between column and sheet.
  const [tab, setTab] = useState<DmPanelTab>("sessions");
  const { onUnsaved, leave, window: dropWindow } = useUnsaved("panel");
  const stop = agent.emergency_stop;
  const about = [aboutOf(agent), agentTeamText(t, agent)].filter(Boolean);
  const open = t("dm.panel.open");
  const standing = <RosterStateText state={rosterState(agent)} />;
  // On a phone it goes up with the conversation: the header line keeps the
  // name and the state.
  const head = (
    <ChatHead
      face={<AgentFigure agent={agent} className="size-10" />}
      title={agent.name}
      state={standing}
      line={
        <Text variant="sub" className="wrap-anywhere">
          {about.join(" · ")}
        </Text>
      }
      under={under && !phone}
      actions={
        <>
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
        </>
      }
    />
  );
  return (
    <PageFrame className={CHAT_FRAME}>
      <DetailPanelRoot
        open={panel.open}
        onOpenChange={(open) =>
          open ? panel.setOpen(true) : leave(() => panel.setOpen(false))
        }
      >
        {phone ? null : head}
        {phoneHeaderSlot
          ? createPortal(
              <>
                <span className="me-1 md:hidden">{standing}</span>
                <DetailPanelTrigger asChild={true}>
                  <PhoneHeaderButton aria-label={open} title={open}>
                    <PanelRight aria-hidden="true" />
                  </PhoneHeaderButton>
                </DetailPanelTrigger>
              </>,
              phoneHeaderSlot,
            )
          : null}
        <div className="flex min-w-0 flex-col gap-2 pb-4 empty:hidden">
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
        <DetailLayout beside="chat" className={CHAT_LAYOUT}>
          <DmConversation
            // The pane's own state starts afresh per topic; drafts live in
            // dm-composer's store.
            key={topicId}
            agent={agent}
            topicId={topicId}
            fresh={fresh}
            head={phone ? head : null}
            onUnder={setUnder}
          />
          <DetailPanel
            label={t("dm.panel.label")}
            closeLabel={t("dm.panel.close")}
            className={CHAT_PANEL}
          >
            <DmPanel
              agent={agent}
              topicId={topicId}
              tab={tab}
              onTabChange={setTab}
              // On a phone the topic's own address has no panel in it.
              onPick={() => {
                if (!phone) panel.setOpen(false);
              }}
              onUnsaved={onUnsaved}
              leave={leave}
            />
          </DetailPanel>
        </DetailLayout>
      </DetailPanelRoot>
      {dropWindow}
    </PageFrame>
  );
}
