import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
  ConversationHidingResponse,
  DmHiddenTopic,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { shortSessionId } from "@werft-ai/react/components";
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
  Code,
  ConfirmDialog,
  Field,
  FieldLabel,
  formatTableDateTime,
  Page,
  PageBreadcrumb,
  PageBreadcrumbLink,
  RadioGroup,
  RadioGroupItem,
  RefusalNote,
  RowMenu,
  RowMenuItem,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useId, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import { errorKey, useI18n } from "../i18n/i18n.tsx";
import {
  HIDE_REASONS,
  type HideReason,
  hasMoved,
  reasonText,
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

/** What the caller is told about hiding one conversation of theirs. */
const ownHidingQuery = (client: ApiClient, conversationId: string) =>
  queryOptions({
    queryKey: scopedKey(client, "own-conversation-hiding", conversationId),
    queryFn: async () =>
      (await unwrap(
        client.GET("/v1/conversation-hiding", {
          params: { query: { conversation_id: conversationId } },
        }),
      )) as ConversationHidingResponse,
    retry: false,
  });

const useOwnHiding = (conversationId: string) =>
  useQuery(ownHidingQuery(useWerft().client, conversationId)).data;

function useAt() {
  const { locale } = useI18n();
  return (iso: string) => formatTableDateTime(iso, locale, { now: Date.now() });
}

/**
 * Sends or calls off a request, then reads again what the caller is told.
 * `noted` says a refusal itself, where the button is still there after it.
 */
function useOwnHidingChange<V>(
  conversationId: string,
  said: "hiddenConversations.ask.toast" | "hiddenConversations.ask.undone",
  change: (client: ApiClient, input: V) => Promise<unknown>,
  noted = false,
) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const notify = useNotify();
  return useMutation<unknown, ApiError, V>({
    mutationFn: (input) => change(client, input),
    onSuccess: () => notify(t(said)),
    onError: (error) => {
      if (hasMoved(error))
        notify(t("hiddenConversations.ask.moved"), { tone: "error" });
      else if (!noted) notify(t(errorKey(error.code)), { tone: "error" });
    },
    onSettled: () =>
      cache.invalidateQueries({
        queryKey: ownHidingQuery(client, conversationId).queryKey,
      }),
  });
}

function AskDialog({
  conversationId,
  onClose,
}: {
  readonly conversationId: string;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [reason, setReason] = useState<HideReason | "none">("none");
  const ask = useOwnHidingChange<HideReason | null>(
    conversationId,
    "hiddenConversations.ask.toast",
    (client, picked) =>
      unwrap(
        client.POST("/v1/conversation-hide-requests", {
          body: { conversation_id: conversationId, reason: picked },
        }),
      ),
  );
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open && !ask.isPending) onClose();
      }}
      title={t("hiddenConversations.ask.title")}
      consequence={
        <span className="flex flex-col gap-2">
          <span>{t("hiddenConversations.ask.seen")}</span>
          <span>{t("hiddenConversations.ask.then")}</span>
          <span>{t("hiddenConversations.ask.slack")}</span>
        </span>
      }
      confirmLabel={t("hiddenConversations.ask.ok")}
      cancelLabel={t("common.cancel")}
      busy={ask.isPending}
      onConfirm={() =>
        ask.mutate(reason === "none" ? null : reason, { onSettled: onClose })
      }
    >
      <div className="flex flex-col gap-1">
        <Text weight="medium" id={id}>
          {t("hiddenConversations.ask.reason")}
        </Text>
        <RadioGroup
          value={reason}
          onValueChange={(next) => setReason(next as HideReason | "none")}
          aria-labelledby={id}
          className="flex flex-col gap-0"
        >
          {(["none", ...HIDE_REASONS] as const).map((one) => (
            <Field key={one} orientation="horizontal" className="min-h-8">
              <RadioGroupItem id={`${id}-${one}`} value={one} />
              <FieldLabel htmlFor={`${id}-${one}`} className="font-normal">
                {one === "none"
                  ? t("hiddenConversations.ask.noReason")
                  : reasonText(t, one)}
              </FieldLabel>
            </Field>
          ))}
        </RadioGroup>
      </div>
    </ConfirmDialog>
  );
}

