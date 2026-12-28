import { Link as RouterLink } from "@tanstack/react-router";
import type { AgentListItem, DmThread } from "@werft-ai/contracts";
import {
  type RenderTalkLink,
  TalkLayout,
  ThreadsButton,
  ThreadsHead,
} from "@werft-ai/react/blocks";
import { useFollowEnd } from "@werft-ai/react/components";
import {
  Button,
  EmptyState,
  Link,
  Skeleton,
  SlackMark,
  Text,
} from "@werft-ai/ui";
import { Lock } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { LoadFailure } from "../components/load-failure.tsx";
import {
  MissingTopic,
  TopicHideRequest,
} from "../components/own-conversation-hiding.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { DmComposer } from "./dm-composer.tsx";
import { dmOn, rolloutOn } from "./dm-state.ts";
import { DmThreadList, TalkFeed, threadTitle } from "./dm-talk.tsx";
import { useDmTalk, useDmThread, useDmThreads } from "./dm-talk-data.ts";
import { DmConversation } from "./dm-topic.tsx";

/**
 * A person's own talk with one agent, the threads of its work beside it:
 * their list, or the one thread `openThread` names in the list's place.
 */
export function DmTalkScreen({
  agent,
  openThread,
  listOpen,
  head,
  onUnder,
}: {
  readonly agent: AgentListItem;
  readonly openThread: string | null;
  /** The list covers the talk where there is no room for both. */
  readonly listOpen: boolean;
  /** On a phone: scrolls away with the messages, first above them. */
  readonly head: ReactNode;
  /** Whether messages have gone up out of the list. */
  readonly onUnder: (under: boolean) => void;
}) {
  const agentId = agent.id;
  const bar = <TalkBar agentId={agentId} />;
  return (
    <>
      {head === null ? bar : null}
      <TalkLayout
        sideOpen={openThread !== null || listOpen}
        side={
          openThread === null ? (
            <>
              <ThreadsHead renderBack={toTalk(agentId)} />
              {/* Room for what a row paints past its words. */}
              <div className="-mx-2 min-h-0 flex-1 overflow-y-auto px-2">
                <DmThreadList agentId={agentId} />
              </div>
            </>
          ) : (
            <OpenThread
              key={openThread}
              agent={agent}
              topicId={openThread}
              fromList={listOpen}
            />
          )
        }
      >
        <Talk
          agent={agent}
          openThread={openThread}
          head={
            head === null ? null : (
              <>
                {head}
                <div className="sticky top-0 z-10 bg-background">{bar}</div>
              </>
            )
          }
          onUnder={onUnder}
        />
      </TalkLayout>
    </>
  );
}

const toTalk =
  (agentId: string): RenderTalkLink =>
  (link) => (
    <RouterLink
      to="/dm/$agentId"
      params={{ agentId }}
      activeOptions={{ includeSearch: true, exact: true }}
      {...link}
    />
  );

