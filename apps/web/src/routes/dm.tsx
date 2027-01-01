import {
  Link as RouterLink,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { AgentFigure, CHAT_FRAME } from "@werft-ai/react/components";
import {
  Button,
  ChatHead,
  PageFrame,
  PHONE_QUERY,
  Skeleton,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import { createPortal } from "react-dom";
import { useDmAgent } from "../api/dm-agent.ts";
import { RosterStateText, type UsedAgent } from "../components/agent-state.tsx";
import { BudgetZeroBanner } from "../components/budget-zero.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { usePhoneHeaderSlot } from "../components/phone-header-slot.tsx";
import { ToastProvider } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { emergencyStopLine } from "./agent-detail/emergency-stop.tsx";
import { useAskedFile } from "./agent-detail/memory-files-data.ts";
import { aboutOf } from "./agents-phone.tsx";
import { AssistantTalk, type AssistantView } from "./dm-assistant.tsx";
import { useDmPanel } from "./dm-panel.tsx";
import { useTalkStanding } from "./dm-talk-data.ts";
import {
  DmTalkScreen,
  TalkMenu,
  TalkPlace,
  TalkThreads,
  UnderPhoneName,
} from "./dm-talk-screen.tsx";

export interface DmSearch {
  /** The thread open beside the talk. */
  readonly topic?: string;
  /**
   * The threads' list is open, where it has no room beside the talk. With a
   * thread: it was opened from the list, so that is where it goes back to.
   */
  readonly threads?: true;
  /** What of the person's assistant stands in the talk's place. */
  readonly view?: AssistantView;
}

export function dmSearch(search: Record<string, unknown>): DmSearch {
  return {
    ...(typeof search.topic === "string" && search.topic !== ""
      ? { topic: search.topic }
      : {}),
    ...(search.threads === true || search.threads === "true"
      ? { threads: true }
      : {}),
    ...(search.view === "routines" || search.view === "memory"
      ? { view: search.view }
      : {}),
  };
}

/** The person's own talk with one agent, its threads beside it. */
export function DmAgentScreen() {
  const { t } = useI18n();
  const { agentId } = useParams({ from: "/authed/dm/$agentId" });
  const search = useSearch({ from: "/authed/dm/$agentId" });
  const asked = useAskedFile();
  const { agent, assistant, pending, failed } = useDmAgent(agentId);
  if (assistant)
    return (
      <ToastProvider key={agentId} dismissLabel={t("common.dismiss")}>
        <AssistantTalk
          assistant={assistant}
          view={search.view ?? (asked === null ? null : "memory")}
          openThread={search.topic ?? null}
          listOpen={search.threads === true}
        />
      </ToastProvider>
    );
  if (agent === undefined) {
    return (
      <PageFrame>
        {pending ? (
          <Skeleton lines={4} label={t("status.loading.title")} />
        ) : failed ? (
          <LoadFailure
            error={failed.error}
            onRetry={() => void failed.refetch()}
          />
        ) : (
          // Deleted, never there, or not one the caller may use.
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
      <AgentTalk
        agent={agent}
        openThread={search.topic ?? null}
        listOpen={search.threads === true}
      />
    </ToastProvider>
  );
}

function AgentTalk({
  agent,
  openThread,
  listOpen,
}: {
  readonly agent: UsedAgent;
  readonly openThread: string | null;
  readonly listOpen: boolean;
}) {
  const { t, locale } = useI18n();
  const phoneHeaderSlot = usePhoneHeaderSlot();
  const phone = useMediaQuery(PHONE_QUERY, false);
  const { opener, phoneOpener, panel } = useDmPanel(agent);
  const stop = agent.emergency_stop;
  const about = [aboutOf(agent), agent.managing_team_name].filter(Boolean);
  const at = useTalkStanding(agent);
  const standing = at === null ? null : <RosterStateText state={at} />;
  // On a phone it goes up with the conversation: the header line keeps the
  // name and the state.
  const head = (
    <ChatHead
      face={<AgentFigure agent={agent} className="size-10" />}
      title={agent.name}
      state={standing}
      line={<TalkPlace agentId={agent.id} about={about.join(" · ")} />}
      under={!phone}
      actions={
        <>
          {phoneHeaderSlot ? null : (
            <>
              <TalkThreads agentId={agent.id} />
              {opener}
            </>
          )}
          {/* Only who may read the agent's page gets its summary. */}
          {agent.summary ? (
            <Button asChild={true} variant="outline">
              <RouterLink to="/agents/$id" params={{ id: agent.id }}>
                {t("dm.about")}
              </RouterLink>
            </Button>
          ) : null}
          {phoneHeaderSlot ? null : <TalkMenu agentId={agent.id} />}
        </>
      }
    />
  );
  return (
    <PageFrame className={CHAT_FRAME}>
      {phone ? null : head}
      {/* The threads cover the talk on a phone, and its line is theirs. */}
      {phoneHeaderSlot && openThread === null && !listOpen
        ? createPortal(
            <>
              <TalkThreads agentId={agent.id} />
              {phoneOpener}
              <TalkMenu agentId={agent.id} />
            </>,
            phoneHeaderSlot,
          )
        : null}
      {openThread === null && !listOpen ? (
        <UnderPhoneName>{standing}</UnderPhoneName>
      ) : null}
      <div className="flex min-w-0 flex-col gap-2 py-4 empty:hidden max-md:pt-2">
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
      <DmTalkScreen
        agent={agent}
        openThread={openThread}
        listOpen={listOpen}
        head={phone ? head : null}
      />
      {panel}
    </PageFrame>
  );
}
