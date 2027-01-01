import { useMutation, useQuery } from "@tanstack/react-query";
import { Navigate } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  CONVERSATION_DELETE_AFTER_DAYS,
  ConversationDeleteReason,
  DeleteConversationRequest,
  HiddenConversationView,
  HidingConversationView,
  PreviewConversationHidingResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Code,
  ConfirmDialog,
  Fold,
  formatTableDateTime,
  RowList,
  SettingRow,
  Skeleton,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { Lock } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { docsSiteUrl } from "../docs-site.ts";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { installationConfigQuery } from "../routes/audit-export-status.tsx";
import { ConversationMemoryRow } from "./conversation-memory.tsx";
import {
  ConversationHead,
  type ConversationNames,
  counted,
  hiddenConversationsKey,
  hiddenRefusalKey,
  JustBooked,
  oneHiddenQuery,
  REFUSED,
  ReasonChoice,
  SessionLine,
  staysRows,
  useConversationNames,
  useHide,
  useRereadHidden,
  WrittenReason,
} from "./hidden-conversation.tsx";
import { LoadFailure } from "./load-failure.tsx";
import { useNotify } from "./toast.tsx";

const DELETE_REASONS = [
  "personal_data",
  "secret",
  "requested",
  "other",
] as const satisfies readonly ConversationDeleteReason[];

const DELETE_AFTER_DAYS: typeof CONVERSATION_DELETE_AFTER_DAYS = 7;

/** What a name leads to: one that is shown, or one hidden already. */
function useNamed(name: string) {
  const { client } = useWerft();
  const preview = useQuery<PreviewConversationHidingResponse, ApiError>({
    queryKey: [...hiddenConversationsKey(client), "preview", name],
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspace/conversation-hiding-preview", {
          params: { query: { conversation: name } },
        }),
      ) as Promise<PreviewConversationHidingResponse>,
    enabled: name !== "",
    retry: false,
    // What there is to delete is read again for each deletion.
    staleTime: 0,
    gcTime: 0,
  });
  const found = preview.data;
  const hiddenId = found?.state === "hidden" ? found.hidden_id : null;
  const hidden = useQuery({
    ...oneHiddenQuery(client, hiddenId ?? ""),
    enabled: hiddenId !== null,
  });
  const error = preview.error ?? (hidden.error as ApiError | null);
  const row = hidden.data;
  return {
    missing: name === "" || error?.code === "NOT_FOUND",
    error,
    retry: () => void (preview.error ? preview : hidden).refetch(),
    /** Hidden, and not to be deleted from here: its own screen says why. */
    elsewhere: row && !row.deletable ? row.id : null,
    found:
      found?.state === "shown"
        ? {
            /** Null for one the owner cannot see. */
            conversation: found.conversation,
            /** Why it is not theirs to delete; null where it is. */
            refusal: found.delete_refusal ?? null,
            /** Whether they may hide it and not delete it. */
            hides: !found.hide_refusal && !found.already_hidden,
            /** Whether either takes a reason they write. */
            writes: found.justification_required === true,
          }
        : row
          ? {
              // Once hidden it goes by its place, even to those who may see it.
              conversation: row.conversation && {
                ...row.conversation,
                title: null,
              },
              refusal: null,
              hides: false,
              writes: row.justification_required === true,
            }
          : null,
  };
}

/**
 * Books the deletion of one conversation, hidden already or not. Until when it
 * can be cancelled, what other sessions and the agent's memory keep, and what
 * is so for this one alone are said in the open; the rest is under a fold.
 */