/** Whose talk this is, the way to it in Slack, and to its threads on a phone. */
function TalkBar({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const slackUrl = useDmTalk(agentId).data?.pages[0]?.in_slack?.url;
  const waiting = (useDmThreads(agentId).data?.pages ?? [])
    .flatMap((page) => page.items)
    .filter(({ group }) => group === "waiting").length;
  return (
    <div
      data-slot="talk-bar"
      className="flex min-h-10 flex-none items-center justify-between gap-3 border-b py-1.5"
    >
      <span className="inline-flex items-center gap-1.5 font-medium text-control">
        <Lock
          aria-hidden="true"
          strokeWidth={1.5}
          className="size-4 text-muted-foreground"
        />
        {t("dm.talk.mine")}
      </span>
      <span className="flex items-center gap-3">
        {slackUrl === undefined ? null : (
          <Link
            href={slackUrl}
            target="_blank"
            newTabLabel={t("dm.newTab")}
            className="inline-flex items-center gap-1.5 text-control text-muted-foreground"
          >
            <span className="max-md:sr-only">{t("dm.slackLink")}</span>
            <SlackMark />
          </Link>
        )}
        <ThreadsButton
          waiting={waiting}
          renderLink={(link) => (
            <RouterLink
              to="/dm/$agentId"
              params={{ agentId }}
              search={{ threads: true }}
              {...link}
            />
          )}
        />
      </span>
    </div>
  );
}

function Talk({
  agent,
  openThread,
  head,
  onUnder,
}: {
  readonly agent: AgentListItem;
  readonly openThread: string | null;
  readonly head: ReactNode;
  readonly onUnder: (under: boolean) => void;
}) {
  const { t } = useI18n();
  const agentId = agent.id;
  const read = useDmTalk(agentId);
  // Pages come newest first; each page is oldest first.
  const items = [...(read.data?.pages ?? [])]
    .reverse()
    .flatMap((page) => page.items);
  const last = items.at(-1);
  const turn = last?.kind === "message" ? last.turns.at(-1) : undefined;
  const follow = useFollowEnd(
    agentId,
    `${last?.id ?? last?.sent_at ?? ""}/${turn?.id ?? ""}/${turn?.state ?? ""}`,
  );
  const list = follow.element;
  // Earlier messages go in above: what was being read stays where it was.
  const heightBefore = useRef<number | null>(null);
  const pages = read.data?.pages.length ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a page arrives
  useLayoutEffect(() => {
    if (list === null || heightBefore.current === null) return;
    list.scrollTop += list.scrollHeight - heightBefore.current;
    heightBefore.current = null;
  }, [pages]);
  const readEarlier = async () => {
    heightBefore.current = list?.scrollHeight ?? null;
    const next = await read.fetchNextPage();
    if (next.isError) heightBefore.current = null;
    // The button goes away with the last page; the list keeps focus.
    if (!next.hasNextPage) list?.focus({ preventScroll: true });
  };

  const newest = read.data?.pages[0];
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
  // One from before the messages read so far waits for its own page.
  const hiddenTopics = newest.hidden_topics.filter(
    ({ started_at }) =>
      !read.hasNextPage ||
      Date.parse(started_at) >= Date.parse(items[0]?.sent_at ?? started_at),
  );
  return (
    <div
      data-slot="dm-talk"
      className="flex h-full min-h-0 min-w-0 flex-col gap-4"
      // Whoever sends wants to see the reply, wherever they had scrolled.
      onSubmit={follow.toEnd}
    >
      {read.isError ? (
        <LoadFailure
          error={read.error}
          kept
          stale={t("dm.messages.stale")}
          onRetry={() => void read.refetch()}
        />
      ) : null}
      <section
        ref={follow.ref}
        onScroll={(event) => onUnder(event.currentTarget.scrollTop > 0)}
        aria-label={t("dm.messages.title")}
        // A keyboard needs a stop to scroll it once it overflows.
        tabIndex={follow.scrollable ? 0 : -1}
        // `relative` keeps its hidden words (`sr-only`, placed absolutely) in
        // this scroll: out of it they stretch the page past the window.
        className="relative flex min-h-64 min-w-0 grow basis-0 flex-col gap-4 overflow-x-hidden overflow-y-auto pb-2 [overflow-anchor:none]"
      >
        {head}
        {read.hasNextPage ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="flex-none self-center"
            disabled={read.isFetchingNextPage}
            onClick={() => void readEarlier()}
          >
            {t("dm.messages.earlier")}
          </Button>
        ) : null}
        {newest.topic_id === null ? null : (
          <div className="flex flex-none justify-center text-caption text-muted-foreground empty:hidden">
            <TopicHideRequest topicId={newest.topic_id} />
          </div>
        )}
        {items.length === 0 && hiddenTopics.length === 0 ? (
          <EmptyState size="sm" title={t("dm.messages.none")} />
        ) : (
          <TalkFeed
            agent={agent}
            items={items}
            hiddenTopics={hiddenTopics}
            openThread={openThread}
          />
        )}
      </section>
      <div className="sticky bottom-0 bg-background pb-4">
        <DmComposer
          agentId={agentId}
          place="stream"
          topicId={null}
          off={!dmOn(newest)}
          notOn={!rolloutOn(newest)}
          budgetZero={Boolean(agent.awaiting_budget)}
          stopped={Boolean(agent.emergency_stop)}
        />
      </div>
    </div>
  );
}

function OpenThread({
  agent,
  topicId,
  fromList,
}: {
  readonly agent: AgentListItem;
  readonly topicId: string;
  readonly fromList: boolean;
}) {
  const { t } = useI18n();
  const agentId = agent.id;
  const listed = useDmThreads(agentId)
    .data?.pages.flatMap((page) => page.items)
    .find(({ id }) => id === topicId);
  const alone = useDmThread(agentId, listed ? null : { topicId });
  const thread = listed ?? alone.data;
  const back: RenderTalkLink = (link) => (
    <RouterLink
      to="/dm/$agentId"
      params={{ agentId }}
      search={fromList ? { threads: true } : {}}
      {...link}
    />
  );
  if (thread)
    return (
      <>
        <ThreadsHead
          thread={{
            title: threadTitle(t, thread),
            line: <ThreadPlace thread={thread} />,
            actions: thread.session ? (
              <Button asChild variant="outline" size="sm">
                <RouterLink
                  to="/sessions/$id"
                  params={{ id: thread.session.id }}
                >
                  {t("dm.talk.session")}
                </RouterLink>
              </Button>
            ) : null,
            fromList,
          }}
          renderBack={back}
        />
        <DmConversation agent={agent} topicId={topicId} fresh={false} />
      </>
    );
  return (
    <>
      <ThreadsHead thread={{ fromList }} renderBack={back} />
      <div className="py-4">
        {thread === null ? (
          <MissingTopic
            topicId={topicId}
            notFound={
              <div data-status="not-found" className="flex flex-col gap-1">
                <Text weight="medium">{t("dm.talk.notFound.title")}</Text>
                <Text variant="sub">{t("dm.talk.notFound.body")}</Text>
              </div>
            }
          />
        ) : alone.isError ? (
          <LoadFailure
            error={alone.error}
            onRetry={() => void alone.refetch()}
          />
        ) : (
          <Skeleton lines={4} label={t("status.loading.title")} />
        )}
      </div>
    </>
  );
}

/** Who sees the thread, and the way to it in Slack. */
function ThreadPlace({ thread }: { readonly thread: DmThread }) {
  const { t } = useI18n();
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5">
      <Lock aria-hidden="true" strokeWidth={1.5} className="size-3.5" />
      {t("dm.talk.mine")}
      {thread.slack_thread ? (
        <>
          <span aria-hidden="true">·</span>
          <Link
            href={thread.slack_thread.url}
            target="_blank"
            newTabLabel={t("dm.newTab")}
          >
            {t("dm.slackLink")}
          </Link>
        </>
      ) : null}
    </span>
  );
}
