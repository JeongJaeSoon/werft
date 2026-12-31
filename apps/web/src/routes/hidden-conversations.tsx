import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  HiddenConversationView,
  ListConversationHideRequestsResponse,
  PreviewConversationHidingResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { shortSessionId } from "@werft-ai/react/components";
import {
  Alert,
  AlertActions,
  AlertDescription,
  Badge,
  Button,
  Code,
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DisabledReason,
  EmptyState,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FilterBar,
  formatTableDateTime,
  Input,
  Page,
  RefusalNote,
  SearchInput,
  Section,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  TableTime,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import {
  AgentMemoryButton,
  amountText,
  type ConversationNames,
  counted,
  hiddenByText,
  hiddenConversationsQuery,
  hiddenRefusalKey,
  hideRequestsQuery,
  placeText,
  Requester,
  RestoreDialog,
  reasonText,
  SlackThreadButton,
  UndoDeletionButton,
  useConversationNames,
  useIsPrimaryOwner,
  useMayUndo,
  useRereadHidden,
} from "../components/hidden-conversation.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { SEARCH_MAX } from "../components/search-term.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider, useNotify } from "../components/toast.tsx";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { SessionTabs, useSessionTabCounts } from "./sessions.tsx";
import {
  RestoreUnusedDialog,
  SoonHidden,
  UnusedRow,
  type UnusedSession,
  unusedSessionsQuery,
  unusedWords,
} from "./unused-sessions.tsx";

type HideRequest = ListConversationHideRequestsResponse["items"][number];

const hideButtonId = (id: string) => `hide-request-${id}`;
const BY_LINK_ID = "hide-by-link";

/**
 * The sessions page's last tab: what is hidden, whoever or whatever hid it,
 * what is next, and what people asked to have hidden. Each part is for those
 * who may read it.
 */
export function HiddenConversationsScreen() {
  const { t } = useI18n();
  const hides = useHasPermission("conversation.hide");
  const cleanups = useHasPermission("session.workspace_list");
  if (!hides && !cleanups) return <StatusScreen kind="not-found" />;
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <Page
        title={t("menu.sessions")}
        description={t("sessionList.adminIntro")}
      >
        <HiddenConversations />
      </Page>
    </ToastProvider>
  );
}

function HiddenConversations() {
  const { t } = useI18n();
  const { client } = useWerft();
  const navigate = useNavigate();
  const notify = useNotify();
  const sessions = useSessionTabCounts();
  const hides = useHasPermission("conversation.hide");
  const cleanups = useHasPermission("session.workspace_list");
  const listed = useQuery({
    ...hiddenConversationsQuery(client),
    enabled: hides,
  });
  const requests = useQuery({ ...hideRequestsQuery(client), enabled: hides });
  const unused = useQuery({
    ...unusedSessionsQuery(client, "deleted"),
    enabled: cleanups,
  });
  const soon = useQuery({
    ...unusedSessionsQuery(client, "notified"),
    enabled: cleanups,
  });
  const names = useConversationNames(
    (listed.data ?? []).map((row) => row.conversation),
    [
      ...(listed.data ?? []).map((row) => row.hidden_by_user_id),
      ...[
        ...(requests.data ?? []),
        ...(unused.data ?? []),
        ...(soon.data ?? []),
      ].map((one) => one.requested_by_user_id),
    ],
  );
  const restored = useLocation({
    select: ({ state }) => state.hiddenConversations?.restored,
  });
  useEffect(() => {
    if (!restored) return;
    notify(t("hiddenConversations.restored"));
    // Said once: Back or a reload does not bring it over newer news.
    void navigate({
      to: ".",
      replace: true,
      state: ({ hiddenConversations: _, ...rest }) => rest,
    });
  }, [restored, t, notify, navigate]);
  return (
    <div className="flex min-w-0 flex-col gap-10 [--werft-stack-gap:var(--werft-space-10)]">
      <SessionTabs
        value="hidden"
        counts={sessions.data}
        onPick={(status) =>
          void navigate({ to: "/sessions", search: status ? { status } : {} })
        }
      />
      <JustHidden rows={listed.data ?? []} />
      {hides ? <Requests names={names} /> : null}
      <Hidden names={names} />
      <SoonHidden names={names} />
    </div>
  );
}

