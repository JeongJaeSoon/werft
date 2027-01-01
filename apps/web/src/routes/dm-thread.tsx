import { useQueries, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink, useNavigate } from "@tanstack/react-router";
import type {
  DmThread,
  SessionDetail as SessionDetailData,
} from "@werft-ai/contracts";
import { pendingRequestsQuery } from "@werft-ai/core";
import { useAnswering, useSessionControl, useWerft } from "@werft-ai/react";
import {
  PendingAnswers,
  type RenderTalkLink,
  SessionDetail,
  SharedRequests,
  ThreadLine,
  ThreadsHead,
  useRequestView,
} from "@werft-ai/react/blocks";
import { ReadAgentProvider } from "@werft-ai/react/components";
import {
  Button,
  Link,
  PhoneHeaderButton,
  RefusalNote,
  Skeleton,
  Text,
} from "@werft-ai/ui";
import { Lock, PanelRight } from "lucide-react";
import { type ReactNode, useId } from "react";
import { createPortal } from "react-dom";
import { ConversationMenu } from "../components/conversation-menu.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { usePhoneHeaderSlot } from "../components/phone-header-slot.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { dmOn, rolloutOn, threadTitle } from "./dm-state.ts";
import {
  type TalkAgent,
  talkChanged,
  useDmTalk,
  useDmThreads,
  useOpenThread,
} from "./dm-talk-data.ts";
import {
  DmConversation,
  MissingThread,
  ThreadComposer,
  TopicLead,
} from "./dm-topic.tsx";
import { AdminStopNotice } from "./session-admin-stop.tsx";
import {
  sessionRefusal,
  useSessionChatProps,
} from "./session-detail-screen.tsx";
import { SessionTaskNotice } from "./session-task.tsx";
import { useUnavailable } from "./sessions.tsx";

