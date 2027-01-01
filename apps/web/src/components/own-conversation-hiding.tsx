import { queryOptions, useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
  ConversationHidingResponse,
  DmHiddenTopic,
  HiddenConversationView,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import type { SessionHostMenu } from "@werft-ai/react/blocks";
import { shortSessionId } from "@werft-ai/react/components";
import {
  Button,
  Code,
  CopyButton,
  cn,
  formatTableDateTime,
  Page,
  PageBreadcrumb,
  PageBreadcrumbLink,
  RefusalNote,
  RowMenuItem,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
import { useI18n } from "../i18n/i18n.tsx";
import {
  hiddenConversationsKey,
  hiddenRefusalKey,
  useRereadHidden,
} from "./hidden-conversation.tsx";
import { useNotify } from "./toast.tsx";

/** In place of a conversation that is deleted, or on its way to be. */
const DELETION = {
  deleting: {
    title: "hiddenConversations.gone.deletingTitle",
    body: "hiddenConversations.gone.deletingBody",
    topic: "hiddenConversations.gone.deletingTopic",
  },
  deleted: {
    title: "hiddenConversations.gone.deletedTitle",
    body: "hiddenConversations.gone.deletedBody",
    topic: "hiddenConversations.gone.deletedTopic",
  },
} as const;

/** What the caller may do to one conversation, and whether it is hidden. */
const hidingQuery = (client: ApiClient, conversationId: string) =>
  queryOptions({
    queryKey: [...hiddenConversationsKey(client), "told", conversationId],
    queryFn: async () =>
      (await unwrap(
        client.GET("/v1/conversation-hiding", {
          params: { query: { conversation_id: conversationId } },
        }),
      )) as ConversationHidingResponse,
    retry: false,
  });

/**
 * Hides a conversation and goes where it is brought back: it is out of sight
 * at once, so nothing is asked first. One whose deletion was booked meanwhile
 * is shown as that.
 */
export function useHide(onError: (error: ApiError) => void) {
  const { client } = useWerft();
  const navigate = useNavigate();
  const reread = useRereadHidden();
  return useMutation<
    HiddenConversationView,
    ApiError,
    { conversation: string; justification?: string }
  >({
    mutationFn: async (body) =>
      (await unwrap(
        client.POST("/v1/workspace/hidden-conversations", { body }),
      )) as HiddenConversationView,
    onSuccess: async ({ id, state }) => {
      await (state === "delete_scheduled"
        ? navigate({ to: "/sessions/hidden/$id", params: { id } })
        : navigate({
            to: "/sessions/hidden",
            state: (previous) => ({
              ...previous,
              hiddenConversations: { hid: id },
            }),
          }));
      void reread();
    },
    onError,
  });
}

/** What the viewer may do to a conversation they have open. */
function useConversationActs(conversationId: string) {
  const { t } = useI18n();
  const { client } = useWerft();
  const navigate = useNavigate();
  const notify = useNotify();
  const reread = useRereadHidden();
  const told = useQuery(hidingQuery(client, conversationId)).data;
  const hide = useHide((error) => {
    notify(t(hiddenRefusalKey(error)), { tone: "error" });
    void reread();
  });
  return {
    hide: told?.may_hide
      ? () => {
          if (!hide.isPending) hide.mutate({ conversation: conversationId });
        }
      : undefined,
    remove: told?.may_delete
      ? () =>
          void navigate({
            to: "/sessions/hidden/new",
            search: { conversation: conversationId },
          })
      : undefined,
  };
}

/** Hiding and deleting on the ⋯ menu of a session's head, for whoever may. */
export function useSessionHideMenu(sessionId: string): SessionHostMenu {
  const { t } = useI18n();
  const { hide, remove } = useConversationActs(sessionId);
  const item = (label: string, act: () => void, close: () => void) => (
    <RowMenuItem
      onSelect={() => {
        close();
        act();
      }}
    >
      {label}
    </RowMenuItem>
  );
  return {
    items: hide
      ? (close) => item(t("hiddenConversations.hide"), hide, close)
      : undefined,
    adminItems: remove
      ? (close) => item(t("hiddenConversations.delete"), remove, close)
      : undefined,
  };
}

/**
 * Copies the address of a person's own 1:1, or of a thread in it, which an
 * owner who sees neither finds it by.
 */
export function CopyTopicLink({
  agentId,
  topicId,
  className = "text-caption",
}: {
  readonly agentId: string;
  readonly topicId: string;
  readonly className?: string;
}) {
  const { t } = useI18n();
  const [failed, setFailed] = useState(false);
  return (
    <>
      <CopyButton
        variant="link"
        size="sm"
        className={cn("h-auto p-0", className)}
        icon="none"
        label={t("hiddenConversations.copyLink")}
        copiedLabel={t("agent.card.copied")}
        value={`${window.location.origin}/dm/${agentId}?topic=${topicId}`}
        onResult={(copied) => setFailed(!copied)}
      />
      {failed ? (
        <RefusalNote>{t("hiddenConversations.copyLinkFailed")}</RefusalNote>
      ) : null}
    </>
  );
}

/** The same on the line a DM topic begins with, and its link. */
export function TopicActs({
  agentId,
  topicId,
}: {
  readonly agentId: string;
  readonly topicId: string;
}) {
  const { t } = useI18n();
  const { hide, remove } = useConversationActs(topicId);
  const link = (label: string, act: () => void) => (
    <Button
      type="button"
      variant="link"
      size="sm"
      className="h-auto p-0 text-caption"
      onClick={act}
    >
      {label}
    </Button>
  );
  return (
    <span className="inline-flex gap-3">
      <CopyTopicLink agentId={agentId} topicId={topicId} />
      {hide ? link(t("hiddenConversations.hide"), hide) : null}
      {remove ? link(t("hiddenConversations.delete"), remove) : null}
    </span>
  );
}

const RESTORED_BY = {
  person: "hiddenConversations.gone.person",
  owner: "hiddenConversations.gone.owner",
  primary_owner: "hiddenConversations.gone.primaryOwner",
} as const;

/** In place of a hidden session, for whoever could see it. */
export function HiddenSession({
  sessionId,
  notFound,
}: {
  readonly sessionId: string;
  /** Drawn when the API no longer says it is hidden. */
  readonly notFound: ReactNode;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const read = useQuery(hidingQuery(client, sessionId));
  const hidden = read.data?.hidden;
  if (!hidden) return read.isPending ? null : notFound;
  const { id, restored_by, deletion, delete_after: booked } = hidden;
  const more = [
    booked
      ? t(
          hidden.returns_when_cancelled
            ? "hiddenConversations.bookedOwnerReturns"
            : "hiddenConversations.bookedOwner",
        )
      : deletion || restored_by === "you"
        ? ""
        : t(RESTORED_BY[restored_by]),
    hidden.in_slack ? t("hiddenConversations.gone.slack") : "",
  ].filter(Boolean);
  return (
    <Page
      title={t(
        deletion
          ? DELETION[deletion].title
          : booked
            ? "hiddenConversations.gone.bookedTitle"
            : "hiddenConversations.gone.title",
      )}
      // The shell's own trail goes with a session it cannot read.
      breadcrumb={
        <PageBreadcrumb label={t("shell.breadcrumb")}>
          <PageBreadcrumbLink asChild>
            <Link to="/my-sessions">{t("menu.mySessions")}</Link>
          </PageBreadcrumbLink>
        </PageBreadcrumb>
      }
    >
      <div className="flex flex-col items-start gap-4">
        <div className="flex flex-col gap-1">
          <Text>
            {deletion
              ? t(DELETION[deletion].body)
              : booked
                ? t("hiddenConversations.booked", {
                    at: formatTableDateTime(booked, locale, {
                      now: Date.now(),
                    }),
                  })
                : t("hiddenConversations.gone.body")}
          </Text>
          {more.length > 0 ? <Text variant="sub">{more.join(" ")}</Text> : null}
        </div>
        {deletion ? null : (
          <Code title={sessionId}>{shortSessionId(sessionId)}</Code>
        )}
        <Button asChild variant="outline" className="mt-2">
          {id && !deletion ? (
            <Link to="/sessions/hidden/$id" params={{ id }}>
              {t("hiddenConversations.gone.open")}
            </Link>
          ) : (
            <Link to="/my-sessions">{t("menu.mySessions")}</Link>
          )}
        </Button>
      </div>
    </Page>
  );
}

/** Where a hidden topic was in the person's own DM, who brings it back. */
export function HiddenTopicText({
  agentId,
  topicId,
  deletion,
  in_slack,
}: Pick<DmHiddenTopic, "deletion" | "in_slack"> & {
  readonly agentId: string;
  readonly topicId: string;
}) {
  const { t } = useI18n();
  return (
    <Text as="span" variant="meta">
      {t(
        deletion ? DELETION[deletion].topic : "hiddenConversations.gone.topic",
      )}
      {in_slack ? ` ${t("hiddenConversations.gone.slack")}` : null}
      {deletion ? null : (
        <>
          {" "}
          <TextLink asChild underline="always">
            <Link to="/sessions/hidden">
              {t("hiddenConversations.gone.open")}
            </Link>
          </TextLink>{" "}
          <CopyTopicLink
            agentId={agentId}
            topicId={topicId}
            // A link within the line, as the one before it.
            className="ms-1 align-baseline text-[length:inherit] leading-[inherit] underline"
          />
        </>
      )}
    </Text>
  );
}

/** In place of one topic of a DM: hidden, or not there at all. */
export function MissingTopic({
  agentId,
  topicId,
  notFound,
}: {
  readonly agentId: string;
  readonly topicId: string;
  readonly notFound: ReactNode;
}) {
  const { client } = useWerft();
  const read = useQuery(hidingQuery(client, topicId));
  const hidden = read.data?.hidden;
  if (hidden)
    return (
      <HiddenTopicText
        agentId={agentId}
        topicId={topicId}
        deletion={hidden.deletion}
        in_slack={hidden.in_slack}
      />
    );
  return read.isPending ? null : notFound;
}