export function DeleteConversationDialog({
  conversation: name,
  offersHiding = false,
  leave,
  onClose,
}: {
  /** An id or a link that names it. */
  readonly conversation: string;
  /** Where no menu with hiding led here. */
  readonly offersHiding?: boolean;
  /** Takes the reader off a screen that shows it, once it is booked. */
  readonly leave?: (() => unknown) | undefined;
  readonly onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const notify = useNotify();
  const reread = useRereadHidden();
  const named = useNamed(name);
  const { found } = named;
  const conversation = found?.conversation ?? null;
  const names = useConversationNames([conversation]);
  const failure = useRef<HTMLDivElement>(null);
  const [reason, setReason] = useState<ConversationDeleteReason | null>(null);
  const [written, setWritten] = useState("");
  const justification = written.trim();
  const [missing, setMissing] = useState(false);
  const [failed, setFailed] = useState<MessageKey | null>(null);
  const refused = (error: ApiError) =>
    setFailed(hiddenRefusalKey(error, "delete"));
  useEffect(() => {
    if (failed) failure.current?.focus();
  }, [failed]);
  const inDays = () =>
    new Date(Date.now() + DELETE_AFTER_DAYS * 86_400_000).toISOString();

  const hide = useHide({
    onError: (error) => setFailed(hiddenRefusalKey(error)),
    onHidden: onClose,
  });
  const book = useMutation<
    HiddenConversationView,
    ApiError,
    DeleteConversationRequest
  >({
    mutationFn: async (body) =>
      (await unwrap(
        client.POST("/v1/workspace/conversation-deletions", { body }),
      )) as HiddenConversationView,
    onSuccess: async ({ id, delete_after }) => {
      await leave?.();
      onClose();
      notify(<JustBooked id={id} at={delete_after ?? inDays()} />, {
        press: true,
      });
      void reread();
    },
    onError: refused,
  });
  // Whether deletions leave a record a restored backup is told by.
  const archive = useQuery(installationConfigQuery(client)).data
    ?.session_archive;

  const busy = hide.isPending || book.isPending;
  const given = found?.writes ? justification !== "" : reason !== null;
  /** What either is sent with; nothing while the reason is still to be given. */
  const ready = () => {
    setFailed(null);
    setMissing(!given);
    return given && !busy;
  };
  const submit = () => {
    if (!found || !ready()) return;
    if (found.writes) book.mutate({ conversation: name, justification });
    else if (reason) book.mutate({ conversation: name, reason });
  };

  if (named.elsewhere)
    return (
      <Navigate
        to="/sessions/hidden/$id"
        params={{ id: named.elsewhere }}
        replace
      />
    );
  // With nothing to delete, the one button left closes the window.
  const over = named.missing || named.error !== null || found?.refusal != null;
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title={t("hiddenConversations.delete")}
      consequence={
        over
          ? null
          : t("hiddenConversations.deleteBody", {
              at: formatTableDateTime(inDays(), locale, { now: Date.now() }),
            })
      }
      confirmLabel={t(
        over ? "common.close" : "hiddenConversations.deleteAction",
      )}
      cancelLabel={over ? null : t("common.cancel")}
      tone={over ? "default" : "danger"}
      role="alertdialog"
      busy={book.isPending}
      busyLabel={t("common.working")}
      confirmDisabled={!over && (!found || hide.isPending)}
      onConfirm={over ? onClose : submit}
    >
      {named.missing ? (
        <Text role="status">{t("hiddenConversations.findNone")}</Text>
      ) : named.error ? (
        <LoadFailure error={named.error} onRetry={named.retry} />
      ) : !found ? (
        <Skeleton lines={4} label={t("status.loading.title")} />
      ) : (
        <>
          {found.refusal ? (
            <Alert variant="amber">
              <AlertTitle>{t("hiddenConversations.cannotDelete")}</AlertTitle>
              <AlertDescription>{t(REFUSED[found.refusal])}</AlertDescription>
            </Alert>
          ) : failed ? (
            <Alert ref={failure} variant="red" role="alert" tabIndex={-1}>
              <AlertTitle>{t("hiddenConversations.refusedTitle")}</AlertTitle>
              <AlertDescription>{t(failed)}</AlertDescription>
            </Alert>
          ) : null}
          {conversation ? (
            <ConversationHead conversation={conversation} names={names} />
          ) : (
            <>
              <Alert icon={<Lock strokeWidth={1.5} />}>
                <AlertDescription>
                  {t("hiddenConversations.unseenHint")}
                </AlertDescription>
              </Alert>
              <div className="flex flex-col gap-1">
                <Text variant="meta">{t("hiddenConversations.given")}</Text>
                <Code className="wrap-anywhere">{name}</Code>
              </div>
            </>
          )}
          {found.refusal ? null : (
            <>
              <OfThisOne conversation={conversation} />
              <Text>{t("hiddenConversations.copiedStays")}</Text>
              {/* Cut at its corners, it would give its height away in a long window. */}
              <RowList variant="joined" className="shrink-0">
                <ConversationMemoryRow conversation={name} />
              </RowList>
              {found.writes ? (
                <WrittenReason
                  value={written}
                  missing={missing}
                  onChange={(text) => {
                    setWritten(text);
                    setMissing(false);
                  }}
                />
              ) : (
                <ReasonChoice
                  choices={DELETE_REASONS.map((one) => [
                    one,
                    t(`hiddenConversations.deleteReason.${one}`),
                  ])}
                  value={reason}
                  missing={missing}
                  onChange={(next) => {
                    setReason(next);
                    setMissing(false);
                  }}
                />
              )}
              <Fold label={t("hiddenConversations.lostAndStays")}>
                <div className="flex flex-col gap-4">
                  <Lost conversation={conversation} names={names} />
                  <Stays conversation={conversation} />
                  <Text variant="meta">
                    {t("hiddenConversations.when")}{" "}
                    {t(
                      archive && archive.reason !== "object_store_disabled"
                        ? "hiddenConversations.backupDeletes"
                        : "hiddenConversations.backupReturns",
                    )}
                  </Text>
                  <Text variant="meta">{t("hiddenConversations.whoTold")}</Text>
                </div>
              </Fold>
              {offersHiding && found.hides ? (
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    busy={hide.isPending && t("common.working")}
                    onClick={() => {
                      // Only the written reason is asked for to hide it.
                      if (busy || (found.writes && !ready())) return;
                      setFailed(null);
                      hide.mutate({
                        conversation: name,
                        ...(found.writes ? { justification } : {}),
                      });
                    }}
                  >
                    {t("hiddenConversations.hideInstead")}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </>
      )}
    </ConfirmDialog>
  );
}

const inChannel = (conversation: HidingConversationView | null) =>
  conversation?.place.kind === "channel" ||
  conversation?.place.kind === "private_channel";

/** That sessions taken on from it go too is said in the open. */
const saysCopies = (conversation: HidingConversationView | null) =>
  conversation === null ||
  conversation.sessions.some(({ relation }) => relation === "copy");

/** What is so for this one alone; of one unseen, all that may be. */
function factsOf(
  t: Translate,
  conversation: HidingConversationView | null,
): readonly string[] {
  return [
    conversation === null
      ? t("hiddenConversations.wholeThreadUnseen")
      : inChannel(conversation)
        ? t("hiddenConversations.wholeThread")
        : "",
    saysCopies(conversation) ? t("hiddenConversations.lostSessionsToo") : "",
    conversation === null || conversation.threads_stay
      ? t("hiddenConversations.threadsStay")
      : "",
    conversation === null ? t("hiddenConversations.unsettledUnseen") : "",
  ].filter(Boolean);
}

function OfThisOne({
  conversation,
}: {
  readonly conversation: HidingConversationView | null;
}) {
  const { t } = useI18n();
  const facts = factsOf(t, conversation);
  return (
    <>
      {facts.length > 0 ? (
        <div className="flex flex-col gap-1">
          {facts.map((fact) => (
            <Text key={fact}>{fact}</Text>
          ))}
        </div>
      ) : null}
      {conversation?.unsettled_work ? (
        <Alert variant="red">
          <AlertTitle>{t("hiddenConversations.unsettled")}</AlertTitle>
          <AlertDescription>
            {t("hiddenConversations.unsettledHint")}
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}

function Part({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Text weight="medium">{title}</Text>
      <RowList variant="joined">{children}</RowList>
    </div>
  );
}

/** What goes. Only sessions the owner sees are counted, and that more may go is always said. */
function Lost({
  conversation,
  names,
}: {
  readonly conversation: HidingConversationView | null;
  readonly names: ConversationNames;
}) {
  const { t } = useI18n();
  const sessions = conversation?.sessions ?? [];
  return (
    <Part title={t("hiddenConversations.lost")}>
      <SettingRow
        danger
        title={t("hiddenConversations.lostWords")}
        description={t("hiddenConversations.lostWordsHint")}
      />
      <SettingRow
        danger
        title={
          sessions.length > 0
            ? counted(t, "hiddenConversations.lostSessions", sessions.length)
            : t("hiddenConversations.lostSessionsUnseen")
        }
        description={
          <span className="flex flex-col">
            {sessions.map((session) => (
              <SessionLine
                key={session.id}
                id={session.id}
                title={session.title}
              >
                {session.relation === "copy"
                  ? `${t("hiddenConversations.fork")} · ${names.person(session.requested_by_user_id)}`
                  : null}
              </SessionLine>
            ))}
            <span>{t("hiddenConversations.lostSessionsHint")}</span>
            {saysCopies(conversation) ? null : (
              <span>{t("hiddenConversations.lostSessionsToo")}</span>
            )}
          </span>
        }
      />
    </Part>
  );
}

function Stays({
  conversation,
}: {
  readonly conversation: HidingConversationView | null;
}) {
  const { t, locale } = useI18n();
  return (
    <>
      <Part title={t("hiddenConversations.stays")}>
        {conversation ? (
          staysRows(t, conversation)
        ) : (
          <SettingRow
            danger
            title={t("hiddenConversations.slack")}
            description={t("hiddenConversations.slackUnseenHint")}
          />
        )}
        <SettingRow
          danger
          title={t("hiddenConversations.copied")}
          description={t("hiddenConversations.copiedHint")}
        />
      </Part>
      <Text variant="meta">
        {t("hiddenConversations.lostKeeps")} {t("hiddenConversations.outside")}{" "}
        <TextLink
          underline="always"
          href={`${docsSiteUrl(locale)}hidden-conversations/#what-remains`}
          target="_blank"
          newTabLabel={t("shell.docsNewTab")}
        >
          {t("hiddenConversations.outsideDoc")}
        </TextLink>
      </Text>
    </>
  );
}
