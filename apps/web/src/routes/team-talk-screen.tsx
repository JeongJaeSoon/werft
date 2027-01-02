import { Link as RouterLink, useNavigate } from "@tanstack/react-router";
import type { SessionConversation } from "@werft-ai/contracts";
import { useSession } from "@werft-ai/react";
import {
  type RenderTalkLink,
  TalkLayout,
  ThreadsHead,
  type ThreadTalk,
} from "@werft-ai/react/blocks";
import { ReadAgentProvider } from "@werft-ai/react/components";
import {
  EmptyState,
  Link,
  LinkTab,
  LinkTabs,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { channelText } from "../components/channel-text.ts";
import { ConversationMenu } from "../components/conversation-menu.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import {
  sessionLink,
  teamTalkLink,
} from "../components/own-conversation-hiding.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { DmComposer } from "./dm-composer.tsx";
import { DmScroll } from "./dm-scroll.tsx";
import type { TalkAgent } from "./dm-talk-data.ts";
import { useFocusBetween } from "./dm-talk-screen.tsx";
import {
  OpenThreadHead,
  type ThreadAtBox,
  ThreadsInBackground,
  useThreadRequests,
} from "./dm-thread.tsx";
import { MissingThread } from "./dm-topic.tsx";
import {
  useSessionConversation,
  useTeamTalk,
  useTeamThreadRows,
} from "./team-talk-data.ts";
import { TeamTalkFeed } from "./team-talk-feed.tsx";
import { ThreadSession } from "./thread-session.tsx";

/** The two talks with an agent: its team's, and the reader's own. */
export function TalkTabs({
  agentId,
  team,
}: {
  readonly agentId: string;
  /** The team's is the one shown. */
  readonly team: boolean;
}) {
  const { t } = useI18n();
  const tab = (toTeam: boolean) => (
    <LinkTab asChild current={team === toTeam}>
      <RouterLink
        to="/dm/$agentId"
        params={{ agentId }}
        search={toTeam ? { tab: "team" } : {}}
        activeOptions={{ includeSearch: true, exact: true }}
      >
        {t(toTeam ? "dm.talk.team" : "dm.talk.mine")}
      </RouterLink>
    </LinkTab>
  );
  return (
    <LinkTabs
      aria-label={t("dm.talk.sides")}
      // The talk under them brings its own room.
      className="flex-none md:my-0 md:pb-0"
    >
      {tab(true)}
      {tab(false)}
    </LinkTabs>
  );
}

/** The ⋯ of the team's talk, for what was written in the talk itself. */
export function TeamTalkMenu({ agentId }: { readonly agentId: string }) {
  const topicId = useTeamTalk(agentId).data?.pages[0]?.topic_id;
  return topicId ? (
    <ConversationMenu
      key={topicId}
      conversation={topicId}
      link={teamTalkLink(agentId, topicId)}
    />
  ) : null;
}

/** The agent's talk with its team, and beside it the thread `openThread`, a session. */
export function TeamTalkScreen({
  agent,
  openThread,
  head,
}: {
  readonly agent: TalkAgent;
  readonly openThread: string | null;
  /** On a phone: scrolls away with the messages, first above them. */
  readonly head: ReactNode;
}) {
  useFocusBetween(openThread, false, "session");
  return (
    <TalkLayout
      sideOpen={openThread !== null}
      side={
        openThread === null ? null : (
          <TeamThread key={openThread} agent={agent} sessionId={openThread} />
        )
      }
    >
      <Talk agent={agent} openThread={openThread} head={head} />
    </TalkLayout>
  );
}

