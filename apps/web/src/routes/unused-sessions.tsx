import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type { ListSessionCleanupsResponse } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { shortSessionId } from "@werft-ai/react/components";
import {
  Button,
  Code,
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  formatTableDateTime,
  KeyValueList,
  Section,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Link as TextLink,
} from "@werft-ai/ui";
import { useState } from "react";
import { queryKeysOf, scopedKey } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import {
  type ConversationNames,
  Requester,
} from "../components/hidden-conversation.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { useNotify } from "../components/toast.tsx";
import {
  errorKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";

export type UnusedSession = ListSessionCleanupsResponse["items"][number];

/** Every session the cleanup hid (`deleted`), or hides next (`notified`). */
export const unusedSessionsQuery = (
  client: ApiClient,
  state: "deleted" | "notified",
) =>
  queryOptions({
    queryKey: scopedKey(client, "session-cleanups", state),
    queryFn: async () => {
      const items: UnusedSession[] = [];
      let cursor: string | null = null;
      do {
        const page = (await unwrap(
          client.GET("/v1/workspace/session-cleanups", {
            params: {
              query: { state, limit: 100, ...(cursor ? { cursor } : {}) },
            },
          }),
        )) as ListSessionCleanupsResponse;
        items.push(...page.items);
        cursor = page.next_cursor;
      } while (cursor);
      return items;
    },
  });

const CAUSES = {
  unused: "unusedSessions.cause.unused",
  person_deleted: "unusedSessions.cause.person_deleted",
  slack_removed: "unusedSessions.cause.slack_removed",
  recorded: "unusedSessions.cause.recorded",
} as const satisfies Record<string, MessageKey>;

const TOLD = {
  pending: "unusedSessions.told.pending",
  sent: "unusedSessions.told.sent",
  no_thread: "unusedSessions.told.no_thread",
  failed: "unusedSessions.told.failed",
} as const satisfies Record<UnusedSession["slack_notice"], MessageKey>;

/**
 * The product web only warns on a response value it does not know, so a newer
 * api can send one these tables lack; `Object.hasOwn` also keeps prototype
 * names such as `constructor` from reading as a hit.
 */
const known = (
  table: Readonly<Record<string, MessageKey>>,
  value: string,
): MessageKey | undefined =>
  Object.hasOwn(table, value) ? table[value] : undefined;

const causeText = (t: Translate, { cause }: UnusedSession) =>
  t(
    known(CAUSES, cause ?? "unused") ??
      ("unusedSessions.cause.unknown" as const),
  );

const titleOf = (t: Translate, { title }: UnusedSession) =>
  title ?? t("unusedSessions.untitled");

/** Whether the words typed name it: what a row of the table shows of it. */
export const unusedWords = (
  t: Translate,
  one: UnusedSession,
  names: ConversationNames,
) => [
  one.session_id,
  titleOf(t, one),
  names.agent(one.agent_id),
  names.person(one.requested_by_user_id),
  causeText(t, one),
];

/** One that is hidden though nobody hid it: it goes on a day of its own. */
export function UnusedRow({
  one,
  names,
  onRestore,
}: {
  readonly one: UnusedSession;
  readonly names: ConversationNames;
  readonly onRestore: () => void;
}) {
  const { t, locale } = useI18n();
  const restores = useHasPermission("session.cleanup_restore");
  const [open, setOpen] = useState(false);
  const id = shortSessionId(one.session_id);
  const title = titleOf(t, one);
  const agent = names.agent(one.agent_id);
  const day = (iso: string) =>
    formatTableDateTime(iso, locale, { dateAlone: true });
  const status =
    one.state === "purging"
      ? t("unusedSessions.purging")
      : one.restorable && one.purge_after
        ? t("hiddenConversations.deleteTag", { at: day(one.purge_after) })
        : t("unusedSessions.over");
  return (
    <TableRow>
      <TableCell
        summary={
          <span className="block truncate">{`${agent} · ${status}`}</span>
        }
      >
        <TextLink asChild variant="table">
          <button
            type="button"
            className="max-w-full cursor-pointer truncate text-left align-middle"
            onClick={() => setOpen(true)}
          >
            {title}
          </button>
        </TextLink>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent aria-describedby={undefined}>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
            </DialogHeader>
            <KeyValueList
              variant="grid"
              items={[
                { label: t("hiddenConversations.column.agent"), value: agent },
                {
                  label: t("hiddenConversations.column.requester"),
                  value: (
                    <Requester id={one.requested_by_user_id} names={names} />
                  ),
                },
                {
                  label: t("hiddenConversations.sessionId"),
                  value: <Code title={one.session_id}>{id}</Code>,
                },
                {
                  label: t("hiddenConversations.reason"),
                  value: causeText(t, one),
                },
                {
                  label: t("hiddenConversations.column.byAt"),
                  value: `${t("unusedSessions.auto")}${one.deleted_at ? ` · ${day(one.deleted_at)}` : ""}`,
                },
                {
                  label: t("unusedSessions.until"),
                  value:
                    one.restorable && one.purge_after
                      ? `${t("unusedSessions.untilDay", { at: day(one.purge_after) })}, ${t("unusedSessions.thenDeleted")}`
                      : status,
                },
              ]}
            />
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  {t("common.close")}
                </Button>
              </DialogClose>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </TableCell>
      <TableCell>{agent}</TableCell>
      <TableCell variant="nowrap" className="text-muted-foreground">
        {status}
      </TableCell>
      <TableCell variant="actions" keepOnPhone>
        {restores && one.restorable ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={t("hiddenConversations.restoreOf", {
              name: `${title} ${id}`,
            })}
            onClick={onRestore}
          >
            {t("hiddenConversations.restore")}
          </Button>
        ) : null}
      </TableCell>
    </TableRow>
  );
}

