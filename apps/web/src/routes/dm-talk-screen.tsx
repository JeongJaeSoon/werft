import { Link as RouterLink, useNavigate } from "@tanstack/react-router";
import {
  type RenderTalkLink,
  TalkLayout,
  ThreadsButton,
  ThreadsHead,
} from "@werft-ai/react/blocks";
import {
  cn,
  EmptyState,
  Link,
  Skeleton,
  SlackMark,
  TALK_BESIDE_QUERY,
  TOUCH_CLASS,
  useMediaQuery,
  usePhonePlaces,
} from "@werft-ai/ui";
import { Lock } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ConversationMenu } from "../components/conversation-menu.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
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
  first,
}: {
  readonly agent: TalkAgent;
  /** Stands in the talk until something is said in it. */
  readonly first?: ReactNode;
  readonly openThread: string | null;
  /** The list covers the talk where there is no room for both. */
  readonly listOpen: boolean;
  /** On a phone: scrolls away with the messages, first above them. */
  readonly head: ReactNode;
}) {
  const agentId = agent.id;
  // The link of the talk itself opens no thread beside it.
  const talkId = useDmTalk(agentId).data?.pages[0]?.topic_id;
  const openThread = named === talkId ? null : named;
  const navigate = useNavigate();
  const beside = useMediaQuery(TALK_BESIDE_QUERY, true);
  const sideOpen = openThread !== null || listOpen;
  const [sought, setSought] = useState<string | null>(null);
  const { rows, whole } = useThreadRows(agentId);
  const oneGroup = whole && rows.every(({ group }) => group === rows[0]?.group);
  useFocusBetween(openThread, listOpen);
  return (
    <TalkLayout
      sideOpen={sideOpen}
      side={
        openThread === null ? (
          <>
            <ThreadsHead
              count={oneGroup ? rows.length : undefined}
              renderBack={toTalk(agentId)}
            />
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
        head={head}
        sought={sideOpen && !beside ? null : sought}
        onSought={() => setSought(null)}
        first={first}
      />
    </TalkLayout>
  );
}

/** The talk's threads read so far, and whether those are all. */
function useThreadRows(agentId: string) {
  const pages = useDmThreads(agentId).data?.pages ?? [];
  return {
    rows: pages.flatMap((page) => page.items),
    whole: pages.at(-1)?.next_cursor === null,
  };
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

/**
 * The line under the talk's name: what the agent is for, that the reader alone
 * sees the talk, and the way to it in Slack.
 */
export function TalkPlace({
  agentId,
  about,
}: {
  readonly agentId: string;
  readonly about: string;
}) {
  const { t } = useI18n();
  const slackUrl = useDmTalk(agentId).data?.pages[0]?.in_slack?.url;
  // On a phone the line on top says whose it is, and stays.
  const mine = usePhonePlaces() === null;
  return (
    <span className="flex min-h-5 min-w-0 flex-wrap items-center gap-x-4 text-description text-muted-foreground">
      <span className="min-w-0 wrap-anywhere empty:hidden">{about}</span>
      {mine ? <OnlyMe /> : null}
      {slackUrl === undefined ? null : (
        <Link
          href={slackUrl}
          target="_blank"
          newTabLabel={t("dm.newTab")}
          className={cn(
            TOUCH_CLASS,
            "inline-flex items-center gap-2 whitespace-nowrap text-muted-foreground",
          )}
        >
          <SlackMark />
          {t("dm.slackLink")}
        </Link>
      )}
    </span>
  );
}

function OnlyMe() {
  const { t } = useI18n();
  return (
    <span className="inline-flex flex-none items-center gap-1 whitespace-nowrap">
      <Lock aria-hidden="true" strokeWidth={1.5} className="size-3.5" />
      {t("dm.talk.mine")}
    </span>
  );
}

/** The same under the name on a phone's line on top, after how the agent stands. */
export function UnderPhoneName({ children }: { readonly children: ReactNode }) {
  const place = usePhonePlaces()?.under;
  return place
    ? createPortal(
        <>
          {children}
          <OnlyMe />
        </>,
        place,
      )
    : null;
}

/** The way to the threads where they have no column. */
export function TalkThreads({ agentId }: { readonly agentId: string }) {
  const { rows } = useThreadRows(agentId);
  return (
    <ThreadsButton
      waiting={rows.filter(({ group }) => group === "waiting").length}
      renderLink={(link) => (
        <RouterLink
          to="/dm/$agentId"
          params={{ agentId }}
          search={{ threads: true }}
          {...link}
        />
      )}
    />
  );
}

/**
 * The ⋯ of the talk's title line: for what was written in the talk itself,
 * which leaves a line where it was. Its threads have their own.
 */
export function TalkMenu({ agentId }: { readonly agentId: string }) {
  const topicId = useDmTalk(agentId).data?.pages[0]?.topic_id;
  return topicId ? (
    <ConversationMenu key={topicId} agentId={agentId} conversation={topicId} />
  ) : null;
}

function Talk({
  agent,
  openThread,
  head,
  sought,
  onSought,
  first,
}: {
  readonly agent: TalkAgent;
  readonly first: ReactNode;
  readonly openThread: string | null;
  readonly head: ReactNode;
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
      sought={sought}
      onSought={onSought}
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
