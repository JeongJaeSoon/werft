import { Link as RouterLink, useNavigate } from "@tanstack/react-router";
import {
  type RenderTalkLink,
  TalkLayout,
  ThreadsButton,
  ThreadsHead,
} from "@werft-ai/react/blocks";
import {
  Button,
  EmptyState,
  Link,
  RowMenuLink,
  Skeleton,
  SlackMark,
  TALK_BESIDE_QUERY,
  useMediaQuery,
  usePhonePlaces,
} from "@werft-ai/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  ConversationMenu,
  type MenuPart,
} from "../components/conversation-menu.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { topicLink } from "../components/own-conversation-hiding.tsx";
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
  useDmThreadsAtBox,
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
  bar,
  first,
  beside: tabs = false,
}: {
  readonly agent: TalkAgent;
  /** `TalkHead`, over the talk and its threads. */
  readonly bar: ReactNode;
  /** Stands in the talk until something is said in it. */
  readonly first?: ReactNode;
  /** The team's talk is a tab away. */
  readonly beside?: boolean;
  readonly openThread: string | null;
  /** The list covers the talk where there is no room for both. */
  readonly listOpen: boolean;
}) {
  const agentId = agent.id;
  // The link of the talk itself opens no thread beside it.
  const talkId = useDmTalk(agentId).data?.pages[0]?.topic_id;
  const openThread = named === talkId ? null : named;
  const navigate = useNavigate();
  const beside = useMediaQuery(TALK_BESIDE_QUERY, true);
  const sideOpen = openThread !== null || listOpen;
  const [sought, setSought] = useState<string | null>(null);
  useFocusBetween(openThread, listOpen);
  return (
    <TalkLayout
      bar={bar}
      sideOpen={sideOpen}
      side={
        openThread === null ? (
          <ThreadsColumn renderBack={toTalk(agentId)}>
            <DmThreadList agentId={agentId} />
          </ThreadsColumn>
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
        sought={sideOpen && !beside ? null : sought}
        onSought={() => setSought(null)}
        first={first}
        tabs={tabs}
      />
    </TalkLayout>
  );
}

/** The list of a talk's threads under its name, scrolling by itself. */
export function ThreadsColumn({
  renderBack,
  children,
}: {
  readonly renderBack: RenderTalkLink;
  readonly children: ReactNode;
}) {
  return (
    <>
      <ThreadsHead renderBack={renderBack} />
      {/* Room for what a row paints past its words. `basis-0`, not `flex-1`:
          the frame is as tall as this at least, and by a percentage it would
          be the whole list. */}
      <div className="-mx-2 min-h-0 grow basis-0 overflow-y-auto px-2 pt-2 [mask-image:linear-gradient(transparent,black_var(--werft-space-2))]">
        {children}
      </div>
    </>
  );
}

/**
 * What led to a thread or the list, and back, often goes as it is pressed.
 * Then the focus goes to the head of what opened, and on the way back to the
 * line that leads to the thread again.
 */
export function useFocusBetween(
  openThread: string | null,
  listOpen: boolean,
  /** What the address names a thread by. */
  by: "topic" | "session" = "topic",
) {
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
            `[data-slot=talk-layout] a[href*="${by}=${CSS.escape(left.openThread)}"]`,
          ).at(-1)
        : undefined;
    (
      line ??
      seen("[data-slot=talk-layout] > section h2")[0] ??
      seen("[data-slot=threads-button]")[0]
    )?.focus({ preventScroll: true });
  }, [openThread, listOpen, by]);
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

/** The way to the reader's own talk in Slack; on a phone its ⋯ menu has it. */
export function TalkInSlack({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const url = useDmTalk(agentId).data?.pages[0]?.in_slack?.url;
  return url === undefined ? null : (
    <Button asChild variant="ghost" size="icon-sm">
      <Link
        href={url}
        target="_blank"
        newTabLabel={t("dm.newTab")}
        title={t("dm.slackLink")}
      >
        <SlackMark />
        <span className="sr-only">{t("dm.slackLink")}</span>
      </Link>
    </Button>
  );
}

/** The way to the threads where they have no column. */
export function TalkThreads({ agentId }: { readonly agentId: string }) {
  const waiting = (useDmThreads(agentId).data?.pages ?? [])
    .flatMap((page) => page.items)
    .filter(({ group }) => group === "waiting").length;
  return (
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
  );
}

/**
 * The ⋯ of the talk's title line: for what was written in the talk itself,
 * which leaves a line where it was. Its threads have their own.
 */
export function TalkMenu({
  agentId,
  first,
}: {
  readonly agentId: string;
  readonly first?: MenuPart["item"];
}) {
  const { t } = useI18n();
  const phone = usePhonePlaces() !== null;
  const talk = useDmTalk(agentId).data?.pages[0];
  const topicId = talk?.topic_id ?? null;
  const slackUrl = phone ? talk?.in_slack?.url : undefined;
  return (
    <ConversationMenu
      conversation={topicId}
      link={topicId && topicLink(agentId, topicId)}
      first={
        first || slackUrl
          ? (close) => (
              <>
                {first?.(close)}
                {slackUrl ? (
                  <RowMenuLink
                    href={slackUrl}
                    newTabLabel={t("dm.newTab")}
                    onSelect={close}
                  >
                    {t("dm.slackLink")}
                  </RowMenuLink>
                ) : null}
              </>
            )
          : undefined
      }
    />
  );
}

function Talk({
  agent,
  openThread,
  sought,
  onSought,
  first,
  tabs,
}: {
  readonly agent: TalkAgent;
  readonly first: ReactNode;
  readonly tabs: boolean;
  readonly openThread: string | null;
  /** A message to bring into view. */
  readonly sought: string | null;
  readonly onSought: () => void;
}) {
  const { t } = useI18n();
  const agentId = agent.id;
  const read = useDmTalk(agentId);
  useTalkInStep(agentId);
  const threads = useDmThreadsAtBox(agentId, openThread);
  const requests = useThreadRequests(agentId, threads);
  // Pages come newest first; each page is oldest first.
  const items = [...(read.data?.pages ?? [])]
    .reverse()
    .flatMap((page) => page.items);
  const last = items.at(-1);
  const turn = last?.kind === "message" ? last.turns.at(-1) : undefined;

  const newest = read.data?.pages[0];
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
      sought={sought}
      onSought={onSought}
      foot={
        <DmComposer
          agent={agent}
          topicId={null}
          beside={tabs}
          over={
            <>
              <ThreadsInBackground agentId={agentId} threads={threads} />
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