/** What was just hidden, and what of it is still there to see to. */
function JustHidden({
  rows,
}: {
  readonly rows: readonly HiddenConversationView[];
}) {
  const { t } = useI18n();
  const primary = useIsPrimaryOwner();
  const banner = useRef<HTMLDivElement>(null);
  const hid = useLocation({
    select: ({ state }) => state.hiddenConversations?.hid,
  });
  const row = rows.find(
    ({ id, state }) => id === hid?.id && state === "hidden",
  );
  const shown = row?.id;
  useEffect(() => {
    if (shown) banner.current?.focus({ preventScroll: true });
  }, [shown]);
  if (!row) return null;
  const conversation = row.conversation;
  const slack = conversation?.place.thread_url;
  const memories = conversation?.memory_file_count ?? 0;
  const left = hid?.left ?? 0;
  const todo = [
    slack ? t("hiddenConversations.slack") : "",
    memories > 0 ? counted(t, "hiddenConversations.memory", memories) : "",
    left > 0 ? counted(t, "hiddenConversations.left", left) : "",
  ].filter(Boolean);
  return (
    <Alert
      ref={banner}
      role="status"
      tabIndex={-1}
      icon={<Check strokeWidth={1.5} />}
    >
      <AlertDescription>
        {t(
          primary
            ? "hiddenConversations.doneOwner"
            : conversation
              ? "hiddenConversations.done"
              : "hiddenConversations.doneUnseen",
        )}
      </AlertDescription>
      {todo.length > 0 ? (
        <AlertDescription>
          {t("hiddenConversations.todo", { what: todo.join(", ") })}
        </AlertDescription>
      ) : null}
      {slack || (memories > 0 && conversation?.agent_id) ? (
        <AlertActions>
          {slack ? <SlackThreadButton url={slack} /> : null}
          {memories > 0 && conversation?.agent_id ? (
            <AgentMemoryButton agentId={conversation.agent_id} />
          ) : null}
        </AlertActions>
      ) : null}
    </Alert>
  );
}

function Count({ of }: { readonly of: readonly unknown[] | undefined }) {
  return of?.length ? (
    <span className="font-normal text-description text-subtle-foreground">
      {" "}
      {of.length}
    </span>
  ) : null;
}

