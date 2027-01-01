import { useQuery } from "@tanstack/react-query";
import {
  Link,
  useLocation,
  useNavigate,
  useParams,
} from "@tanstack/react-router";
import type { ApiError } from "@werft-ai/client";
import type {
  CONVERSATION_DELETE_AFTER_DAYS,
  HiddenConversationView,
  HidingConversationView,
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
  DangerZone,
  DangerZoneRow,
  formatTableDateTime,
  KeyValueList,
  Page,
  PageBreadcrumb,
  RowList,
  Section,
  SettingRow,
  Text,
} from "@werft-ai/ui";
import { Clock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ConversationMemoryRow } from "../components/conversation-memory.tsx";
import {
  counted,
  HiddenListCrumb,
  hiddenByText,
  ONE_COLUMN,
  oneHiddenQuery,
  placeText,
  RestoreDialog,
  SessionLine,
  staysRows,
  UndoDeletionButton,
  useConversationNames,
  useIsPrimaryOwner,
} from "../components/hidden-conversation.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { CopyTopicLink } from "../components/own-conversation-hiding.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";

/** The row of the audit view that reads it: a public channel's is its session's. */
function auditSearch({
  place,
  requested_by_user_id: person,
  session_id,
  topic_id,
}: HidingConversationView) {
  if (!person) return {};
  const ask =
    (place.kind === "dm" || place.kind === "private_channel"
      ? topic_id
      : null) ?? session_id;
  return ask ? { person, ask } : { person };
}

/** The hidden conversation the address names, for whoever may bring it back or delete it. */
export function HiddenConversationScreen() {
  const { t } = useI18n();
  const { client } = useWerft();
  const { id = "" } = useParams({ strict: false });
  const read = useQuery(oneHiddenQuery(client, id));
  if ((read.error as ApiError | null)?.code === "NOT_FOUND")
    return <StatusScreen kind="not-found" />;
  if (read.error)
    return (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    );
  if (!read.data) return <StatusScreen kind="loading" />;
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <Detail row={read.data} />
    </ToastProvider>
  );
}

const DELETE_AFTER_DAYS: typeof CONVERSATION_DELETE_AFTER_DAYS = 7;