export function RestoreUnusedDialog({
  one,
  names,
  onClose,
}: {
  readonly one: UnusedSession | null;
  readonly names: ConversationNames;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const notify = useNotify();
  const restore = useMutation<unknown, ApiError, string>({
    mutationFn: (session_id) =>
      unwrap(
        client.POST("/v1/workspace/session-cleanups/{session_id}/restore", {
          params: { path: { session_id } },
        }),
      ),
    onSuccess: () => notify(t("unusedSessions.restored")),
    onError: ({ code }) =>
      notify(
        t(
          code === "REQUEST_STALE"
            ? "unusedSessions.restoreStale"
            : errorKey(code),
        ),
        { tone: "error" },
      ),
    onSettled: () => {
      onClose();
      void cache.invalidateQueries({
        queryKey: scopedKey(client, "session-cleanups"),
      });
      void cache.invalidateQueries({ queryKey: queryKeysOf(client).sessions });
    },
  });
  if (!one) return null;
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open && !restore.isPending) onClose();
      }}
      title={t("unusedSessions.restoreTitle")}
      consequence={
        <span className="flex flex-col gap-2">
          <span>
            <span className="font-medium text-foreground">
              {titleOf(t, one)}
            </span>
            {` · ${names.agent(one.agent_id)} · ${names.person(one.requested_by_user_id)}`}
          </span>
          <span>{t("unusedSessions.restoreWhat")}</span>
        </span>
      }
      confirmLabel={t("hiddenConversations.restore")}
      cancelLabel={t("common.cancel")}
      busy={restore.isPending}
      onConfirm={() => restore.mutate(one.session_id)}
    />
  );
}

/** What the cleanup hides next, and on which day. */
export function SoonHidden({ names }: { readonly names: ConversationNames }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const listed = useQuery({
    ...unusedSessionsQuery(client, "notified"),
    enabled: useHasPermission("session.workspace_list"),
  });
  const rows = listed.data ?? [];
  if (rows.length === 0 && !listed.error) return null;
  const day = (iso: string) =>
    formatTableDateTime(iso, locale, { dateAlone: true });
  return (
    <Section
      title={
        <>
          {t("unusedSessions.soon")}
          {rows.length > 0 ? (
            <span className="font-normal text-description text-subtle-foreground">
              {" "}
              {rows.length}
            </span>
          ) : null}
        </>
      }
      description={t("unusedSessions.soonHint")}
    >
      {listed.error ? (
        <LoadFailure
          error={listed.error}
          onRetry={() => void listed.refetch()}
        />
      ) : (
        <TableContainer label={t("unusedSessions.soon")}>
          <Table stackOnPhone>
            <TableHeader>
              <TableRow>
                <TableHead ratio={1}>{t("unusedSessions.session")}</TableHead>
                <TableHead ratio={1}>
                  {t("hiddenConversations.column.agent")}
                </TableHead>
                <TableHead ratio={0}>
                  {t("hiddenConversations.column.requester")}
                </TableHead>
                <TableHead ratio={0}>{t("unusedSessions.told")}</TableHead>
                <TableHead ratio={0}>{t("unusedSessions.lastUsed")}</TableHead>
                <TableHead ratio={0}>{t("unusedSessions.hideDay")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((one) => {
                const agent = names.agent(one.agent_id);
                const person = names.person(one.requested_by_user_id);
                const toldKey = known(TOLD, one.slack_notice);
                const told = toldKey ? t(toldKey) : "—";
                const hides = one.delete_after
                  ? day(one.delete_after)
                  : t("unusedSessions.hideDayPending");
                return (
                  <TableRow key={one.session_id}>
                    <TableCell
                      summary={
                        <>
                          <span className="block truncate">{`${agent} · ${person}`}</span>
                          <span className="block truncate">
                            {`${t("unusedSessions.lastUsed")} ${day(one.last_used_at)} · ${t("unusedSessions.hideDay")} ${hides}`}
                          </span>
                          <span className="block truncate">
                            {`${t("unusedSessions.told")} · ${told}`}
                          </span>
                        </>
                      }
                    >
                      <TextLink asChild variant="table">
                        <Link
                          to="/sessions/$id"
                          params={{ id: one.session_id }}
                        >
                          {titleOf(t, one)}
                        </Link>
                      </TextLink>
                    </TableCell>
                    <TableCell>{agent}</TableCell>
                    <TableCell>{person}</TableCell>
                    <TableCell>
                      {one.slack_permalink ? (
                        <TextLink
                          href={one.slack_permalink}
                          target="_blank"
                          newTabLabel={t("shell.docsNewTab")}
                        >
                          {told}
                        </TextLink>
                      ) : (
                        told
                      )}
                    </TableCell>
                    <TableCell>{day(one.last_used_at)}</TableCell>
                    <TableCell>{hides}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </Section>
  );
}
