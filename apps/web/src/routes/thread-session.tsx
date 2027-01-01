import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink, useNavigate } from "@tanstack/react-router";
import { ApiError, unwrap } from "@werft-ai/client";
import type {
  ContinueSessionResponse,
  ThreadRefusal,
} from "@werft-ai/contracts";
import { useAttachments, useSession, useWerft } from "@werft-ai/react";
import {
  SessionDetail,
  type SessionDetailProps,
  ThreadLine,
} from "@werft-ai/react/blocks";
import {
  Composer,
  filesUnavailable,
  useAttaching,
} from "@werft-ai/react/components";
import { RefusalNote, Skeleton, Text } from "@werft-ai/ui";
import {
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useRef,
} from "react";
import { MESSAGE_MAX_BYTES } from "../auth/limits.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import { reasonKey } from "../components/refusal.ts";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { newSessionRefusal } from "./agent-detail/new-session.tsx";
import { type TalkAgent, talkChanged } from "./dm-talk-data.ts";
import { AdminStopNotice } from "./session-admin-stop.tsx";
import { useSessionChatProps } from "./session-detail-screen.tsx";
import { SessionTaskNotice } from "./session-task.tsx";
import {
  conversationsChanged,
  useSessionConversation,
} from "./team-talk-data.ts";

type Thread = NonNullable<SessionDetailProps["thread"]>;

// The server's limit is UTF-8 bytes, so a character count would not match.
const utf8 = new TextEncoder();

const NOT_GONE_ON: Record<Exclude<ThreadRefusal, "handed_work">, MessageKey> = {
  no_conversation: "dm.talk.ended.noConversation",
  slack_thread: "dm.talk.ended.slack",
  preview: "dm.talk.ended.preview",
};

/**
 * The work of a thread beside the conversation it was asked for in, with the
 * threads before and after it. Once it has ended, what is written goes on in
 * the next one.
 */
export function ThreadSession({
  agent,
  sessionId,
  team,
  talk,
  lead = null,
  closed = null,
}: {
  readonly agent: TalkAgent;
  readonly sessionId: string;
  /** In the talk of the agent's team, not the reader's own. */
  readonly team: boolean;
  readonly talk: Thread["talk"];
  readonly lead?: ReactNode;
  /** In the message box's place while the conversation takes nothing. */
  readonly closed?: ReactNode;
}) {
  const { t } = useI18n();
  // The page says over both what holds the agent itself.
  const { chat, stop } = useSessionChatProps(sessionId);
  const read = useSessionConversation(sessionId);
  const around = read.data;
  const before = around?.continues ?? null;
  const next = around?.continued_by ?? null;
  const kin = (label: MessageKey, id: string) => (
    <ThreadKin agentId={agent.id} team={team} label={label} sessionId={id} />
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
            <AdminStopNotice session={session} goesOnHere />
            <SessionTaskNotice session={session} />
          </>
        ) : null
      }
      thread={{
        talk,
        lead: (
          <>
            {before === null ? null : (
              <div className="mb-4 flex flex-col gap-1">
                {kin("dm.talk.ended.before", before.session_id)}
                {before.not_carried === "audience" ? (
                  <Text variant="meta">{t("dm.talk.ended.notCarried")}</Text>
                ) : null}
              </div>
            )}
            {lead}
          </>
        ),
        foot: (draft, onDraftChange) => (
          <>
            {next === null ? null : kin("dm.talk.ended.next", next)}
            {closed ??
              (around ? (
                <GoesOn
                  agent={agent}
                  team={team}
                  sessionId={sessionId}
                  goneOn={next !== null}
                  going={around.going_on}
                  draft={draft}
                  onDraftChange={onDraftChange}
                />
              ) : read.isError ? (
                <LoadFailure
                  error={read.error}
                  onRetry={() => void read.refetch()}
                />
              ) : null)}
          </>
        ),
      }}
    />
  );
}

/** The way to the thread this one goes on from, or to the one after it. */
function ThreadKin({
  agentId,
  team,
  label,
  sessionId,
}: {
  readonly agentId: string;
  readonly team: boolean;
  readonly label: MessageKey;
  readonly sessionId: string;
}) {
  const { t } = useI18n();
  const session = useSession(sessionId).data;
  if (session === undefined) return null;
  return (
    <div
      data-slot="thread-kin"
      className="flex min-w-0 items-center gap-2 text-description text-muted-foreground [&_a]:text-link"
    >
      <span className="flex-none">{t(label)}</span>
      <ThreadLine
        title={session.title ?? t("dm.talk.thread.noMessage")}
        renderLink={(link) => (
          <RouterLink
            to="/dm/$agentId"
            params={{ agentId }}
            search={threadSearch(team, sessionId)}
            {...link}
          />
        )}
      />
    </div>
  );
}