/** Who asked, when and why: nothing else of the conversation. */
function Requests({ names }: { readonly names: ConversationNames }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const notify = useNotify();
  const [finding, setFinding] = useState(false);
  const [hiding, setHiding] = useState<HideRequest | null>(null);
  const listed = useQuery(hideRequestsQuery(client));
  const requests = listed.data ?? [];

  const refuse = useMutation<unknown, ApiError, HideRequest>({
    mutationFn: ({ id }) =>
      unwrap(
        client.POST("/v1/workspace/conversation-hide-requests/{id}/refuse", {
          params: { path: { id } },
        }),
      ),
    onSuccess: (_, request) =>
      notify(
        t("hiddenConversations.refused", {
          name: names.person(request.requested_by_user_id),
        }),
      ),
    onSettled: (_, error, request) => {
      if (!error || error.code === "NOT_FOUND") {
        // The row leaves with the focus in it: the next one takes it.
        const at = requests.findIndex(({ id }) => id === request.id);
        const next = requests[at + 1];
        document
          .getElementById(next ? hideButtonId(next.id) : BY_LINK_ID)
          ?.focus();
        cache.setQueryData(hideRequestsQuery(client).queryKey, (now) =>
          now?.filter(({ id }) => id !== request.id),
        );
      }
      void listed.refetch();
    },
  });

  return (
    <Section
      title={
        <>
          {t("hiddenConversations.asks")}
          <Count of={listed.data} />
        </>
      }
      description={t("hiddenConversations.asksHint")}
      actions={
        <Button
          id={BY_LINK_ID}
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setFinding(true)}
        >
          {t("hiddenConversations.byLink")}
        </Button>
      }
    >
      {listed.isPending ? (
        <StatusScreen kind="loading" />
      ) : listed.error ? (
        <LoadFailure
          error={listed.error}
          onRetry={() => void listed.refetch()}
        />
      ) : requests.length === 0 ? (
        <Text variant="meta">{t("hiddenConversations.asksNone")}</Text>
      ) : (
        <TableContainer label={t("hiddenConversations.asks")}>
          <Table stackOnPhone>
            <TableHeader>
              <TableRow>
                <TableHead ratio={1}>
                  {t("hiddenConversations.askBy")}
                </TableHead>
                <TableHead ratio={1}>
                  {t("hiddenConversations.askAt")}
                </TableHead>
                <TableHead ratio={2}>
                  {t("hiddenConversations.reason")}
                </TableHead>
                <TableHead variant="actions">
                  <span className="sr-only">
                    {t("hiddenConversations.askActions")}
                  </span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {requests.map((request) => {
                const name = names.person(request.requested_by_user_id);
                const reason = request.reason
                  ? reasonText(t, request.reason)
                  : t("hiddenConversations.noReason");
                return (
                  <TableRow key={request.id}>
                    <TableCell
                      summary={`${formatTableDateTime(request.requested_at, locale, { now: Date.now() })} · ${reason}`}
                    >
                      {name}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      <TableTime value={request.requested_at} locale={locale} />
                    </TableCell>
                    <TableCell
                      className={
                        request.reason ? undefined : "text-muted-foreground"
                      }
                    >
                      {reason}
                    </TableCell>
                    <TableCell variant="actions" keepOnPhone>
                      <span className="inline-flex gap-1.5 as-rows:gap-3 max-md:as-rows:flex-col">
                        <Button
                          id={hideButtonId(request.id)}
                          type="button"
                          variant="outline"
                          size="sm"
                          aria-label={t("hiddenConversations.askHide", {
                            name,
                          })}
                          onClick={() => setHiding(request)}
                        >
                          {t("hiddenConversations.ok")}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          aria-label={t("hiddenConversations.askRefuse", {
                            name,
                          })}
                          aria-busy={
                            (refuse.isPending &&
                              refuse.variables.id === request.id) ||
                            undefined
                          }
                          onClick={() => {
                            if (!refuse.isPending) refuse.mutate(request);
                          }}
                        >
                          {t("hiddenConversations.refuse")}
                        </Button>
                      </span>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      {refuse.error ? (
        <RefusalNote>
          {t(
            refuse.error.code === "NOT_FOUND"
              ? "hiddenConversations.askGone"
              : errorKey(refuse.error.code),
          )}
        </RefusalNote>
      ) : null}
      <HideRequested
        request={hiding}
        names={names}
        onClose={() => setHiding(null)}
      />
      <FindDialog open={finding} onOpenChange={setFinding} />
    </Section>
  );
}

function HideRequested({
  request,
  names,
  onClose,
}: {
  readonly request: HideRequest | null;
  readonly names: ConversationNames;
  readonly onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const navigate = useNavigate();
  const notify = useNotify();
  const reread = useRereadHidden();
  const primary = useIsPrimaryOwner();
  const hide = useMutation<HiddenConversationView, ApiError, string>({
    mutationFn: async (id) =>
      (await unwrap(
        client.POST("/v1/workspace/hidden-conversations", {
          body: { hide_request_id: id },
        }),
      )) as HiddenConversationView,
    onSuccess: ({ id }) =>
      navigate({
        to: ".",
        replace: true,
        state: (previous) => ({
          ...previous,
          hiddenConversations: { hid: { id, left: 0 } },
        }),
      }),
    onError: (error) =>
      notify(
        t(
          error.code === "NOT_FOUND"
            ? "hiddenConversations.askGone"
            : hiddenRefusalKey(error),
        ),
        { tone: "error" },
      ),
    onSettled: () => {
      onClose();
      void reread();
    },
  });
  if (!request) return null;
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open && !hide.isPending) onClose();
      }}
      title={t("hiddenConversations.askTitle")}
      consequence={
        <span className="flex flex-col gap-2">
          <span className="font-medium text-foreground">
            {t("hiddenConversations.askWho", {
              name: names.person(request.requested_by_user_id),
              at: formatTableDateTime(request.requested_at, locale, {
                now: Date.now(),
              }),
              reason: request.reason
                ? reasonText(t, request.reason)
                : t("hiddenConversations.noReason"),
            })}
          </span>
          <span>{t("hiddenConversations.askWhat")}</span>
          <span>{t("hiddenConversations.askStays")}</span>
          <span>
            {t(
              primary
                ? "hiddenConversations.askToldOwner"
                : "hiddenConversations.askTold",
            )}
          </span>
        </span>
      }
      confirmLabel={t("hiddenConversations.ok")}
      cancelLabel={t("common.cancel")}
      busy={hide.isPending}
      onConfirm={() => hide.mutate(request.id)}
    />
  );
}

/** Looks a conversation up by a link; nothing is hidden before the next screen. */
function FindDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const navigate = useNavigate();
  const primary = useIsPrimaryOwner();
  const input = useRef<HTMLInputElement>(null);
  const [empty, setEmpty] = useState(true);
  const [refused, setRefused] = useState<MessageKey | null>(null);
  const refuse = (key: MessageKey) => {
    setRefused(key);
    input.current?.focus();
  };
  const find = useMutation<PreviewConversationHidingResponse, ApiError, string>(
    {
      mutationFn: async (conversation) =>
        (await unwrap(
          client.GET("/v1/workspace/conversation-hiding-preview", {
            params: { query: { conversation } },
          }),
        )) as PreviewConversationHidingResponse,
      onSuccess: (found, conversation) =>
        found.state === "hidden"
          ? refuse("hiddenConversations.already")
          : void navigate({
              to: "/sessions/hidden/new",
              search: { conversation },
            }),
      onError: (error) =>
        refuse(
          error.code === "NOT_FOUND"
            ? "hiddenConversations.findNone"
            : errorKey(error.code),
        ),
    },
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setRefused(null);
        setEmpty(true);
        onOpenChange(next);
      }}
    >
      <DialogContent aria-describedby={undefined}>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (find.isPending) return;
            const typed = input.current?.value.trim() ?? "";
            if (typed) find.mutate(typed);
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("hiddenConversations.byLink")}</DialogTitle>
          </DialogHeader>
          <Field>
            <FieldLabel>{t("hiddenConversations.find")}</FieldLabel>
            <Input
              ref={input}
              autoComplete="off"
              maxLength={2048}
              className="font-mono"
              onChange={(event) => {
                setEmpty(event.target.value.trim() === "");
                setRefused(null);
              }}
            />
            <FieldDescription>
              {t(
                primary
                  ? "hiddenConversations.findHintOwner"
                  : "hiddenConversations.findHint",
              )}
            </FieldDescription>
            <FieldError>{refused ? t(refused) : null}</FieldError>
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t("common.cancel")}
              </Button>
            </DialogClose>
            <DisabledReason
              mode="control"
              reason={empty ? t("hiddenConversations.findEmpty") : undefined}
            >
              <Button
                type="submit"
                busy={find.isPending && t("common.working")}
              >
                {t("hiddenConversations.findAction")}
              </Button>
            </DisabledReason>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Hidden({ names }: { readonly names: ConversationNames }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const primary = useIsPrimaryOwner();
  const [query, setQuery] = useState("");
  const [restoring, setRestoring] = useState<HiddenConversationView | null>(
    null,
  );
  const [bringing, setBringing] = useState<UnusedSession | null>(null);
  const hides = useHasPermission("conversation.hide");
  const cleanups = useHasPermission("session.workspace_list");
  const byPerson = useQuery({
    ...hiddenConversationsQuery(client),
    enabled: hides,
  });
  const byCleanup = useQuery({
    ...unusedSessionsQuery(client, "deleted"),
    enabled: cleanups,
  });
  const asked = [
    ...(hides ? [byPerson] : []),
    ...(cleanups ? [byCleanup] : []),
  ];
  const failed = asked.find(({ error }) => error);
  const all = [...(byPerson.data ?? []), ...(byCleanup.data ?? [])];
  const words = query.trim().toLocaleLowerCase(locale);
  const named = (texts: readonly string[]) =>
    texts.some((text) => text.toLocaleLowerCase(locale).includes(words));
  const unused = (byCleanup.data ?? []).filter((one) =>
    named(unusedWords(t, one, names)),
  );
  const rows = (byPerson.data ?? []).filter((row) => {
    const { conversation } = row;
    return named([
      row.name_id,
      ...(conversation
        ? [
            placeText(t, conversation.place),
            names.agent(conversation.agent_id),
            names.person(conversation.requested_by_user_id),
            hiddenByText(t, row, names),
            reasonText(t, row.reason),
          ]
        : []),
    ]);
  });
  return (
    <Section
      title={
        <>
          {t("menu.hiddenConversations")}
          <Count of={all} />
        </>
      }
      description={t(
        primary ? "hiddenConversations.descOwner" : "hiddenConversations.desc",
      )}
    >
      {failed?.error ? (
        <LoadFailure
          error={failed.error}
          onRetry={() => void failed.refetch()}
        />
      ) : asked.some(({ isPending }) => isPending) ? (
        <StatusScreen kind="loading" />
      ) : all.length === 0 ? (
        <EmptyState title={t("hiddenConversations.none")} />
      ) : (
        <div className="flex flex-col gap-4">
          <FilterBar>
            <SearchInput
              type="search"
              aria-label={t("hiddenConversations.search")}
              placeholder={t("hiddenConversations.search")}
              maxLength={SEARCH_MAX}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </FilterBar>
          {rows.length + unused.length === 0 ? (
            <Text role="status" variant="meta">
              {t("hiddenConversations.noMatch")}
            </Text>
          ) : (
            <TableContainer label={t("menu.hiddenConversations")}>
              <Table stackOnPhone>
                <TableHeader>
                  <TableRow>
                    <TableHead ratio={1}>
                      {t("hiddenConversations.column.conversation")}
                    </TableHead>
                    <TableHead ratio={0}>
                      {t("hiddenConversations.column.id")}
                    </TableHead>
                    <TableHead ratio={1}>
                      {t("hiddenConversations.column.agent")}
                    </TableHead>
                    <TableHead ratio={0}>
                      {t("hiddenConversations.column.requester")}
                    </TableHead>
                    <TableHead ratio={1}>
                      {t("hiddenConversations.reason")}
                    </TableHead>
                    <TableHead ratio={0}>
                      {t("hiddenConversations.column.byAt")}
                    </TableHead>
                    <TableHead ratio={0}>{t("unusedSessions.until")}</TableHead>
                    <TableHead variant="actions">
                      <span className="sr-only">
                        {t("hiddenConversations.restore")}
                      </span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <HiddenRow
                      key={row.id}
                      row={row}
                      names={names}
                      onRestore={() => setRestoring(row)}
                    />
                  ))}
                  {unused.map((one) => (
                    <UnusedRow
                      key={one.session_id}
                      one={one}
                      names={names}
                      onRestore={() => setBringing(one)}
                    />
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </div>
      )}
      <RestoreDialog
        row={restoring}
        names={names}
        onClose={() => setRestoring(null)}
      />
      <RestoreUnusedDialog
        one={bringing}
        names={names}
        onClose={() => setBringing(null)}
      />
    </Section>
  );
}

function HiddenRow({
  row,
  names,
  onRestore,
}: {
  readonly row: HiddenConversationView;
  readonly names: ConversationNames;
  readonly onRestore: () => void;
}) {
  const { t, locale } = useI18n();
  const mayUndo = useMayUndo();
  const { conversation } = row;
  const place = conversation
    ? placeText(t, conversation.place)
    : t("hiddenConversations.unseen");
  const id = shortSessionId(row.name_id);
  const agent = conversation ? names.agent(conversation.agent_id) : "—";
  const requester = conversation ? (
    <Requester id={conversation.requested_by_user_id} names={names} />
  ) : (
    "—"
  );
  const hiddenAt = formatTableDateTime(row.hidden_at, locale, {
    now: Date.now(),
  });
  // One session is what a row is anyway.
  const amount =
    conversation && conversation.sessions.length > 1
      ? amountText(t, conversation)
      : null;
  return (
    <TableRow>
      <TableCell
        summary={
          conversation ? (
            <>
              <span className="block truncate">
                <Code className="text-subtle-foreground">{id}</Code>
                {` · ${agent} · `}
                {requester}
                {amount ? ` · ${amount}` : null}
              </span>
              <span className="block truncate">
                {`${reasonText(t, row.reason)} · ${t(
                  "hiddenConversations.column.by",
                )} ${hiddenByText(t, row, names)} ${hiddenAt}`}
              </span>
              {row.state === "hidden" ? (
                <span className="block truncate">
                  {t("unusedSessions.anytimeLine")}
                </span>
              ) : null}
            </>
          ) : (
            <>
              <Code className="text-subtle-foreground">{id}</Code>
              {` · ${hiddenAt}`}
            </>
          )
        }
      >
        <span className="flex flex-col items-start">
          <TextLink asChild variant="table">
            <Link to="/sessions/hidden/$id" params={{ id: row.id }}>
              {place}
            </Link>
          </TextLink>
          {amount ? (
            <span className="text-description text-subtle-foreground max-md:hidden">
              {amount}
            </span>
          ) : null}
          {row.state === "delete_scheduled" && row.delete_after ? (
            <Badge variant="red">
              {t("hiddenConversations.deleteTag", {
                at: formatTableDateTime(row.delete_after, locale, {
                  dateAlone: true,
                }),
              })}
            </Badge>
          ) : row.state === "deleting" ? (
            <Badge variant="gray">{t("hiddenConversations.deleting")}</Badge>
          ) : row.deletion_released_at ? (
            <Badge variant="amber">
              {t("hiddenConversations.releasedTag")}
            </Badge>
          ) : null}
        </span>
      </TableCell>
      <TableCell>
        <Code className="text-subtle-foreground" title={row.name_id}>
          {id}
        </Code>
      </TableCell>
      <TableCell>{agent}</TableCell>
      <TableCell>{requester}</TableCell>
      <TableCell>{conversation ? reasonText(t, row.reason) : "—"}</TableCell>
      <TableCell>
        {conversation ? `${hiddenByText(t, row, names)} ` : null}
        <TableTime
          value={row.hidden_at}
          locale={locale}
          className="text-muted-foreground"
        />
      </TableCell>
      <TableCell>
        {row.state === "hidden" ? t("unusedSessions.anytime") : "—"}
      </TableCell>
      <TableCell variant="actions" keepOnPhone>
        {row.restorable ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={t("hiddenConversations.restoreOf", {
              name: `${place} ${id}`,
            })}
            onClick={onRestore}
          >
            {t("hiddenConversations.restore")}
          </Button>
        ) : mayUndo(row) ? (
          <UndoDeletionButton
            row={row}
            label={t("hiddenConversations.undoOf", { id })}
          />
        ) : null}
      </TableCell>
    </TableRow>
  );
}
