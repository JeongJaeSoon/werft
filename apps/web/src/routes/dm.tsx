import {
  Navigate,
  Link as RouterLink,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import type { SessionConversation } from "@werft-ai/contracts";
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
import {
  hasTeamTalk,
  useSessionConversation,
  useTeamTalk,
} from "./team-talk-data.ts";
import { TalkTabs, TeamTalkMenu, TeamTalkScreen } from "./team-talk-screen.tsx";

export interface DmSearch {
  /** The agent's talk with its team; left out, the reader's own. */
  readonly tab?: "team";
  /** The thread open beside the reader's own talk. */
  readonly topic?: string;
  /** A thread by its session: how those of the team's talk are named. */
  readonly session?: string;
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
    ...(search.tab === "team" ? { tab: "team" } : {}),
    ...(typeof search.topic === "string" && search.topic !== ""
      ? { topic: search.topic }
      : {}),
    ...(typeof search.session === "string" && search.session !== ""
      ? { session: search.session }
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
  const inTeam = agent !== undefined && hasTeamTalk(agent);
  const closed =
    useTeamTalk(agentId, inTeam && search.tab === "team").data?.pages[0] ===
    null;
  const tabs = inTeam && !closed;
  const session = search.session ?? null;
  const around = useSessionConversation(session);
  const elsewhere =
    session !== null && (agent ?? assistant) !== undefined
      ? threadAddress(
          agentId,
          session,
          around.data?.conversation ?? null,
          tabs,
          search,
        )
      : null;
  if (elsewhere) return <Navigate {...elsewhere} replace />;
  // Until it is read, which of the two talks it is in is not known.
  if (session !== null && around.isPending && !(tabs && search.tab))
    return (
      <PageFrame>
        <Skeleton lines={4} label={t("status.loading.title")} />
      </PageFrame>
    );
  // One that is in neither is told of as a thread that was never there.
  // The team's talk is named by its own topic, which is no thread of it.
  const openThread =
    (tabs && search.tab === "team" ? null : search.topic) ?? session;
  if (assistant)
    return (
      <ToastProvider key={agentId} dismissLabel={t("common.dismiss")}>
        <AssistantTalk
          assistant={assistant}
          view={search.view ?? (asked === null ? null : "memory")}
          openThread={openThread}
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
        tabs={tabs}
        team={tabs && search.tab === "team"}
        openThread={openThread}
        listOpen={search.threads === true}
      />
    </ToastProvider>
  );
}

/**
 * Where a thread named by its session is shown, when that is not here: under
 * its topic in the reader's own talk, in the team's, or, for work of a talk
 * the reader is not in, on the session's own page.
 */
function threadAddress(
  agentId: string,
  session: string,
  place: SessionConversation | null,
  tabs: boolean,
  search: DmSearch,
) {
  if (place === null || place.agent_id !== agentId) return null;
  if (place.kind === "dm" && place.topic_id !== null)
    return {
      to: "/dm/$agentId",
      params: { agentId },
      search: {
        topic: place.topic_id,
        ...(search.threads ? { threads: true } : {}),
      } satisfies DmSearch,
    } as const;
  if (place.kind === "dm" || !tabs)
    return { to: "/sessions/$id", params: { id: session } } as const;
  return search.tab === "team"
    ? null
    : ({
        to: "/dm/$agentId",
        params: { agentId },
        search: { tab: "team", session } satisfies DmSearch,
      } as const);
}

function AgentTalk({
  agent,
  tabs,
  team,
  openThread,
  listOpen,
}: {
  readonly agent: UsedAgent;
  /** The reader is in the agent's talk with its team as well. */
  readonly tabs: boolean;
  /** That one is shown, not the reader's own. */
  readonly team: boolean;
  /** Of the team's talk its session, of the reader's own its topic. */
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
  const menu = team ? (
    <TeamTalkMenu agentId={agent.id} />
  ) : (
    <TalkMenu agentId={agent.id} />
  );
  const threads = team ? null : <TalkThreads agentId={agent.id} />;
  // On a phone it goes up with the conversation: the header line keeps the
  // name and the state.
  const head = (
    <ChatHead
      face={<AgentFigure agent={agent} className="size-10" />}
      title={agent.name}
      state={standing}
      line={
        <TalkPlace
          agentId={agent.id}
          about={about.join(" · ")}
          tabs={tabs}
          team={team}
        />
      }
      under={!phone}
      actions={
        <>
          {phoneHeaderSlot ? null : (
            <>
              {threads}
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
          {phoneHeaderSlot ? null : menu}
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
              {threads}
              {phoneOpener}
              {menu}
            </>,
            phoneHeaderSlot,
          )
        : null}
      {openThread === null && !listOpen ? (
        <UnderPhoneName tabs={tabs}>{standing}</UnderPhoneName>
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
      {/* A thread open on a phone has the whole screen. */}
      {tabs && !(phone && openThread !== null) ? (
        <TalkTabs agentId={agent.id} team={team} />
      ) : null}
      {team ? (
        <TeamTalkScreen
          agent={agent}
          openThread={openThread}
          head={phone ? head : null}
        />
      ) : (
        <DmTalkScreen
          agent={agent}
          openThread={openThread}
          listOpen={listOpen}
          head={phone ? head : null}
          beside={tabs}
        />
      )}
      {panel}
    </PageFrame>
  );
}