const threadSearch = (team: boolean, session: string) =>
  team ? ({ tab: "team", session } as const) : { session };

/** Writes on from an ended thread: the message opens the next one, or goes to it. */
function GoesOn({
  agent,
  team,
  sessionId,
  goneOn,
  going,
  draft,
  onDraftChange,
}: {
  readonly agent: TalkAgent;
  readonly team: boolean;
  readonly sessionId: string;
  /** The reader sees a thread that goes on from this one. */
  readonly goneOn: boolean;
  readonly going: {
    readonly refused: ThreadRefusal | null;
    readonly not_carried: "audience" | null;
  };
  readonly draft: string;
  readonly onDraftChange: Dispatch<SetStateAction<string>>;
}) {
  const { t, locale } = useI18n();
  const { client, messages } = useWerft();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const attachments = useAttachments(`session:${sessionId}`);
  const attaching = useAttaching(attachments);
  // An answer that never came may still have opened the thread: the same words
  // go out again under the same key.
  const attempt = useRef<{ readonly said: string; readonly key: string }>(null);
  const stopped = Boolean(agent.emergency_stop);
  const noBudget = Boolean(agent.awaiting_budget);
  const refusal = (error: unknown) => {
    if (filesUnavailable(error)) return messages["attach.lost"];
    if (!(error instanceof ApiError)) return t("error.UNKNOWN");
    const key = reasonKey(error, REFUSED);
    return key ? t(key) : newSessionRefusal(error, t, locale);
  };
  const sending = useMutation({
    mutationFn: async ({
      message,
      fileIds,
    }: {
      readonly message: string;
      readonly fileIds: readonly string[];
    }) => {
      const said = JSON.stringify([message, fileIds]);
      if (attempt.current?.said !== said)
        attempt.current = { said, key: crypto.randomUUID() };
      return (await unwrap(
        client.POST("/v1/sessions/{id}/continue", {
          params: {
            path: { id: sessionId },
            header: { "Idempotency-Key": attempt.current.key },
          },
          body: {
            message,
            ...(fileIds.length > 0 ? { file_ids: [...fileIds] } : {}),
          },
        }),
      )) as ContinueSessionResponse;
    },
    onSuccess: async (taken, { message, fileIds }) => {
      attachments.sent(fileIds);
      onDraftChange((now) => (now.trim() === message ? "" : now));
      void talkChanged(queryClient, client, agent.id);
      void queryClient.invalidateQueries(conversationsChanged(client));
      await navigate({
        to: "/dm/$agentId",
        params: { agentId: agent.id },
        search: threadSearch(team, taken.session_id),
      });
    },
    onError: (error, { fileIds }) => {
      if (filesUnavailable(error)) attachments.lost(fileIds);
    },
  });
  if (going.refused !== null && going.refused !== "handed_work")
    return (
      <Text variant="meta" data-slot="thread-stays" className="py-2">
        {t(NOT_GONE_ON[going.refused])}
      </Text>
    );
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Text variant="meta" data-slot="thread-goes-on">
        {t(goneOn ? "dm.talk.ended.goesOn" : "dm.talk.ended.opens")}
        {!goneOn && going.not_carried === "audience"
          ? ` ${t("dm.talk.ended.staysBehind")}`
          : null}
      </Text>
      <Composer
        disabled={stopped || noBudget}
        withheld={
          utf8.encode(draft).length > MESSAGE_MAX_BYTES
            ? t("agent.newSession.messageTooLong", {
                max: MESSAGE_MAX_BYTES / 1024,
              })
            : undefined
        }
        placeholder={t(
          goneOn ? "dm.talk.composer.goneOn" : "dm.talk.composer.ended",
        )}
        messages={{
          label: t("dm.composer.label"),
          send: t("dm.composer.send"),
          keys: t("dm.composer.hint"),
          queued: t("dm.composer.label"),
        }}
        value={draft}
        onValueChange={onDraftChange}
        onSend={(message, fileIds) =>
          sending.mutateAsync({ message, fileIds }).then(() => undefined)
        }
        attaching={attaching}
        pending={sending.isPending}
      />
      <RefusalNote>
        {sending.error === null ? null : refusal(sending.error)}
      </RefusalNote>
      {stopped || noBudget ? (
        <Text variant="meta">
          {t(stopped ? "dm.composer.stopped" : "budgetZero.composer")}
        </Text>
      ) : null}
    </div>
  );
}

const REFUSED: Readonly<Record<string, MessageKey>> = {
  ...NOT_GONE_ON,
  channel_stopped: "dm.talk.ended.channelStopped",
  talk_closed: "dm.talk.ended.noConversation",
  handed_work: "sessionCarry.refused.handed",
  source_deleted: "sessionCarry.refused.sourceDeleted",
  agent_deleted: "session.agentDeleted",
  terminated: "session.adminStop.refused",
};
