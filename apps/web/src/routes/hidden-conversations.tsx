import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { HiddenConversationView } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { shortSessionId } from "@werft-ai/react/components";
import {
  Alert,
  AlertActions,
  AlertDescription,
  Badge,
  Button,
  Code,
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
  amountText,
  type ConversationNames,
  hiddenByText,
  hiddenConversationsQuery,
  placeText,
  Requester,
  RestoreDialog,
  SlackThreadButton,
  UndoDeletionButton,
  useConversationNames,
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

/**
 * What is hidden, whoever or whatever hid it, and what is next: for an owner
 * the sessions page's last tab, for anyone else their own conversations.
 */
export function HiddenConversationsScreen() {
  const { t } = useI18n();
  const cleanups = useHasPermission("session.workspace_list");
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <Page
        title={t(cleanups ? "menu.sessions" : "menu.hiddenConversations")}
        description={t(
          cleanups ? "sessionList.adminIntro" : "hiddenConversations.descOwn",
        )}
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
  const cleanups = useHasPermission("session.workspace_list");
  const listed = useQuery(hiddenConversationsQuery(client));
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
      ...[...(unused.data ?? []), ...(soon.data ?? [])].map(
        (one) => one.requested_by_user_id,
      ),
    ],
  );
  const news = useLocation({
    select: ({ state: { hiddenConversations: one } }) =>
      one?.restored
        ? "hiddenConversations.restored"
        : one?.undone
          ? "hiddenConversations.undoneReturns"
          : null,
  });
  useEffect(() => {
    if (!news) return;
    notify(t(news));
    // Said once: Back or a reload does not bring it over newer news.
    void navigate({
      to: ".",
      replace: true,
      state: ({ hiddenConversations: _, ...rest }) => rest,
    });
  }, [news, t, notify, navigate]);
  return (
    <div className="flex min-w-0 flex-col gap-10 [--werft-stack-gap:var(--werft-space-10)]">
      {cleanups ? <WithCounts /> : null}
      <JustHidden rows={listed.data ?? []} />
      <Hidden names={names} />
      <SoonHidden names={names} />
    </div>
  );
}

/** The tabs of all sessions, whose counts are read for who sees them alone. */
function WithCounts() {
  const navigate = useNavigate();
  const sessions = useSessionTabCounts();
  return (
    <SessionTabs
      value="hidden"
      counts={sessions.data}
      onPick={(status) =>
        void navigate({ to: "/sessions", search: status ? { status } : {} })
      }
    />
  );
}

/** What was just hidden, and what of it is still there to see to. */
function JustHidden({
  rows,
}: {
  readonly rows: readonly HiddenConversationView[];
}) {
  const { t } = useI18n();
  const banner = useRef<HTMLDivElement>(null);
  const hid = useLocation({
    select: ({ state }) => state.hiddenConversations?.hid,
  });
  const row = rows.find(({ id, state }) => id === hid && state === "hidden");
  const shown = row?.id;
  useEffect(() => {
    if (shown) banner.current?.focus({ preventScroll: true });
  }, [shown]);
  if (!row) return null;
  const { conversation } = row;
  const slack = conversation?.place.thread_url;
  return (
    <Alert
      ref={banner}
      role="status"
      tabIndex={-1}
      icon={<Check strokeWidth={1.5} />}
    >
      <AlertDescription>{t("hiddenConversations.done")}</AlertDescription>
      {conversation?.threads_stay ? (
        <AlertDescription>
          {t("hiddenConversations.threadsStay")}
        </AlertDescription>
      ) : null}
      {slack ? (
        <>
          <AlertDescription>
            {t("hiddenConversations.gone.slack")}
          </AlertDescription>
          <AlertActions>
            <SlackThreadButton url={slack} />
          </AlertActions>
        </>
      ) : null}
    </Alert>
  );
}

/** Goes to a conversation by a link; nothing is done to it before the next screen. */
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
  const input = useRef<HTMLInputElement>(null);
  const [empty, setEmpty] = useState(true);
  const [refused, setRefused] = useState<MessageKey | null>(null);
  const find = useMutation<unknown, ApiError, string>({
    mutationFn: (conversation) =>
      unwrap(
        client.GET("/v1/workspace/conversation-hiding-preview", {
          params: { query: { conversation } },
        }),
      ),
    onSuccess: (_, conversation) =>
      navigate({ to: "/sessions/hidden/new", search: { conversation } }),
    onError: (error) => {
      setRefused(
        error.code === "NOT_FOUND"
          ? "hiddenConversations.findNone"
          : errorKey(error.code),
      );
      input.current?.focus();
    },
  });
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
              {t("hiddenConversations.findHint")}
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
  const [query, setQuery] = useState("");
  const [finding, setFinding] = useState(false);
  const [restoring, setRestoring] = useState<HiddenConversationView | null>(
    null,
  );
  const [bringing, setBringing] = useState<UnusedSession | null>(null);
  const deletes = useHasPermission("conversation.delete");
  const cleanups = useHasPermission("session.workspace_list");
  const byPerson = useQuery(hiddenConversationsQuery(client));
  const byCleanup = useQuery({
    ...unusedSessionsQuery(client, "deleted"),
    enabled: cleanups,
  });
  const asked = [byPerson, ...(cleanups ? [byCleanup] : [])];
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
          ]
        : []),
    ]);
  });
  return (
    <Section
      title={
        <>
          {t("menu.hiddenConversations")}
          {all.length > 0 ? (
            <span className="font-normal text-description text-subtle-foreground">
              {" "}
              {all.length}
            </span>
          ) : null}
        </>
      }
      description={cleanups ? t("hiddenConversations.desc") : undefined}
      actions={
        deletes ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setFinding(true)}
          >
            {t("hiddenConversations.byLink")}
          </Button>
        ) : undefined
      }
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
      <FindDialog open={finding} onOpenChange={setFinding} />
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
  // Only a deletion is given a reason.
  const reason = row.delete_reason
    ? t(`hiddenConversations.deleteReason.${row.delete_reason}`)
    : null;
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
                {`${reason ? `${reason} · ` : ""}${t(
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
              {reason ? ` · ${reason}` : null}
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
      <TableCell>{reason ?? "—"}</TableCell>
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
        ) : row.deletion_cancellable ? (
          <UndoDeletionButton
            row={row}
            label={t("hiddenConversations.undoOf", { id })}
          />
        ) : null}
      </TableCell>
    </TableRow>
  );
}