function UndoRequest({
  conversationId,
  requestId,
  inline = false,
}: {
  readonly conversationId: string;
  readonly requestId: string;
  readonly inline?: boolean;
}) {
  const { t } = useI18n();
  const undo = useOwnHidingChange<void>(
    conversationId,
    "hiddenConversations.ask.undone",
    (client) =>
      unwrap(
        client.DELETE("/v1/conversation-hide-requests/{id}", {
          params: { path: { id: requestId } },
        }),
      ),
    true,
  );
  return (
    <>
      <Button
        type="button"
        {...(inline ? INLINE : ({ variant: "outline", size: "sm" } as const))}
        aria-busy={undo.isPending || undefined}
        onClick={() => {
          if (!undo.isPending) undo.mutate();
        }}
      >
        {t("hiddenConversations.ask.undo")}
      </Button>
      {undo.error && !hasMoved(undo.error) ? (
        <RefusalNote>{t(errorKey(undo.error.code))}</RefusalNote>
      ) : null}
    </>
  );
}

/** A button that reads as a link of the line it is in. */
const INLINE = {
  variant: "link",
  size: "sm",
  className: "h-auto p-0 text-caption",
} as const;

/**
 * The ⋯ menu at the end of a session's head. It is not drawn while nothing in
 * it is the viewer's to do.
 */
export function SessionMenu({ sessionId }: { readonly sessionId: string }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const hides = useHasPermission("conversation.hide");
  const told = useOwnHiding(sessionId);
  const [asking, setAsking] = useState(false);
  const asks = !hides && told?.may_request === true && told.request === null;
  return (
    <>
      {hides || asks ? (
        <RowMenu label={t("hiddenConversations.menu")}>
          {(close) =>
            hides ? (
              <RowMenuItem
                onSelect={() => {
                  close();
                  void navigate({
                    to: "/sessions/hidden/new",
                    search: { conversation: sessionId },
                  });
                }}
              >
                {t("hiddenConversations.hide")}
              </RowMenuItem>
            ) : (
              <RowMenuItem
                onSelect={() => {
                  // The dialog gives the focus back to the menu's button.
                  close()?.focus();
                  setAsking(true);
                }}
              >
                {t("hiddenConversations.ask")}
              </RowMenuItem>
            )
          }
        </RowMenu>
      ) : null}
      {asking ? (
        <AskDialog
          conversationId={sessionId}
          onClose={() => setAsking(false)}
        />
      ) : null}
    </>
  );
}

/** Under a session's head while the viewer's request waits. */
export function SessionHideRequest({
  sessionId,
}: {
  readonly sessionId: string;
}) {
  const { t } = useI18n();
  const at = useAt();
  const request = useOwnHiding(sessionId)?.request;
  if (!request) return null;
  return (
    <Alert>
      <AlertTitle>
        {t("hiddenConversations.ask.sent", { at: at(request.requested_at) })}
      </AlertTitle>
      <AlertDescription>{t("hiddenConversations.ask.wait")}</AlertDescription>
      <AlertActions>
        <UndoRequest conversationId={sessionId} requestId={request.id} />
      </AlertActions>
    </Alert>
  );
}

