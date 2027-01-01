import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Navigate,
  useCanGoBack,
  useNavigate,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  CONVERSATION_DELETE_AFTER_DAYS,
  ConversationDeleteReason,
  DeleteConversationRequest,
  HiddenConversationView,
  HidingConversationView,
  HidingRefusalReason,
  PreviewConversationHidingResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Code,
  DisabledReason,
  EmptyState,
  formatTableDateTime,
  Page,
  PageBreadcrumb,
  RowList,
  Section,
  SettingRow,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { Clock, Lock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import { ConversationMemoryRow } from "../components/conversation-memory.tsx";
import {
  ConversationHead,
  type ConversationNames,
  counted,
  HiddenListCrumb,
  hiddenConversationsKey,
  hiddenRefusalKey,
  ONE_COLUMN,
  oneHiddenQuery,
  REFUSED,
  ReasonChoice,
  SessionLine,
  StepActions,
  staysRows,
  useConversationNames,
  useRereadHidden,
  WrittenReason,
} from "../components/hidden-conversation.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { useHide } from "../components/own-conversation-hiding.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider } from "../components/toast.tsx";
import { docsSiteUrl } from "../docs-site.ts";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { installationConfigQuery } from "./audit-export-status.tsx";

export type DeleteConversationSearch = {
  /** An id or a link that names the conversation. */
  readonly conversation?: string;
};

export function deleteConversationSearch(
  search: Record<string, unknown>,
): DeleteConversationSearch {
  return typeof search.conversation === "string"
    ? { conversation: search.conversation }
    : {};
}

/** What deleting a conversation takes and leaves, hidden already or not. */
export function DeleteConversationScreen() {
  const { t } = useI18n();
  const { conversation = "" } = deleteConversationSearch(
    useSearch({ strict: false }),
  );
  if (!useHasPermission("conversation.delete")) {
    return <StatusScreen kind="not-found" />;
  }
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <Page
        title={t("hiddenConversations.delete")}
        breadcrumb={
          <PageBreadcrumb label={t("shell.breadcrumb")}>
            <HiddenListCrumb />
          </PageBreadcrumb>
        }
      >
        <Named key={conversation} name={conversation} />
      </Page>
    </ToastProvider>
  );
}

/** Looks up what the address names. */
function Named({ name }: { readonly name: string }) {
  const { t } = useI18n();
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
  const hidden = useQuery({
    ...oneHiddenQuery(client, found?.state === "hidden" ? found.hidden_id : ""),
    enabled: found?.state === "hidden",
  });
  const error = preview.error ?? (hidden.error as ApiError | null);
  if (name === "" || error?.code === "NOT_FOUND")
    return <EmptyState title={t("hiddenConversations.findNone")} />;
  if (error)
    return (
      <LoadFailure
        error={error}
        onRetry={() => void (preview.error ? preview : hidden).refetch()}
      />
    );
  if (!found) return <StatusScreen kind="loading" />;
  if (found.state === "shown")
    return (
      <Deletion
        name={name}
        conversation={found.conversation}
        refusal={found.delete_refusal ?? null}
        hides={!found.hide_refusal && !found.already_hidden}
        writes={found.justification_required === true}
      />
    );
  const row = hidden.data;
  if (!row) return <StatusScreen kind="loading" />;
  if (!row.deletable)
    return (
      <Navigate to="/sessions/hidden/$id" params={{ id: row.id }} replace />
    );
  return (
    <Deletion
      name={name}
      // Once hidden it goes by its place, even to those who may see it.
      conversation={row.conversation && { ...row.conversation, title: null }}
      refusal={null}
      hides={false}
      writes={row.justification_required === true}
    />
  );
}

const DELETE_REASONS = [
  "personal_data",
  "secret",
  "requested",
  "other",
] as const satisfies readonly ConversationDeleteReason[];

const DELETE_AFTER_DAYS: typeof CONVERSATION_DELETE_AFTER_DAYS = 7;