function Talk({
  agent,
  openThread,
  head,
}: {
  readonly agent: TalkAgent;
  readonly openThread: string | null;
  readonly head: ReactNode;
}) {
  const { t } = useI18n();
  const agentId = agent.id;
  const read = useTeamTalk(agentId);
  const threads = useTeamThreadRows(agentId).flatMap(
    ({ session, group, place }): ThreadAtBox[] =>
      session.id === openThread
        ? []
        : [
            {
              title: session.title ?? t("dm.talk.thread.noMessage"),
              search: { tab: "team", session: session.id },
              group,
              session,
              inSlack: place.kind === "channel",
            },
          ],
  );
  const requests = useThreadRequests(agentId, threads);
  // Pages come newest first; each page is oldest first.
  const items = [...(read.data?.pages ?? [])]
    .reverse()
    .flatMap((page) => page?.items ?? []);
  const last = items.at(-1);
  const turn = last?.kind === "message" ? last.turns.at(-1) : undefined;
  const newest = read.data?.pages[0];
  // Closed to the reader: the page is about to show their own talk instead.
  if (newest === null) return null;
  if (newest === undefined)
    return (
      <div className="flex min-w-0 flex-col">
        {head}
        {read.isPending ? (
          <Skeleton lines={4} label={t("status.loading.title")} />
        ) : (
          <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
        )}
      </div>
    );
  return (
    <DmScroll
      scope={`team:${agentId}`}
      latest={`${last?.id ?? last?.sent_at ?? ""}/${turn?.id ?? ""}/${turn?.state ?? ""}`}
      read={read}
      head={head}
      foot={
        <DmComposer
          agent={agent}
          topicId={null}
          team={true}
          over={
            <>
              <ThreadsInBackground agentId={agentId} threads={threads} />
              {requests.over}
            </>
          }
          joined={requests.asked}
          off={false}
          notOn={!newest.rollout_on}
          budgetZero={Boolean(agent.awaiting_budget)}
          stopped={Boolean(agent.emergency_stop)}
        />
      }
    >
      {items.length === 0 ? (
        <EmptyState size="sm" title={t("dm.messages.none")} />
      ) : (
        <TeamTalkFeed agent={agent} items={items} openThread={openThread} />
      )}
    </DmScroll>
  );
}

/** Nothing tells which of a team thread's words were said in the talk. */
const SAID_IN_THREAD: ThreadTalk = {
  passed: new Map(),
  undoing: new Set(),
  onSee: () => {},
};

/** One piece of work asked for in the team's talk, or in a Slack channel. */
function TeamThread({
  agent,
  sessionId,
}: {
  readonly agent: TalkAgent;
  readonly sessionId: string;
}) {
  const { t } = useI18n();
  const agentId = agent.id;
  const navigate = useNavigate();
  const around = useSessionConversation(sessionId);
  const session = useSession(sessionId).data;
  const back: RenderTalkLink = (link) => (
    <RouterLink
      to="/dm/$agentId"
      params={{ agentId }}
      search={{ tab: "team" }}
      activeOptions={{ includeSearch: true, exact: true }}
      {...link}
    />
  );
  const place = around.data?.conversation;
  if (!place || place.agent_id !== agentId || place.kind === "dm")
    return (
      <>
        <ThreadsHead thread={{ fromList: false }} renderBack={back} />
        <div className="py-4">
          {around.data !== undefined ? (
            <MissingThread
              conversation={sessionId}
              link={sessionLink(sessionId)}
            />
          ) : around.isError ? (
            <LoadFailure
              error={around.error}
              onRetry={() => void around.refetch()}
            />
          ) : (
            <Skeleton lines={4} label={t("status.loading.title")} />
          )}
        </div>
      </>
    );
  return (
    <>
      <OpenThreadHead
        title={session?.title ?? t("dm.talk.thread.noMessage")}
        line={
          <TeamThreadPlace
            place={place}
            slackUrl={session?.slack_permalink ?? null}
          />
        }
        sessionId={sessionId}
        conversation={sessionId}
        link={sessionLink(sessionId)}
        fromList={false}
        renderBack={back}
        leave={() =>
          navigate({
            to: "/dm/$agentId",
            params: { agentId },
            search: { tab: "team" },
          })
        }
      />
      <ReadAgentProvider value={agent}>
        <ThreadSession
          agent={agent}
          sessionId={sessionId}
          team={true}
          talk={SAID_IN_THREAD}
        />
      </ReadAgentProvider>
    </>
  );
}

/** Where the work was asked for: the talk, or the channel and its words there. */
function TeamThreadPlace({
  place,
  slackUrl,
}: {
  readonly place: SessionConversation;
  /** Null where Slack has the words no more, or gives no link. */
  readonly slackUrl: string | null;
}) {
  const { t } = useI18n();
  if (place.channel === null) return <Text as="span">{t("dm.talk.team")}</Text>;
  const words =
    place.channel.name === null
      ? channelText(t, place.channel)
      : t("session.channel.slackNamed", { name: place.channel.name });
  return slackUrl === null ? (
    <span>{words}</span>
  ) : (
    <Link href={slackUrl} target="_blank" newTabLabel={t("dm.newTab")}>
      {words}
    </Link>
  );
}