/** In place of a session an owner hid, for whoever could see it. */
export function HiddenSession({
  sessionId,
  notFound,
}: {
  readonly sessionId: string;
  /** Drawn when the API no longer says it is hidden. */
  readonly notFound: ReactNode;
}) {
  const { t } = useI18n();
  const at = useAt();
  const { client } = useWerft();
  const read = useQuery(ownHidingQuery(client, sessionId));
  const hidden = read.data?.hidden;
  if (!hidden) return read.isPending ? null : notFound;
  const { requested_at: asked, restored_by, deletion } = hidden;
  const more = [
    (asked || deletion) && hidden.in_slack
      ? t("hiddenConversations.gone.mineSlack")
      : "",
    deletion
      ? ""
      : t(
          restored_by === "owner"
            ? "hiddenConversations.gone.askAdmin"
            : "hiddenConversations.gone.askOwner",
        ),
  ].filter(Boolean);
  return (
    <Page
      title={t(
        deletion
          ? DELETION[deletion].title
          : asked
            ? "hiddenConversations.gone.mineTitle"
            : "hiddenConversations.gone.title",
      )}
      // The shell's own trail goes with a session it cannot read.
      breadcrumb={
        <PageBreadcrumb label={t("shell.breadcrumb")}>
          <PageBreadcrumbLink asChild>
            <Link to="/my-sessions">{t("shell.mySessions")}</Link>
          </PageBreadcrumbLink>
        </PageBreadcrumb>
      }
    >
      <div className="flex flex-col items-start gap-4">
        <div className="flex flex-col gap-1">
          <Text>
            {deletion
              ? t(DELETION[deletion].body)
              : asked
                ? t("hiddenConversations.gone.mineBody", {
                    asked: at(asked),
                    hidden: at(hidden.hidden_at),
                  })
                : t("hiddenConversations.gone.body")}
          </Text>
          {more.length > 0 ? <Text variant="sub">{more.join(" ")}</Text> : null}
        </div>
        {deletion ? null : (
          <Code title={sessionId}>{shortSessionId(sessionId)}</Code>
        )}
        <Button asChild variant="outline" className="mt-2">
          <Link to="/my-sessions">{t("shell.mySessions")}</Link>
        </Button>
      </div>
    </Page>
  );
}

/** On the line a DM topic begins with: asking to hide it, or what was asked. */
export function TopicHideRequest({ topicId }: { readonly topicId: string }) {
  const { t } = useI18n();
  const at = useAt();
  const told = useOwnHiding(topicId);
  const [asking, setAsking] = useState(false);
  const request = told?.request;
  if (request)
    return (
      <span>
        {t("hiddenConversations.ask.sent", { at: at(request.requested_at) })}
        {" · "}
        <UndoRequest conversationId={topicId} requestId={request.id} inline />
      </span>
    );
  if (!told?.may_request) return null;
  return (
    <span>
      <Button type="button" {...INLINE} onClick={() => setAsking(true)}>
        {t("hiddenConversations.ask")}
      </Button>
      {asking ? (
        <AskDialog conversationId={topicId} onClose={() => setAsking(false)} />
      ) : null}
    </span>
  );
}

/** Where a topic an owner hid was in a DM. */
export function HiddenTopicText({
  hidden_at,
  requested_at,
  deletion,
  in_slack,
}: Pick<
  DmHiddenTopic,
  "hidden_at" | "requested_at" | "deletion" | "in_slack"
>) {
  const { t } = useI18n();
  const at = useAt();
  return (
    <Text as="span" variant="meta">
      {deletion
        ? t(DELETION[deletion].topic)
        : requested_at
          ? t("hiddenConversations.gone.mineTopic", { at: at(hidden_at) })
          : t("hiddenConversations.gone.topic")}
      {(deletion || requested_at) && in_slack
        ? ` ${t("hiddenConversations.gone.mineSlack")}`
        : null}
    </Text>
  );
}

/** In place of one topic of a DM: hidden, or not there at all. */
export function MissingTopic({
  topicId,
  notFound,
}: {
  readonly topicId: string;
  readonly notFound: ReactNode;
}) {
  const { client } = useWerft();
  const read = useQuery(ownHidingQuery(client, topicId));
  const hidden = read.data?.hidden;
  if (hidden) return <HiddenTopicText {...hidden} />;
  return read.isPending ? null : notFound;
}