function Deletion({
  name,
  conversation,
  refusal,
  hides,
  writes,
}: {
  readonly name: string;
  /** Null for one the owner cannot see. */
  readonly conversation: HidingConversationView | null;
  /** Why it is not theirs to delete; null where it is. */
  readonly refusal: HidingRefusalReason | null;
  /** Whether they may hide it and not delete it. */
  readonly hides: boolean;
  /** Whether either takes a reason they write. */
  readonly writes: boolean;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const navigate = useNavigate();
  const reread = useRereadHidden();
  const names = useConversationNames([conversation]);
  const failure = useRef<HTMLDivElement>(null);
  const [reason, setReason] = useState<ConversationDeleteReason | null>(null);
  const [written, setWritten] = useState("");
  const justification = written.trim();
  const [failed, setFailed] = useState<MessageKey | null>(null);
  const refused = (error: ApiError) => setFailed(hiddenRefusalKey(error));

  const hide = useHide(refused);
  const book = useMutation<
    HiddenConversationView,
    ApiError,
    DeleteConversationRequest
  >({
    mutationFn: async (body) =>
      (await unwrap(
        client.POST("/v1/workspace/conversation-deletions", { body }),
      )) as HiddenConversationView,
    onSuccess: async ({ id }) => {
      await navigate({
        to: "/sessions/hidden/$id",
        params: { id },
        replace: true,
        state: (previous) => ({
          ...previous,
          hiddenConversations: { booked: true },
        }),
      });
      void reread();
    },
    onError: refused,
  });
  useEffect(() => {
    if (failed) failure.current?.focus();
  }, [failed]);

  const busy = hide.isPending || book.isPending;
  const missing = writes
    ? justification
      ? undefined
      : t("hiddenConversations.writtenNeeded")
    : reason
      ? undefined
      : t("hiddenConversations.reasonNeeded");
  const submit = () => {
    if (busy || refusal) return;
    setFailed(null);
    if (writes) {
      if (justification) book.mutate({ conversation: name, justification });
    } else if (reason) book.mutate({ conversation: name, reason });
  };
  // Whether deletions leave a record a restored backup is told by.
  const archive = useQuery(installationConfigQuery(client)).data
    ?.session_archive;
  const at = formatTableDateTime(
    new Date(Date.now() + DELETE_AFTER_DAYS * 86_400_000).toISOString(),
    locale,
    { now: Date.now() },
  );
  return (
    <form
      noValidate
      className={ONE_COLUMN}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {refusal ? (
        <Alert variant="amber">
          <AlertTitle>{t("hiddenConversations.cannotDelete")}</AlertTitle>
          <AlertDescription>{t(REFUSED[refusal])}</AlertDescription>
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
        <div className="flex flex-col gap-4">
          <Alert icon={<Lock strokeWidth={1.5} />}>
            <AlertDescription>
              {t("hiddenConversations.unseenHint")}
            </AlertDescription>
          </Alert>
          <div className="flex flex-col gap-1">
            <Text variant="meta">{t("hiddenConversations.given")}</Text>
            <Code className="wrap-anywhere">{name}</Code>
          </div>
        </div>
      )}
      {refusal ? null : (
        <>
          {writes ? (
            <WrittenReason value={written} onChange={setWritten} />
          ) : (
            <Section title={t("hiddenConversations.reason")}>
              <ReasonChoice
                choices={DELETE_REASONS.map((one) => [
                  one,
                  t(`hiddenConversations.deleteReason.${one}`),
                ])}
                value={reason}
                onChange={setReason}
              />
            </Section>
          )}
          <Lost conversation={conversation} names={names} />
          <Stays name={name} conversation={conversation} />
          {conversation === null ? (
            <Text variant="meta">
              {t("hiddenConversations.unsettledUnseen")}
            </Text>
          ) : conversation.unsettled_work ? (
            <Alert variant="red">
              <AlertTitle>{t("hiddenConversations.unsettled")}</AlertTitle>
              <AlertDescription>
                {t("hiddenConversations.unsettledHint")}
              </AlertDescription>
            </Alert>
          ) : null}
          <Alert icon={<Clock strokeWidth={1.5} />}>
            <AlertDescription>
              {t("hiddenConversations.when", { at })}{" "}
              {t(
                archive && archive.reason !== "object_store_disabled"
                  ? "hiddenConversations.backupDeletes"
                  : "hiddenConversations.backupReturns",
              )}
            </AlertDescription>
            <AlertDescription>
              {t("hiddenConversations.whoTold")}
            </AlertDescription>
          </Alert>
        </>
      )}
      <StepActions>
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            canGoBack
              ? router.history.back()
              : void navigate({ to: "/sessions/hidden" })
          }
        >
          {t("common.cancel")}
        </Button>
        {hides ? (
          <DisabledReason
            mode="control"
            reason={writes && !justification ? missing : undefined}
          >
            <Button
              type="button"
              variant="outline"
              busy={hide.isPending && t("common.working")}
              onClick={() => {
                if (busy) return;
                setFailed(null);
                hide.mutate({
                  conversation: name,
                  ...(writes ? { justification } : {}),
                });
              }}
            >
              {t("hiddenConversations.hideInstead")}
            </Button>
          </DisabledReason>
        ) : null}
        {refusal ? null : (
          <DisabledReason mode="control" reason={missing}>
            <Button
              type="submit"
              variant="destructive"
              busy={book.isPending && t("common.working")}
            >
              {t("hiddenConversations.deleteAction")}
            </Button>
          </DisabledReason>
        )}
      </StepActions>
    </form>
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
  const inChannel =
    conversation?.place.kind === "channel" ||
    conversation?.place.kind === "private_channel";
  return (
    <Section title={t("hiddenConversations.lost")}>
      {/* A session's link names its thread. Of one unseen, always said. */}
      {conversation === null || inChannel ? (
        <Text variant="meta">
          {t(
            inChannel
              ? "hiddenConversations.wholeThread"
              : "hiddenConversations.wholeThreadUnseen",
          )}
        </Text>
      ) : null}
      <RowList variant="joined">
        <SettingRow
          title={t("hiddenConversations.lostWords")}
          description={t("hiddenConversations.lostWordsHint")}
        />
        <SettingRow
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
              <span>{t("hiddenConversations.lostSessionsToo")}</span>
            </span>
          }
        />
      </RowList>
    </Section>
  );
}

function Stays({
  name,
  conversation,
}: {
  readonly name: string;
  readonly conversation: HidingConversationView | null;
}) {
  const { t, locale } = useI18n();
  return (
    <div className="flex flex-col gap-3">
      <Section title={t("hiddenConversations.stays")}>
        <RowList variant="joined">
          {conversation ? (
            staysRows(t, conversation)
          ) : (
            <SettingRow
              title={t("hiddenConversations.slack")}
              description={t("hiddenConversations.slackUnseenHint")}
            />
          )}
          <ConversationMemoryRow conversation={name} />
          <SettingRow
            title={t("hiddenConversations.copied")}
            description={t("hiddenConversations.copiedHint")}
          />
        </RowList>
      </Section>
      {/* Of one they cannot see, said whether it has threads or not. */}
      {conversation === null || conversation.threads_stay ? (
        <Text variant="meta">{t("hiddenConversations.threadsStay")}</Text>
      ) : null}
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
    </div>
  );
}
