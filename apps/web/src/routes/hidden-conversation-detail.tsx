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
  Checkbox,
  Code,
  cn,
  DangerZone,
  DangerZoneRow,
  DisabledReason,
  Field,
  FieldContent,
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
  RowListItem,
  Section,
  SettingRow,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { Clock, Lock } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import {
  ConversationHead,
  type ConversationNames,
  counted,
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
  useIsPrimaryOwner,
  useMayUndo,
  useRereadHidden,
} from "../components/hidden-conversation.tsx";
import {
  PasswordLinkDoc,
  useIdentityProof,
} from "../components/identity-proof.tsx";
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
  PASSWORD_FIRST,
} from "./conversation-deletion-flow.ts";

type Shown = {
  readonly row: HiddenConversationView;
  /** Null for one the owner cannot see. */
  readonly conversation: HidingConversationView | null;
  readonly names: ConversationNames;
};

/** Reads the hidden conversation the address names, for an owner alone. */
function OneHidden({
  children,
}: {
  readonly children: (shown: Shown) => ReactNode;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const { id = "" } = useParams({ strict: false });
  const mayDelete = useHasPermission("conversation.delete");
  const read = useQuery({
    queryKey: [...hiddenConversationsKey(client), "one", id],
    queryFn: async () =>
      (await unwrap(
        client.GET("/v1/workspace/hidden-conversations/{id}", {
          params: { path: { id } },
        }),
      )) as HiddenConversationView,
    enabled: mayDelete,
    retry: false,
  });
  const row = read.data;
  const conversation = row?.conversation ?? null;
  const names = useConversationNames(
    [conversation],
    [row?.hidden_by_user_id ?? null, row?.delete_by_user_id ?? null],
  );
  if (!mayDelete || (read.error as ApiError | null)?.code === "NOT_FOUND")
    return <StatusScreen kind="not-found" />;
  if (read.error)
    return (
      <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
    );
  if (!row) return <StatusScreen kind="loading" />;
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

function Stays({ rows }: { readonly rows: readonly ReactNode[] }) {
  const { t } = useI18n();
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
  const primary = useIsPrimaryOwner();
  const mayUndo = useMayUndo()(row);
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
          <ListCrumb />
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
              {mayUndo
                ? t("hiddenConversations.bookedHint", {
                    at: at(row.delete_after),
                  })
                : t("hiddenConversations.bookedOnly")}
            </AlertDescription>
            {mayUndo ? (
              <AlertActions>
                <UndoDeletionButton row={row} />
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
                  <Code title={row.name_id}>{shortSessionId(row.name_id)}</Code>
                ),
              },
              {
                label: t("hiddenConversations.column.byAt"),
                value: `${hiddenByText(t, row, names)} · ${at(row.hidden_at)}`,
              },
              ...(conversation
                ? [
                    {
                      label: t("hiddenConversations.reason"),
                      value: reasonText(t, row.reason),
                    },
                  ]
                : []),
              ...(row.state === "delete_scheduled" &&
              row.delete_after &&
              row.delete_reason &&
              row.delete_by_user_id
                ? [
                    {
                      label: t("hiddenConversations.bookedBy"),
                      value: `${names.person(row.delete_by_user_id)} · ${at(
                        new Date(
                          Date.parse(row.delete_after) - DELETE_AFTER_MS,
                        ).toISOString(),
                      )}`,
                    },
                    {
                      label: t("hiddenConversations.bookedWhy"),
                      value: t(DELETE_REASON[row.delete_reason]),
                    },
                    // Absent from a server that knows of no such choice.
                    ...(typeof row.delete_memory === "boolean"
                      ? [
                          {
                            label: t("hiddenConversations.memoryBooked"),
                            value: t(
                              row.delete_memory
                                ? "hiddenConversations.memoryBookedOn"
                                : "hiddenConversations.memoryBookedOff",
                            ),
                          },
                        ]
                      : []),
                  ]
                : []),
            ]}
          />
          {readable ? (
            <Text variant="meta">
              {t(
                primary
                  ? "hiddenConversations.oneHint"
                  : conversation
                    ? "hiddenConversations.seenOne"
                    : "hiddenConversations.unseenOne",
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
              {readable ? (
                <SettingRow
                  title={t("hiddenConversations.memoryToo")}
                  description={t("hiddenConversations.memoryTooHint")}
                />
              ) : null}
            </RowList>
          </Section>
        ) : null}
        <Stays rows={conversation ? staysRows(t, conversation) : []} />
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
const DELETE_AFTER_MS = DELETE_AFTER_DAYS * 86_400_000;

/** What deleting one takes, and proving who asks. */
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

/**
 * Whether what it wrote in memory goes with it. Asked of every conversation in
 * the same words, whether it wrote any or not.
 */
function Memory({
  deleted,
  onChange,
  primary,
}: {
  readonly deleted: boolean;
  readonly onChange: (deleted: boolean) => void;
  readonly primary: boolean;
}) {
  const { t } = useI18n();
  return (
    <Section title={t("hiddenConversations.memory")}>
      <RowList variant="joined">
        <RowListItem className="relative">
          <Field orientation="horizontal">
            <Checkbox
              checked={deleted}
              onCheckedChange={(checked) => onChange(checked === true)}
            />
            <FieldContent>
              {/* Its label takes a click anywhere in the row. */}
              <FieldLabel className="after:absolute after:inset-0">
                {t("hiddenConversations.memoryDelete")}
              </FieldLabel>
              <FieldDescription
                aria-live="polite"
                className={cn(
                  "text-description",
                  !deleted && "text-(color:--werft-color-status-dot-wait)",
                )}
              >
                {t(
                  deleted
                    ? primary
                      ? "hiddenConversations.memoryDeleteOnOwner"
                      : "hiddenConversations.memoryDeleteOn"
                    : "hiddenConversations.memoryDeleteOff",
                )}
              </FieldDescription>
            </FieldContent>
          </Field>
        </RowListItem>
      </RowList>
    </Section>
  );
}

function Deletion({ row, conversation, names }: Shown) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const reread = useRereadHidden();
  const [held, leaveFor] = useLeave();
  const primary = useIsPrimaryOwner();
  const sessions = conversation?.sessions ?? [];
  const refused = useLocation({
    select: ({ state }) => state.hiddenConversations?.refused,
  });
  const secret = useRef<HTMLInputElement>(null);
  const failure = useRef<HTMLDivElement>(null);
  const [reason, setReason] = useState<ConversationDeleteReason | null>(
    refused?.reason ?? null,
  );
  const [memory, setMemory] = useState(refused?.memory ?? true);
  const [wrong, setWrong] = useState<MessageKey | null>(null);
  const { methods, byPassword, provider, needsPassword } = useIdentityProof();
  // Before leaving for a provider known not to say when a person signed in,
  // and back from one that turned out not to.
  const passwordFirst =
    needsPassword || (byPassword === false && refused?.key === PASSWORD_FIRST);
  // Nothing to choose or press for one who cannot go on, nor until that is known.
  const mayGoOn = !methods.isPending && !passwordFirst;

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
                delete_memory: memory,
              },
            },
          }),
        );
        keepDeletionFlow(
          new URL(authorization_url).searchParams.get("state") ?? "",
          { hiddenId: row.id, reason: picked, memory },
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
          body: {
            ...body,
            session_count: sessions.length,
            delete_memory: memory,
          },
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
        : // Its text can name the provider, so not before that is read.
          !methods.isPending && refused && refused.key !== PASSWORD_FIRST
          ? refused.key
          : null;
  useEffect(() => {
    if (failed) failure.current?.focus();
  }, [failed]);

  const submit = () => {
    if (held || signIn.isPending || book.isPending || byPassword === undefined)
      return;
    if (!reason) return;
    if (!byPassword) return signIn.mutate(reason);
    const current_password = secret.current?.value ?? "";
    if (current_password) return book.mutate({ reason, current_password });
    setWrong("hiddenConversations.passwordNeeded");
    secret.current?.focus();
  };
  // Whether deletions leave a record a restored backup is told by.
  const archive = useQuery(installationConfigQuery(client)).data
    ?.session_archive;
  const deleteAfter = new Date(Date.now() + DELETE_AFTER_MS);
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
        {passwordFirst ? (
          <Alert variant="amber">
            <AlertTitle>{t("loginMethods.passwordFirst")}</AlertTitle>
            <AlertDescription>
              {t(PASSWORD_FIRST, { provider })} <PasswordLinkDoc />
            </AlertDescription>
          </Alert>
        ) : failed ? (
          <Alert ref={failure} variant="red" role="alert" tabIndex={-1}>
            <AlertTitle>{t("hiddenConversations.refusedTitle")}</AlertTitle>
            <AlertDescription>
              {`${t(failed, { provider })} ${t("hiddenConversations.refusedKept")}`}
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
        {conversation ? (
          // Once hidden it goes by its place, even to those who may see it.
          <ConversationHead
            conversation={{ ...conversation, title: null }}
            names={names}
          />
        ) : (
          <div className="flex flex-col gap-4">
            <Alert icon={<Lock strokeWidth={1.5} />}>
              <AlertDescription>
                {t("hiddenConversations.unseenDelete")}
              </AlertDescription>
            </Alert>
            <div className="flex flex-col gap-1">
              <Text variant="meta">{t("hiddenConversations.sessionId")}</Text>
              <Code title={row.name_id}>{shortSessionId(row.name_id)}</Code>
            </div>
          </div>
        )}
        {mayGoOn ? (
          <Section title={t("hiddenConversations.reason")}>
            <ReasonChoice
              choices={DELETE_REASONS.map(([one, label]) => [one, t(label)])}
              value={reason}
              onChange={setReason}
            />
          </Section>
        ) : null}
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
                    {primary ? null : (
                      <span>{t("hiddenConversations.lostSessionsToo")}</span>
                    )}
                  </span>
                }
              />
            ) : primary ? null : (
              <SettingRow
                title={t("hiddenConversations.lostSessionsUnseen")}
                description={t(
                  conversation
                    ? "hiddenConversations.lostSessionsToo"
                    : "hiddenConversations.lostSessionsHint",
                )}
              />
            )}
          </RowList>
        </Section>
        {mayGoOn ? (
          <Memory deleted={memory} onChange={setMemory} primary={primary} />
        ) : null}
        <div className="flex flex-col gap-3">
          <Stays
            rows={[
              ...(conversation
                ? staysRows(t, conversation)
                : [
                    <SettingRow
                      key="unseen"
                      title={t("hiddenConversations.slack")}
                      description={t("hiddenConversations.staysUnseenHint")}
                    />,
                  ]),
              // Always said: a copy may be one the owner cannot see.
              <SettingRow
                key="copies"
                title={t("hiddenConversations.copiesStay")}
                description={t("hiddenConversations.copiesStayHint")}
              />,
              <SettingRow
                key="copied"
                title={t("hiddenConversations.copied")}
                description={t("hiddenConversations.copiedHint")}
              />,
            ]}
          />
          <Text variant="meta">
            {t("hiddenConversations.lostKeeps")}{" "}
            {t("hiddenConversations.outside")}{" "}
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
        {conversation === null ? (
          <Text variant="meta">{t("hiddenConversations.unsettledUnseen")}</Text>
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
          {primary ? null : (
            <AlertDescription>
              {t(
                row.primary_owner_told === false
                  ? "hiddenConversations.untoldPrimary"
                  : "hiddenConversations.tellPrimary",
              )}
            </AlertDescription>
          )}
        </Alert>
        {byPassword === undefined || passwordFirst ? null : (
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
        {mayGoOn ? (
          <StepActions>
            <Button asChild variant="outline">
              <Link to="/sessions/hidden/$id" params={{ id: row.id }}>
                {t("common.cancel")}
              </Link>
            </Button>
            <DisabledReason
              mode="control"
              reason={
                reason ? undefined : t("hiddenConversations.reasonNeeded")
              }
            >
              <Button
                type="submit"
                variant="destructive"
                busy={
                  (held || signIn.isPending || book.isPending) &&
                  t("common.working")
                }
              >
                {t(
                  byPassword === false
                    ? "hiddenConversations.signIn"
                    : "hiddenConversations.deleteAction",
                )}
              </Button>
            </DisabledReason>
          </StepActions>
        ) : null}
      </form>
    </Page>
  );
}
