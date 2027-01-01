import { Link as RouterLink, useNavigate } from "@tanstack/react-router";
import {
  type RenderTalkLink,
  TalkLayout,
  ThreadsButton,
  ThreadsHead,
} from "@werft-ai/react/blocks";
import {
  EmptyState,
  Link,
  Skeleton,
  SlackMark,
  TALK_BESIDE_QUERY,
  useMediaQuery,
} from "@werft-ai/ui";
import { Lock } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { LoadFailure } from "../components/load-failure.tsx";
import { TopicActs } from "../components/own-conversation-hiding.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { DmComposer } from "./dm-composer.tsx";
import { DmScroll } from "./dm-scroll.tsx";
import { dmOn, rolloutOn } from "./dm-state.ts";
import { DmThreadList, TalkFeed } from "./dm-talk.tsx";
import {
  type TalkAgent,
  useDmTalk,
  useDmThreads,
  useTalkInStep,
} from "./dm-talk-data.ts";
import {
  OpenThread,
  ThreadsInBackground,
  useThreadRequests,
} from "./dm-thread.tsx";

/**
 * A person's own talk with one agent, the threads of its work beside it:
 * their list, or the one thread `openThread` names in the list's place.
 */
export function DmTalkScreen({
  agent,
  openThread: named,
  listOpen,
  head,
  onUnder,
  tabs,
  first,
}: {
  readonly agent: TalkAgent;
  /** What else the page holds, on the bar over the talk. */
  readonly tabs?: ReactNode;
  /** Stands in the talk until something is said in it. */
  readonly first?: ReactNode;
  readonly openThread: string | null;
  /** The list covers the talk where there is no room for both. */
  readonly listOpen: boolean;
  /** On a phone: scrolls away with the messages, first above them. */
  readonly head: ReactNode;
  /** Whether messages have gone up out of the list. */
  readonly onUnder: (under: boolean) => void;
}) {
  const agentId = agent.id;
  // The link of the talk itself opens no thread beside it.
  const talkId = useDmTalk(agentId).data?.pages[0]?.topic_id;
  const openThread = named === talkId ? null : named;
  const navigate = useNavigate();
  const beside = useMediaQuery(TALK_BESIDE_QUERY, true);
  const sideOpen = openThread !== null || listOpen;
  const [sought, setSought] = useState<string | null>(null);
  const bar = <TalkBar agentId={agentId} tabs={tabs} />;
  useFocusBetween(openThread, listOpen);
  return (
    <>
      {head === null ? bar : null}
      <TalkLayout
        sideOpen={sideOpen}
        side={
          openThread === null ? (
            <>
              <ThreadsHead renderBack={toTalk(agentId)} />
              {/* Room for what a row paints past its words. `basis-0`, not
                  `flex-1`: the frame is as tall as this at least, and by a
                  percentage it would be the whole list. */}
              <div className="-mx-2 min-h-0 grow basis-0 overflow-y-auto px-2">
                <DmThreadList agentId={agentId} />
              </div>
            </>
          ) : (
            <OpenThread
              key={openThread}
              agent={agent}
              topicId={openThread}
              fromList={listOpen}
              onSee={(messageId) => {
                setSought(messageId);
                // The thread covers the talk: it has to go for it to be seen.
                if (!beside)
                  void navigate({ to: "/dm/$agentId", params: { agentId } });
              }}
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
          sought={sideOpen && !beside ? null : sought}
          onSought={() => setSought(null)}
          first={first}
        />
      </TalkLayout>
    </>
  );
}

/**
 * What led to a thread or the list, and back, often goes as it is pressed.
 * Then the focus goes to the head of what opened, and on the way back to the
 * line that leads to the thread again.
 */
function useFocusBetween(openThread: string | null, listOpen: boolean) {
  const before = useRef({ openThread, listOpen });
  useEffect(() => {
    const left = before.current;
    before.current = { openThread, listOpen };
    if (left.openThread === openThread && left.listOpen === listOpen) return;
    const on = document.activeElement;
    // Where it still is on something in sight, it stays there.
    if (on !== null && on !== document.body && on.checkVisibility()) return;
    const seen = (selector: string) =>
      Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
        (one) => one.checkVisibility(),
      );
    const line =
      openThread === null && left.openThread !== null
        ? seen(
            `[data-slot=talk-layout] a[href*="topic=${CSS.escape(left.openThread)}"]`,
          ).at(-1)
        : undefined;
    (
      line ??
      seen("[data-slot=talk-layout] > section h2")[0] ??
      seen("[data-slot=threads-button]")[0]
    )?.focus({ preventScroll: true });
  }, [openThread, listOpen]);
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
function TalkBar({
  agentId,
  tabs,
}: {
  readonly agentId: string;
  readonly tabs: ReactNode;
}) {
  const slackUrl = useDmTalk(agentId).data?.pages[0]?.in_slack?.url;
  const waiting = (useDmThreads(agentId).data?.pages ?? [])
    .flatMap((page) => page.items)
    .filter(({ group }) => group === "waiting").length;
  return (
    <PrivateBar tabs={tabs}>
      <TalkBarLinks agentId={agentId} slackUrl={slackUrl} waiting={waiting} />
    </PrivateBar>
  );
}

/** Says that what is under it is the reader's alone; with `tabs`, at its end. */
export function PrivateBar({
  tabs,
  children,
}: {
  readonly tabs: ReactNode;
  readonly children?: ReactNode;
}) {
  const { t } = useI18n();
  const mine = (
    <span className="inline-flex flex-none items-center gap-1.5 font-medium text-control">
      <Lock
        aria-hidden="true"
        strokeWidth={1.5}
        className="size-4 text-muted-foreground"
      />
      {t("dm.talk.mine")}
    </span>
  );
  return (
    <div
      data-slot="talk-bar"
      // The pixel at the end keeps the button's edge inside the scroller.
      className="flex min-h-10 flex-none items-center justify-between gap-3 border-b py-1.5 pr-px has-[>nav]:py-0"
    >
      {tabs ?? mine}
      <span className="flex flex-none items-center gap-3">
        {tabs ? mine : null}
        {children}
      </span>
    </div>
  );
}

function TalkBarLinks({
  agentId,
  slackUrl,
  waiting,
}: {
  readonly agentId: string;
  readonly slackUrl: string | undefined;
  readonly waiting: number;
}) {
  const { t } = useI18n();
  return (
    <>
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
    </>
  );
}

function Talk({
  agent,
  openThread,
  head,
  onUnder,
  sought,
  onSought,
  first,
}: {
  readonly agent: TalkAgent;
  readonly first: ReactNode;
  readonly openThread: string | null;
  readonly head: ReactNode;
  readonly onUnder: (under: boolean) => void;
  /** A message to bring into view. */
  readonly sought: string | null;
  readonly onSought: () => void;
}) {
  const { t } = useI18n();
  const agentId = agent.id;
  const read = useDmTalk(agentId);
  useTalkInStep(agentId);
  const requests = useThreadRequests(agentId, openThread);
  // Pages come newest first; each page is oldest first.
  const items = [...(read.data?.pages ?? [])]
    .reverse()
    .flatMap((page) => page.items);
  const last = items.at(-1);
  const turn = last?.kind === "message" ? last.turns.at(-1) : undefined;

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
    <DmScroll
      scope={agentId}
      latest={`${last?.id ?? last?.sent_at ?? ""}/${turn?.id ?? ""}/${turn?.state ?? ""}`}
      read={read}
      head={head}
      onUnder={onUnder}
      sought={sought}
      onSought={onSought}
      lead={
        newest.topic_id === null ? null : (
          <div className="flex flex-none justify-center text-caption text-muted-foreground">
            <TopicActs agentId={agentId} topicId={newest.topic_id} />
          </div>
        )
      }
      foot={
        <DmComposer
          agent={agent}
          topicId={null}
          over={
            <>
              <ThreadsInBackground agentId={agentId} openThread={openThread} />
              {requests.over}
            </>
          }
          joined={requests.asked}
          off={!dmOn(newest)}
          notOn={!rolloutOn(newest)}
          budgetZero={Boolean(agent.awaiting_budget)}
          stopped={Boolean(agent.emergency_stop)}
        />
      }
    >
      {items.length === 0 && hiddenTopics.length === 0 ? (
        (first ?? <EmptyState size="sm" title={t("dm.messages.none")} />)
      ) : (
        <TalkFeed
          agent={agent}
          items={items}
          hiddenTopics={hiddenTopics}
          openThread={openThread}
        />
      )}
    </DmScroll>
  );
}
