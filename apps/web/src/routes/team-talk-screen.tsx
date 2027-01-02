import { Link as RouterLink, useNavigate } from "@tanstack/react-router";
import { useSession } from "@werft-ai/react";
import {
  type RenderTalkLink,
  TalkLayout,
  ThreadList,
  ThreadsButton,
  ThreadsHead,
  type ThreadTalk,
} from "@werft-ai/react/blocks";
import { piledCountText, ReadAgentProvider } from "@werft-ai/react/components";
import { Button, EmptyState, LinkTab, LinkTabs, Skeleton } from "@werft-ai/ui";
import { Lock } from "lucide-react";
import type { ReactNode } from "react";
import { channelText } from "../components/channel-text.ts";
import {
  ConversationMenu,
  type MenuPart,
} from "../components/conversation-menu.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import {
  sessionLink,
  teamTalkLink,
} from "../components/own-conversation-hiding.tsx";
import { SessionStateText } from "../components/session-state.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { DmComposer } from "./dm-composer.tsx";
import { DmScroll } from "./dm-scroll.tsx";
import type { TalkAgent } from "./dm-talk-data.ts";
import { ThreadsColumn, useFocusBetween } from "./dm-talk-screen.tsx";
import {
  OpenThreadHead,
  type ThreadAtBox,
  ThreadsInBackground,
  useThreadRequests,
} from "./dm-thread.tsx";
import { MissingThread } from "./dm-topic.tsx";
import { HEAD_TABS, ThreadInSlack } from "./talk-parts.tsx";
import {
  useSessionConversation,
  useTeamTalk,
  useTeamThreadRows,
  useTeamThreads,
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
        {toTeam ? null : (
          <Lock aria-hidden="true" strokeWidth={1.5} className="size-4" />
        )}
        {t(toTeam ? "dm.talk.team" : "dm.talk.mine")}
      </RouterLink>
    </LinkTab>
  );
  return (
    <LinkTabs aria-label={t("dm.talk.sides")} className={HEAD_TABS}>
      {tab(true)}
      {tab(false)}
    </LinkTabs>
  );
}

/** The ⋯ of the team's talk, for what was written in the talk itself. */
export function TeamTalkMenu({
  agentId,
  first,
}: {
  readonly agentId: string;
  readonly first: MenuPart["item"];
}) {
  const topicId = useTeamTalk(agentId).data?.pages[0]?.topic_id ?? null;
  return (
    <ConversationMenu
      conversation={topicId}
      link={topicId && teamTalkLink(agentId, topicId)}
      first={first}
    />
  );
}

/** The way to the team's threads where they have no column. */
export function TeamTalkThreads({ agentId }: { readonly agentId: string }) {
  const waiting = useTeamThreads(agentId).data?.pages[0]?.counts.waiting ?? 0;
  return (
    <ThreadsButton
      waiting={waiting}
      renderLink={(link) => (
        <RouterLink
          to="/dm/$agentId"
          params={{ agentId }}
          search={{ tab: "team", threads: true }}
          {...link}
        />
      )}
    />
  );
}

const toTalk =
  (agentId: string, fromList = false): RenderTalkLink =>
  (link) => (
    <RouterLink
      to="/dm/$agentId"
      params={{ agentId }}
      search={{ tab: "team", ...(fromList ? { threads: true } : {}) }}
      activeOptions={{ includeSearch: true, exact: true }}
      {...link}
    />
  );

/** The agent's talk with its team, and beside it the threads, or the one that `openThread`, a session, names. */
export function TeamTalkScreen({
  agent,
  openThread,
  listOpen,
  bar,
}: {
  readonly agent: TalkAgent;
  readonly openThread: string | null;
  /** The list covers the talk where there is no room for both. */
  readonly listOpen: boolean;
  /** `TalkHead`, over the talk and its threads. */
  readonly bar: ReactNode;
}) {
  useFocusBetween(openThread, listOpen, "session");
  return (
    <TalkLayout
      bar={bar}
      sideOpen={openThread !== null || listOpen}
      side={
        openThread === null ? (
          <ThreadsColumn renderBack={toTalk(agent.id)}>
            <TeamThreadList agentId={agent.id} />
          </ThreadsColumn>
        ) : (
          <TeamThread
            key={openThread}
            agent={agent}
            sessionId={openThread}
            fromList={listOpen}
          />
        )
      }
    >
      <Talk agent={agent} openThread={openThread} />
    </TalkLayout>
  );
}