/** One thread of the reader's own talk, open beside it. */
export function OpenThread({
  agent,
  topicId,
  fromList,
  onSee,
}: {
  readonly agent: TalkAgent;
  readonly topicId: string;
  readonly fromList: boolean;
  /** Goes to a message of the talk. */
  readonly onSee: (messageId: string) => void;
}) {
  const { t } = useI18n();
  const agentId = agent.id;
  const { thread, alone } = useOpenThread(agentId, topicId);
  const phoneHeaderSlot = usePhoneHeaderSlot();
  const navigate = useNavigate();
  const back: RenderTalkLink = (link) => (
    <RouterLink
      to="/dm/$agentId"
      params={{ agentId }}
      search={fromList ? { threads: true } : {}}
      activeOptions={{ includeSearch: true, exact: true }}
      {...link}
    />
  );
  if (!thread)
    return (
      <>
        <ThreadsHead thread={{ fromList }} renderBack={back} />
        <div className="py-4">
          {thread === null ? (
            <MissingThread agentId={agentId} topicId={topicId} />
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
  const { session } = thread;
  const details = session
    ? ({
        to: "/sessions/$id",
        params: { id: session.id },
        search: { tab: "activity" },
      } as const)
    : null;
  const menu = (
    <ConversationMenu
      agentId={agentId}
      conversation={topicId}
      leave={() =>
        navigate({
          to: "/dm/$agentId",
          params: { agentId },
          search: fromList ? { threads: true } : {},
        })
      }
    />
  );
  return (
    <>
      <ThreadsHead
        thread={{
          title: threadTitle(t, thread),
          line: <ThreadPlace thread={thread} />,
          actions: phoneHeaderSlot ? null : (
            <>
              {details ? (
                <Button asChild variant="outline" size="sm">
                  <RouterLink
                    {...details}
                    aria-label={t("dm.talk.session")}
                    title={t("dm.talk.session")}
                  >
                    {t("dm.talk.details")}
                  </RouterLink>
                </Button>
              ) : null}
              {menu}
            </>
          ),
          fromList,
        }}
        renderBack={back}
      />
      {phoneHeaderSlot
        ? createPortal(
            <>
              {details ? (
                <PhoneHeaderButton
                  asChild
                  aria-label={t("dm.talk.session")}
                  title={t("dm.talk.session")}
                >
                  <RouterLink {...details}>
                    <PanelRight aria-hidden="true" />
                  </RouterLink>
                </PhoneHeaderButton>
              ) : null}
              {menu}
            </>,
            phoneHeaderSlot,
          )
        : null}
      {session ? (
        <ReadAgentProvider value={agent}>
          <ThreadWork
            key={session.id}
            agent={agent}
            thread={thread}
            sessionId={session.id}
            onSee={onSee}
          />
        </ReadAgentProvider>
      ) : (
        <DmConversation agent={agent} topicId={topicId} />
      )}
    </>
  );
}

/** The thread's work: its session's own chat. */
function ThreadWork({
  agent,
  thread,
  sessionId,
  onSee,
}: {
  readonly agent: TalkAgent;
  readonly thread: DmThread;
  readonly sessionId: string;
  readonly onSee: (messageId: string) => void;
}) {
  const { t } = useI18n();
  // The page says over both what holds the agent itself.
  const { chat, stop } = useSessionChatProps(sessionId);
  const standing = useDmTalk(agent.id).data?.pages[0];
  const from = new Map(
    thread.from_talk.map((one) => [one.turn_id as string, one]),
  );
  return (
    <SessionDetail
      {...chat}
      loading={<Skeleton lines={4} label={t("status.loading.title")} />}
      notice={(session) =>
        session ? (
          <>
            {stop.notice}
            {stop.dialog}
            <AdminStopNotice session={session} />
            <SessionTaskNotice session={session} />
          </>
        ) : null
      }
      thread={{
        talk: {
          // What began the thread is plain from its place; the rest is told.
          passed: new Map([...from].filter(([turnId]) => turnId !== "1")),
          undoing: new Set(
            thread.from_talk.flatMap(({ undo_turn_id }) => undo_turn_id ?? []),
          ),
          onSee: (turnId) => {
            const message = from.get(turnId)?.message_id;
            if (message !== undefined) onSee(message);
          },
        },
        lead: <TopicLead agent={agent} topicId={thread.id} />,
        foot: standing ? (
          <ThreadComposer
            agent={agent}
            topicId={thread.id}
            off={!dmOn(standing)}
            notOn={!rolloutOn(standing)}
          />
        ) : null,
      }}
    />
  );
}

/** Who sees the thread, and the way to it in Slack. */
function ThreadPlace({ thread }: { readonly thread: DmThread }) {
  const { t } = useI18n();
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1">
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

/** A thread's way to it, over the talk's composer. */
function LineOf({
  agentId,
  thread,
}: {
  readonly agentId: string;
  readonly thread: DmThread;
}) {
  const { t } = useI18n();
  return (
    <ThreadLine
      title={threadTitle(t, thread)}
      renderLink={(link) => (
        <RouterLink
          to="/dm/$agentId"
          params={{ agentId }}
          search={{ topic: thread.id }}
          {...link}
        />
      )}
    />
  );
}

/** Work a thread left running behind its answer, and the way to stop it. */
function ThreadBackground({
  agentId,
  thread,
  sessionId,
  work,
}: {
  readonly agentId: string;
  readonly thread: DmThread;
  readonly sessionId: string;
  readonly work: NonNullable<SessionDetailData["background_work"]>;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const control = useSessionControl(sessionId);
  const unavailable = useUnavailable();
  const lineId = useId();
  const stopping = work.stopping || control.isPending;
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-card bg-secondary px-3 py-2">
      <div id={lineId} className="flex min-w-0 flex-1 flex-col">
        <LineOf agentId={agentId} thread={thread} />
        <Text variant="sub" role="status">
          {t(
            stopping
              ? "session.background.stopping"
              : "session.background.running",
          )}
        </Text>
      </div>
      {unavailable?.control ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={stopping}
          aria-describedby={lineId}
          onClick={() =>
            control.mutate(
              { action: "interrupt", body: { target_turn_id: work.turn_id } },
              {
                onSettled: () => void talkChanged(queryClient, client, agentId),
              },
            )
          }
        >
          {t("session.control.interrupt")}
        </Button>
      )}
      {control.error ? (
        <div className="basis-full">
          <RefusalNote>{sessionRefusal(t, control.error)}</RefusalNote>
        </div>
      ) : null}
    </li>
  );
}

/** Of every thread but the open one, whose own composer stops its work. */
export function ThreadsInBackground({
  agentId,
  openThread,
}: {
  readonly agentId: string;
  readonly openThread: string | null;
}): ReactNode {
  const lines = (useDmThreads(agentId).data?.pages ?? [])
    .flatMap((page) => page.items)
    .flatMap((thread) =>
      thread.session?.state === "background" &&
      thread.session.background_work &&
      thread.id !== openThread
        ? [
            <ThreadBackground
              key={thread.id}
              agentId={agentId}
              thread={thread}
              sessionId={thread.session.id}
              work={thread.session.background_work}
            />,
          ]
        : [],
    );
  return lines.length === 0 ? null : (
    <ul className="mb-2 flex max-h-40 list-none flex-col gap-1 overflow-y-auto p-0">
      {lines}
    </ul>
  );
}

/**
 * What the threads ask the reader for, each with its thread, in one card to
 * stand on the talk's composer; the open thread asks over its own.
 */
export function useThreadRequests(
  agentId: string,
  openThread: string | null,
): { readonly over: ReactNode; readonly asked: boolean } {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const unavailable = useUnavailable();
  const answering = useAnswering();
  const waiting = (useDmThreads(agentId).data?.pages ?? [])
    .flatMap((page) => page.items)
    .flatMap((thread) =>
      thread.session &&
      thread.id !== openThread &&
      // An answered request stays in sight until its answer settles.
      (thread.group === "waiting" || answering.has(thread.session.id))
        ? [{ thread, session: thread.session }]
        : [],
    );
  const reads = useQueries({
    queries: waiting.map(({ session }) =>
      pendingRequestsQuery(client, session.id),
    ),
  });
  const asking = waiting.flatMap((one, at) => {
    const read = reads[at]?.data;
    return read ? [{ ...one, read }] : [];
  });
  // The one that has waited longest first, whichever thread it is in.
  const view = useRequestView(
    asking
      .flatMap(({ read }) => read.items)
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
      .map(({ request_id }) => request_id),
  );
  return {
    asked: view.id !== undefined,
    over:
      asking.length === 0 ? null : (
        <SharedRequests view={view}>
          {asking.map(({ thread, session, read }) => (
            <PendingAnswers
              key={session.id}
              layout="composer"
              among={view}
              sessionId={session.id}
              items={read.items}
              answerable={read.answerable}
              status={session.status}
              continueIn={thread.slack_thread ? "thread" : "session"}
              showEmpty={false}
              unavailable={unavailable}
              refusal={(error) => sessionRefusal(t, error)}
              onAnswered={() => void talkChanged(queryClient, client, agentId)}
              subject={<LineOf agentId={agentId} thread={thread} />}
            />
          ))}
        </SharedRequests>
      ),
  };
}