function Detail({ row }: { readonly row: HiddenConversationView }) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const { conversation } = row;
  const names = useConversationNames(
    [conversation],
    [row.hidden_by_user_id, row.delete_by_user_id ?? null],
  );
  const [restoring, setRestoring] = useState(false);
  const booking = useRef<HTMLDivElement>(null);
  const booked = useLocation({
    select: ({ state }) => state.hiddenConversations?.booked,
  });
  useEffect(() => {
    if (booked) booking.current?.focus({ preventScroll: true });
  }, [booked]);
  // The audit view lists it until its deletion begins.
  const readable = row.state !== "deleting" && row.state !== "deleted";
  const at = (iso: string) =>
    formatTableDateTime(iso, locale, { now: Date.now() });
  const primary = useIsPrimaryOwner();
  const sessions = conversation?.sessions ?? [];
  const opened = sessions.filter(({ relation }) => relation !== "copy");
  const copies = sessions.filter(({ relation }) => relation === "copy");
  return (
    <Page
      title={
        conversation
          ? placeText(t, conversation.place)
          : t("hiddenConversations.unseen")
      }
      breadcrumb={
        <PageBreadcrumb label={t("shell.breadcrumb")}>
          <HiddenListCrumb />
        </PageBreadcrumb>
      }
      actions={
        <>
          {readable && primary && conversation ? (
            <Button asChild variant="outline">
              <Link to="/audit-log/view" search={auditSearch(conversation)}>
                {t("hiddenConversations.audit")}
              </Link>
            </Button>
          ) : null}
          {row.restorable ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => setRestoring(true)}
            >
              {t("hiddenConversations.restore")}
            </Button>
          ) : null}
        </>
      }
    >
      <div className={ONE_COLUMN}>
        {row.state === "delete_scheduled" && row.delete_after ? (
          <Alert
            ref={booking}
            variant="red"
            tabIndex={-1}
            icon={<Clock strokeWidth={1.5} />}
          >
            <AlertTitle>
              {t("hiddenConversations.booked", { at: at(row.delete_after) })}
            </AlertTitle>
            <AlertDescription>
              {row.deletion_cancellable
                ? t(
                    row.returns_when_cancelled
                      ? "hiddenConversations.bookedHintReturns"
                      : "hiddenConversations.bookedHint",
                    { at: at(row.delete_after) },
                  )
                : t(
                    row.returns_when_cancelled
                      ? "hiddenConversations.bookedOwnerReturns"
                      : "hiddenConversations.bookedOwner",
                  )}
            </AlertDescription>
            {row.deletion_cancellable ? (
              <AlertActions>
                <UndoDeletionButton
                  row={row}
                  // It is hidden no more, so this screen goes with it.
                  onReturned={() =>
                    navigate({
                      to: "/sessions/hidden",
                      replace: true,
                      state: (previous) => ({
                        ...previous,
                        hiddenConversations: { undone: true },
                      }),
                    })
                  }
                />
              </AlertActions>
            ) : null}
          </Alert>
        ) : row.state === "deleting" ? (
          <Alert variant="red">
            <AlertTitle>{t("hiddenConversations.deleting")}</AlertTitle>
            <AlertDescription>
              {t("hiddenConversations.deletingHint")}
            </AlertDescription>
          </Alert>
        ) : row.state === "deleted" && row.deleted_at ? (
          <Alert>
            <AlertTitle>
              {t("hiddenConversations.deleted", { at: at(row.deleted_at) })}
            </AlertTitle>
            <AlertDescription>
              {t("hiddenConversations.lostKeeps")}
            </AlertDescription>
          </Alert>
        ) : row.deletion_released_at ? (
          <Alert variant="amber">
            <AlertTitle>
              {t("hiddenConversations.released", {
                at: at(row.deletion_released_at),
              })}
            </AlertTitle>
            <AlertDescription>
              {t("hiddenConversations.releasedHint")}
            </AlertDescription>
          </Alert>
        ) : null}
        <div className="flex flex-col gap-3">
          <KeyValueList
            variant="grid"
            items={[
              ...(conversation
                ? [
                    {
                      label: t("hiddenConversations.column.agent"),
                      value: names.agent(conversation.agent_id),
                    },
                    {
                      label: t("hiddenConversations.column.requester"),
                      value: names.person(conversation.requested_by_user_id),
                    },
                    {
                      label: t("hiddenConversations.last"),
                      value: at(conversation.last_at),
                    },
                  ]
                : []),
              {
                label: t("hiddenConversations.sessionId"),
                value: (
                  <span className="inline-flex flex-wrap items-center gap-x-3">
                    <Code title={row.name_id}>
                      {shortSessionId(row.name_id)}
                    </Code>
                    {readable &&
                    conversation?.place.kind === "dm" &&
                    conversation.agent_id &&
                    conversation.topic_id ? (
                      <CopyTopicLink
                        agentId={conversation.agent_id}
                        topicId={conversation.topic_id}
                      />
                    ) : null}
                  </span>
                ),
              },
              conversation
                ? {
                    label: t("hiddenConversations.column.byAt"),
                    value: `${hiddenByText(t, row, names)} · ${at(row.hidden_at)}`,
                  }
                : {
                    label: t("hiddenConversations.hiddenAt"),
                    value: at(row.hidden_at),
                  },
              ...(row.state === "delete_scheduled" &&
              row.delete_after &&
              row.delete_by_user_id
                ? [
                    {
                      label: t("hiddenConversations.bookedBy"),
                      value: `${names.person(row.delete_by_user_id)} · ${at(
                        new Date(
                          Date.parse(row.delete_after) -
                            DELETE_AFTER_DAYS * 86_400_000,
                        ).toISOString(),
                      )}`,
                    },
                  ]
                : []),
              ...(row.state === "delete_scheduled" && row.delete_reason
                ? [
                    {
                      label: t("hiddenConversations.bookedWhy"),
                      value: t(
                        `hiddenConversations.deleteReason.${row.delete_reason}`,
                      ),
                    },
                  ]
                : []),
            ]}
          />
          {readable ? (
            <Text variant="meta">
              {t(
                conversation === null
                  ? "hiddenConversations.unseenOne"
                  : primary
                    ? "hiddenConversations.oneHint"
                    : "hiddenConversations.seenOne",
              )}
            </Text>
          ) : null}
        </div>
        {sessions.length > 0 ? (
          <Section title={t("hiddenConversations.together")}>
            <RowList variant="joined">
              {opened.length > 0 ? (
                <SettingRow
                  title={counted(
                    t,
                    "hiddenConversations.opened",
                    opened.length,
                  )}
                  description={
                    <span className="flex flex-col">
                      {opened.map(({ id }) => (
                        <SessionLine key={id} id={id} />
                      ))}
                    </span>
                  }
                />
              ) : null}
              {copies.map((copy) => (
                <SettingRow
                  key={copy.id}
                  title={t("hiddenConversations.fork")}
                  badge={
                    <Text as="span" variant="sub">
                      {names.person(copy.requested_by_user_id)}
                    </Text>
                  }
                  description={<SessionLine id={copy.id} />}
                />
              ))}
            </RowList>
          </Section>
        ) : null}
        {readable ? (
          <Section title={t("hiddenConversations.stays")}>
            <RowList variant="joined">
              {conversation ? staysRows(t, conversation) : null}
              <ConversationMemoryRow conversation={row.name_id} />
            </RowList>
          </Section>
        ) : null}
        {row.deletable ? (
          <DangerZone title={t("workspace.danger")}>
            <DangerZoneRow
              title={t("hiddenConversations.delete")}
              description={t("hiddenConversations.deleteHint")}
              actionLabel={t("hiddenConversations.delete")}
              onAction={() =>
                void navigate({
                  to: "/sessions/hidden/new",
                  search: { conversation: row.name_id },
                })
              }
            />
          </DangerZone>
        ) : null}
      </div>
      <RestoreDialog
        row={restoring ? row : null}
        names={names}
        onClose={() => setRestoring(false)}
        onRestored={() =>
          navigate({
            to: "/sessions/hidden",
            replace: true,
            state: (previous) => ({
              ...previous,
              hiddenConversations: { restored: true },
            }),
          })
        }
      />
    </Page>
  );
}