/** The threads of the talk and of the channels the reader sees, each by who asked. */
function TeamThreadList({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const read = useTeamThreads(agentId);
  const first = read.data?.pages[0];
  // Closed to the reader: the page is about to show their own talk instead.
  if (first === null) return null;
  if (first === undefined)
    return read.isPending ? (
      <Skeleton lines={4} label={t("status.loading.title")} />
    ) : (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    );
  const { waiting, working, resting, ended = 0 } = first.counts;
  // Past this the server stops counting, in the last of them that has any.
  const over = typeof piledCountText(resting + ended) === "string";
  return (
    <>
      {read.isError ? (
        <LoadFailure
          error={read.error}
          kept
          stale={t("dm.talk.threads.stale")}
          onRetry={() => void read.refetch()}
        />
      ) : null}
      <ThreadList
        threads={(read.data?.pages ?? [])
          .flatMap((page) => page?.items ?? [])
          .map(({ session, group, last_activity_at, asked_by }) => ({
            id: session.id,
            group,
            title: session.title ?? t("dm.talk.thread.noMessage"),
            at: last_activity_at,
            about: (
              <>
                <SessionStateText session={session} />
                {asked_by?.name ? ` · ${asked_by.name}` : null}
              </>
            ),
          }))}
        counts={{
          waiting,
          working,
          ...(over && ended === 0 ? {} : { resting }),
          ...(over ? {} : { ended }),
        }}
        renderLink={(session, link) => (
          <RouterLink
            to="/dm/$agentId"
            params={{ agentId }}
            search={{ tab: "team", session, threads: true }}
            {...link}
          />
        )}
        more={
          read.hasNextPage ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={read.isFetchingNextPage}
              onClick={() => void read.fetchNextPage()}
            >
              {t("dm.talk.threads.more")}
            </Button>
          ) : null
        }
      />
    </>
  );
}

function Talk({
  agent,
  openThread,
}: {
  readonly agent: TalkAgent;
  readonly openThread: string | null;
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
      <div className="min-w-0 pt-4">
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
  fromList,
}: {
  readonly agent: TalkAgent;
  readonly sessionId: string;
  readonly fromList: boolean;
}) {
  const { t } = useI18n();
  const agentId = agent.id;
  const navigate = useNavigate();
  const around = useSessionConversation(sessionId);
  const session = useSession(sessionId).data;
  const back = toTalk(agentId, fromList);
  const place = around.data?.conversation;
  if (!place || place.agent_id !== agentId || place.kind === "dm")
    return (
      <>
        <ThreadsHead thread={{ fromList }} renderBack={back} />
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
        sessionId={sessionId}
        conversation={sessionId}
        link={sessionLink(sessionId)}
        fromList={fromList}
        renderBack={back}
        leave={() =>
          navigate({
            to: "/dm/$agentId",
            params: { agentId },
            search: { tab: "team", ...(fromList ? { threads: true } : {}) },
          })
        }
      />
      <ReadAgentProvider value={agent}>
        <ThreadSession
          agent={agent}
          sessionId={sessionId}
          team={true}
          talk={SAID_IN_THREAD}
          lead={
            place.channel === null ? null : (
              <ThreadInSlack
                // Slack has the words no more, or gives no link.
                url={session?.slack_permalink ?? null}
              >
                {place.channel.name === null
                  ? channelText(t, place.channel)
                  : t("session.channel.slackNamed", {
                      name: place.channel.name,
                    })}
              </ThreadInSlack>
            )
          }
        />
      </ReadAgentProvider>
    </>
  );
}
