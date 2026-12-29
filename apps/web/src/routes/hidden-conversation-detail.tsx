import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Link,
  Navigate,
  useLocation,
  useNavigate,
  useParams,
} from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  CONVERSATION_DELETE_AFTER_DAYS,
  ConversationDeleteReason,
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
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  formatTableDateTime,
  Input,
  KeyValueList,
  Page,
  PageBreadcrumb,
  PageBreadcrumbLink,
  RowList,
  Section,
  SettingRow,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { Clock } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import {
  ConversationHead,
  type ConversationNames,
  counted,
  focusReason,
  hiddenByText,
  hiddenConversationsKey,
  hiddenRefusalKey,
  ONE_COLUMN,
  placeText,
  ReasonChoice,
  RestoreDialog,
  reasonText,
  SessionLine,
  StepActions,
  staysRows,
  UndoDeletionButton,
  useConversationNames,
  useRereadHidden,
} from "../components/hidden-conversation.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider } from "../components/toast.tsx";
import { docsSiteUrl } from "../docs-site.ts";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { useLeave } from "../services.tsx";
import { installationConfigQuery } from "./audit-export-status.tsx";
import {
  deletionRefusalKey,
  keepDeletionFlow,
  METHOD_UNCONFIRMED,
} from "./conversation-deletion-flow.ts";

type Shown = {
  readonly row: HiddenConversationView;
  readonly conversation: HidingConversationView;
  readonly names: ConversationNames;
};

/** Reads the hidden conversation the address names, for the primary owner alone. */
function OneHidden({
  children,
}: {
  readonly children: (shown: Shown) => ReactNode;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const { id = "" } = useParams({ strict: false });
  const primary = useHasPermission("conversation.delete");
  const read = useQuery({
    queryKey: [...hiddenConversationsKey(client), "one", id],
    queryFn: async () =>
      (await unwrap(
        client.GET("/v1/workspace/hidden-conversations/{id}", {
          params: { path: { id } },
        }),
      )) as HiddenConversationView,
    enabled: primary,
    retry: false,
  });
  const row = read.data;
  const conversation = row?.conversation ?? null;
  const names = useConversationNames(
    [conversation],
    [row?.hidden_by_user_id ?? null],
  );
  if (!primary || (read.error as ApiError | null)?.code === "NOT_FOUND")
    return <StatusScreen kind="not-found" />;
  if (read.error)
    return (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    );
  if (!row) return <StatusScreen kind="loading" />;
  if (!conversation) return <StatusScreen kind="not-found" />;
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      {children({ row, conversation, names })}
    </ToastProvider>
  );
}

function ListCrumb() {
  const { t } = useI18n();
  return (
    <PageBreadcrumbLink asChild>
      <Link to="/sessions/hidden" activeOptions={{ exact: true }}>
        {t("hiddenConversations.nav")}
      </Link>
    </PageBreadcrumbLink>
  );
}

function Stays({
  conversation,
}: {
  readonly conversation: HidingConversationView;
}) {
  const { t } = useI18n();
  const rows = staysRows(t, conversation);
  return rows.length === 0 ? null : (
    <Section title={t("hiddenConversations.stays")}>
      <RowList variant="joined">{rows}</RowList>
    </Section>
  );
}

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

export function HiddenConversationScreen() {
  return <OneHidden>{(shown) => <Detail {...shown} />}</OneHidden>;
}

function Detail({ row, conversation, names }: Shown) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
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
  const opened = conversation.sessions.filter(
    ({ relation }) => relation !== "copy",
  );
  const copies = conversation.sessions.filter(
    ({ relation }) => relation === "copy",
  );
  return (
    <Page
      title={placeText(t, conversation.place)}
      breadcrumb={
        <PageBreadcrumb label={t("shell.breadcrumb")}>
          <ListCrumb />
        </PageBreadcrumb>
      }
      actions={
        <>
          {readable ? (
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
              {t("hiddenConversations.bookedHint", {
                at: at(row.delete_after),
              })}
            </AlertDescription>
            <AlertActions>
              <UndoDeletionButton row={row} />
            </AlertActions>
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
              {
                label: t("hiddenConversations.sessionId"),
                value: (
                  <Code title={row.name_id}>{shortSessionId(row.name_id)}</Code>
                ),
              },
              {
                label: t("hiddenConversations.column.by"),
                value: `${hiddenByText(t, row, names)} · ${at(row.hidden_at)}`,
              },
              {
                label: t("hiddenConversations.reason"),
                value: reasonText(t, row.reason),
              },
            ]}
          />
          {readable ? (
            <Text variant="meta">{t("hiddenConversations.oneHint")}</Text>
          ) : null}
        </div>
        {conversation.sessions.length > 0 ? (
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
        <Stays conversation={conversation} />
        {row.state === "hidden" ? (
          <DangerZone title={t("workspace.danger")}>
            <DangerZoneRow
              title={t("hiddenConversations.delete")}
              description={t("hiddenConversations.deleteHint")}
              actionLabel={t("hiddenConversations.delete")}
              onAction={() =>
                void navigate({
                  to: "/sessions/hidden/$id/delete",
                  params: { id: row.id },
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

const DELETE_REASON = {
  personal_data: "hiddenConversations.deleteReason.personal_data",
  secret: "hiddenConversations.deleteReason.secret",
  requested: "hiddenConversations.deleteReason.requested",
  other: "hiddenConversations.deleteReason.other",
} as const satisfies Record<ConversationDeleteReason, MessageKey>;
const DELETE_REASONS = Object.entries(DELETE_REASON) as [
  ConversationDeleteReason,
  MessageKey,
][];
const DELETE_AFTER_DAYS: typeof CONVERSATION_DELETE_AFTER_DAYS = 7;

/** What deleting one takes, and proving it is the primary owner who asks. */
export function DeleteConversationScreen() {
  return (
    <OneHidden>
      {(shown) =>
        shown.row.state === "hidden" ? (
          <Deletion {...shown} />
        ) : (
          <Navigate
            to="/sessions/hidden/$id"
            params={{ id: shown.row.id }}
            replace
            state={(previous) => ({
              ...previous,
              hiddenConversations: { booked: true },
            })}
          />
        )
      }
    </OneHidden>
  );
}

function Deletion({ row, conversation, names }: Shown) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const reread = useRereadHidden();
  const [held, leaveFor] = useLeave();
  const { sessions } = conversation;
  const refused = useLocation({
    select: ({ state }) => state.hiddenConversations?.refused,
  });
  const reasons = useRef<HTMLDivElement>(null);
  const secret = useRef<HTMLInputElement>(null);
  const failure = useRef<HTMLDivElement>(null);
  const [reason, setReason] = useState<ConversationDeleteReason | null>(
    refused?.reason ?? null,
  );
  const [missing, setMissing] = useState(false);
  const [wrong, setWrong] = useState<MessageKey | null>(null);
  // How the person shows it is them: a password if the account has one, else
  // signing in again.
  const methods = useQuery({
    queryKey: scopedKey(client, "my-login-methods"),
    queryFn: () => unwrap(client.GET("/v1/auth/me/login-methods")),
    staleTime: 0,
  });
  const byPassword = methods.data?.methods.some(
    (method) => method.kind === "password",
  );

  const signIn = useMutation<void, ApiError, ConversationDeleteReason>({
    mutationFn: (picked) =>
      leaveFor(async () => {
        const { authorization_url } = await unwrap(
          client.POST("/v1/auth/me/reauth/start", {
            body: {
              action: {
                kind: "delete_conversation",
                hidden_id: row.id,
                reason: picked,
                session_count: sessions.length,
              },
            },
          }),
        );
        keepDeletionFlow(
          new URL(authorization_url).searchParams.get("state") ?? "",
          { hiddenId: row.id, reason: picked },
        );
        return authorization_url;
      }),
    onError: () => void methods.refetch(),
  });
  const book = useMutation<
    unknown,
    ApiError,
    { reason: ConversationDeleteReason; current_password: string }
  >({
    // The variables hold the password; keep it nowhere once the attempt ends.
    gcTime: 0,
    mutationFn: (body) =>
      unwrap(
        client.POST("/v1/workspace/hidden-conversations/{id}/deletion", {
          params: { path: { id: row.id } },
          body: { ...body, session_count: sessions.length },
        }),
      ),
    // Read again, it is no longer one to delete: this screen gives way to its own.
    onSuccess: reread,
    onError: (error) => {
      if (secret.current) secret.current.value = "";
      if (error.code === "REQUEST_STALE") void reread();
      if (error.code !== "FORBIDDEN") return;
      setWrong("hiddenConversations.passwordWrong");
      secret.current?.focus();
    },
  });

  const failed = book.error
    ? book.error.code === "FORBIDDEN"
      ? null
      : hiddenRefusalKey(book.error)
    : signIn.error
      ? deletionRefusalKey(signIn.error, "start")
      : methods.error
        ? errorKey((methods.error as ApiError).code)
        : (refused?.key ?? null);
  useEffect(() => {
    if (failed) failure.current?.focus();
  }, [failed]);

  const submit = () => {
    if (held || signIn.isPending || book.isPending || byPassword === undefined)
      return;
    if (!reason) {
      setMissing(true);
      return focusReason(reasons.current);
    }
    if (!byPassword) return signIn.mutate(reason);
    const current_password = secret.current?.value ?? "";
    if (current_password) return book.mutate({ reason, current_password });
    setWrong("hiddenConversations.passwordNeeded");
    secret.current?.focus();
  };
  // Whether deletions leave a record a restored backup is told by.
  const archive = useQuery(installationConfigQuery(client)).data
    ?.session_archive;
  const deleteAfter = new Date(Date.now() + DELETE_AFTER_DAYS * 86_400_000);
  return (
    <Page
      title={t("hiddenConversations.delete")}
      breadcrumb={
        <PageBreadcrumb label={t("shell.breadcrumb")}>
          <ListCrumb />
          <PageBreadcrumbLink asChild>
            <Link to="/sessions/hidden/$id" params={{ id: row.id }}>
              {shortSessionId(row.name_id)}
            </Link>
          </PageBreadcrumbLink>
        </PageBreadcrumb>
      }
    >
      <form
        noValidate
        className={ONE_COLUMN}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {failed ? (
          <Alert ref={failure} variant="red" role="alert" tabIndex={-1}>
            <AlertTitle>{t("hiddenConversations.refusedTitle")}</AlertTitle>
            <AlertDescription>
              {`${t(failed)} ${t("hiddenConversations.refusedKept")}`}
              {failed === METHOD_UNCONFIRMED ? (
                <>
                  {" "}
                  <TextLink
                    underline="always"
                    href={`${docsSiteUrl(locale)}run-server/self-hosting/recover/#2-로그인-복구-sso-장애`}
                    target="_blank"
                    newTabLabel={t("shell.docsNewTab")}
                  >
                    {t("hiddenConversations.resetDoc")}
                  </TextLink>
                </>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}
        {/* Once hidden it goes by its place, even to those who may see it. */}
        <ConversationHead
          conversation={{ ...conversation, title: null }}
          names={names}
        />
        <Section title={t("hiddenConversations.reason")}>
          <ReasonChoice
            ref={reasons}
            choices={DELETE_REASONS.map(([one, label]) => [one, t(label)])}
            value={reason}
            onChange={(next) => {
              setReason(next);
              setMissing(false);
            }}
            missing={missing}
          />
        </Section>
        <Section title={t("hiddenConversations.lost")}>
          <RowList variant="joined">
            <SettingRow
              title={t("hiddenConversations.lostWords")}
              description={t("hiddenConversations.lostWordsHint")}
            />
            {sessions.length > 0 ? (
              <SettingRow
                title={counted(
                  t,
                  "hiddenConversations.lostSessions",
                  sessions.length,
                )}
                description={
                  <span className="flex flex-col">
                    {sessions.map((session) => (
                      <SessionLine key={session.id} id={session.id}>
                        {session.relation === "copy"
                          ? `${t("hiddenConversations.fork")} · ${names.person(session.requested_by_user_id)}`
                          : null}
                      </SessionLine>
                    ))}
                    <span>{t("hiddenConversations.lostSessionsHint")}</span>
                  </span>
                }
              />
            ) : null}
          </RowList>
        </Section>
        <div className="flex flex-col gap-3">
          <Stays conversation={conversation} />
          <Text variant="meta">
            {t("hiddenConversations.lostKeeps")}{" "}
            {t("hiddenConversations.outside")}{" "}
            <TextLink
              underline="always"
              href={`${docsSiteUrl(locale)}run-server/self-hosting/reference/storage/#삭제해도-남는-것`}
              target="_blank"
              newTabLabel={t("shell.docsNewTab")}
            >
              {t("hiddenConversations.outsideDoc")}
            </TextLink>
          </Text>
        </div>
        {conversation.unsettled_work ? (
          <Alert variant="red">
            <AlertTitle>{t("hiddenConversations.unsettled")}</AlertTitle>
            <AlertDescription>
              {t("hiddenConversations.unsettledHint")}
            </AlertDescription>
          </Alert>
        ) : null}
        <Alert icon={<Clock strokeWidth={1.5} />}>
          <AlertDescription>
            {t("hiddenConversations.when", {
              at: formatTableDateTime(deleteAfter.toISOString(), locale, {
                now: Date.now(),
              }),
            })}{" "}
            {t(
              archive && archive.reason !== "object_store_disabled"
                ? "hiddenConversations.backupDeletes"
                : "hiddenConversations.backupReturns",
            )}
          </AlertDescription>
        </Alert>
        {byPassword === undefined ? null : (
          <Section title={t("hiddenConversations.identity")}>
            {byPassword ? (
              <Field className="max-w-90">
                <FieldLabel>{t("hiddenConversations.password")}</FieldLabel>
                <Input
                  ref={secret}
                  type="password"
                  autoComplete="current-password"
                  onChange={() => setWrong(null)}
                />
                <FieldDescription>
                  {t("hiddenConversations.passwordHint")}
                </FieldDescription>
                <FieldError>{wrong ? t(wrong) : null}</FieldError>
              </Field>
            ) : (
              <Text variant="sub">{t("hiddenConversations.signInHint")}</Text>
            )}
          </Section>
        )}
        <StepActions>
          <Button asChild variant="outline">
            <Link to="/sessions/hidden/$id" params={{ id: row.id }}>
              {t("common.cancel")}
            </Link>
          </Button>
          <Button
            type="submit"
            variant="destructive"
            aria-busy={held || book.isPending || undefined}
          >
            {t(
              byPassword === false
                ? "hiddenConversations.signIn"
                : "hiddenConversations.deleteAction",
            )}
          </Button>
        </StepActions>
      </form>
    </Page>
  );
}
