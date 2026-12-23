import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
  ListSessionCleanupsResponse,
  RestoreSessionCleanupResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Button,
  DisabledReason,
  EmptyState,
  formatTimestamp,
  LinkTab,
  LinkTabs,
  Page,
  RowList,
  SettingRow,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { scopedKey } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider, useNotify } from "../components/toast.tsx";
import {
  errorKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { SessionTabs, useSessionCounts } from "./sessions.tsx";

export type CleanupList = "notified" | "deleted" | "deferred";
export type SessionCleanupsSearch = { readonly tab?: CleanupList };

const LISTS: readonly CleanupList[] = ["notified", "deleted", "deferred"];
const PATH = "/sessions/cleanups";

type CleanupPage = ListSessionCleanupsResponse;
type Item = CleanupPage["items"][number];
type Counts = CleanupPage["counts"];
type DeferredReason = NonNullable<Item["deferred_reason"]>;

const TAB = {
  notified: "sessionCleanups.tab.notified",
  deleted: "sessionCleanups.tab.deleted",
  deferred: "sessionCleanups.tab.deferred",
} as const satisfies Record<CleanupList, MessageKey>;

const EMPTY = {
  notified: "sessionCleanups.empty.notified",
  deleted: "sessionCleanups.empty.deleted",
  deferred: "sessionCleanups.empty.deferred",
} as const satisfies Record<CleanupList, MessageKey>;

const EMPTY_HINT = {
  notified: "sessionCleanups.emptyHint.notified",
  deleted: "sessionCleanups.emptyHint.deleted",
  deferred: "sessionCleanups.emptyHint.deferred",
} as const satisfies Record<CleanupList, MessageKey>;

const NOTICE = {
  pending: "sessionCleanups.notice.pending",
  sent: "sessionCleanups.notice.sent",
  no_thread: "sessionCleanups.notice.no_thread",
  failed: "sessionCleanups.notice.failed",
} as const satisfies Record<Item["slack_notice"], MessageKey>;

const NOTICE_DETAIL = {
  no_thread: "sessionCleanups.noticeDetail.no_thread",
  failed: "sessionCleanups.noticeDetail.failed",
} as const satisfies Partial<Record<Item["slack_notice"], MessageKey>>;

const DEFERRED_REASON = {
  push_request_undecided:
    "sessionCleanups.deferredReason.push_request_undecided",
  recovery_required: "sessionCleanups.deferredReason.recovery_required",
} as const satisfies Record<DeferredReason, MessageKey>;

const DEFERRED_BADGE = {
  push_request_undecided:
    "sessionCleanups.deferredBadge.push_request_undecided",
  recovery_required: "sessionCleanups.deferredBadge.recovery_required",
} as const satisfies Record<DeferredReason, MessageKey>;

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

export function sessionCleanupsSearch(
  search: Record<string, unknown>,
): SessionCleanupsSearch {
  return search.tab === "deleted" || search.tab === "deferred"
    ? { tab: search.tab }
    : {};
}

const listKey = (client: ApiClient, list: CleanupList) =>
  scopedKey(client, "session-cleanups", list);

/**
 * How many of the caller's workspace sessions are deleted and can still be
 * restored; undefined while unknown, or for one who may not list them.
 */
export function useDeletedCount(): number | undefined {
  const { client } = useWerft();
  const lists = useHasPermission("session.admin_list");
  const read = useQuery({
    queryKey: scopedKey(client, "session-cleanups", "counts"),
    queryFn: () =>
      unwrap(
        client.GET("/v1/admin/session-cleanups", {
          params: { query: { state: "deleted", limit: 1 } },
        }),
      ) as Promise<CleanupPage>,
    enabled: lists,
  });
  return lists ? read.data?.counts.deleted : undefined;
}

/** The `deleted` list carries the sessions being purged too. */
const countOf = (counts: Counts, list: CleanupList) =>
  list === "deleted" ? counts.deleted + counts.purging : counts[list];

/** The sessions page's last tab: what the cleanup of unused sessions keeps track of. */
export function SessionCleanupsScreen() {
  const { t } = useI18n();
  if (!useHasPermission("session.admin_list")) {
    return <StatusScreen kind="not-found" />;
  }
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <Page
        title={t("sessionList.adminTitle")}
        description={t("sessionCleanups.description")}
      >
        <Cleanups />
      </Page>
    </ToastProvider>
  );
}

function Cleanups() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const navigate = useNavigate();
  const sessions = useSessionCounts(undefined, undefined);
  const { tab = "notified" } = sessionCleanupsSearch(
    useSearch({ strict: false }),
  );
  const listed = useInfiniteQuery({
    queryKey: listKey(client, tab),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/admin/session-cleanups", {
          params: {
            query: {
              state: tab,
              limit: 50,
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ) as Promise<CleanupPage>,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  });
  // Every page carries the workspace's counts; the latest is the freshest.
  const counts = listed.data?.pages.at(-1)?.counts;
  const items = listed.data?.pages.flatMap((page) => page.items) ?? [];
  const number = new Intl.NumberFormat(locale);

  return (
    <div className="flex min-w-0 flex-col gap-[var(--werft-space-block)]">
      <SessionTabs
        value="cleanups"
        counts={sessions.data}
        onPick={(status) =>
          void navigate({ to: "/sessions", search: status ? { status } : {} })
        }
      />
      <LinkTabs aria-label={t("sessionCleanups.tabs")}>
        {LISTS.map((list) => {
          const count = counts ? countOf(counts, list) : undefined;
          return (
            <LinkTab
              key={list}
              asChild
              current={list === tab}
              count={count}
              countLabel={
                count === undefined
                  ? undefined
                  : t("sessionCleanups.tabCount", {
                      count: number.format(count),
                    })
              }
            >
              <Link
                to={PATH}
                search={list === "notified" ? {} : { tab: list }}
                activeOptions={{ exact: true, includeSearch: true }}
              >
                {t(TAB[list])}
              </Link>
            </LinkTab>
          );
        })}
      </LinkTabs>
      {counts && counts.purged > 0 ? (
        <Text variant="meta">
          {t("sessionCleanups.purged", {
            count: number.format(counts.purged),
          })}
        </Text>
      ) : null}
      {listed.isPending ? (
        <StatusScreen kind="loading" />
      ) : listed.error ? (
        <LoadFailure
          error={listed.error}
          onRetry={() => void listed.refetch()}
        />
      ) : items.length === 0 ? (
        <EmptyState title={t(EMPTY[tab])} description={t(EMPTY_HINT[tab])} />
      ) : (
        <div className="flex flex-col gap-4">
          <RowList
            variant="joined"
            aria-label={t(TAB[tab])}
            // The settings layout zeroes the row inset; a framed list needs it.
            className="[--werft-row-padding-x:var(--werft-space-4)]"
          >
            {items.map((item) => (
              <CleanupRow key={item.session_id} list={tab} item={item} />
            ))}
          </RowList>
          {listed.hasNextPage ? (
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-disabled={listed.isFetchingNextPage || undefined}
                onClick={() => {
                  if (!listed.isFetchingNextPage) void listed.fetchNextPage();
                }}
              >
                {t("sessionCleanups.more")}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

function CleanupRow({
  list,
  item,
}: {
  readonly list: CleanupList;
  readonly item: Item;
}) {
  const { t, locale } = useI18n();
  const at = (iso: string) => formatTimestamp(iso, locale);
  const title = item.title ?? t("sessionCleanups.untitled");
  // A deleted session reads as not found until it is restored.
  const name =
    list === "deleted" ? (
      <span className="[overflow-wrap:anywhere]">{title}</span>
    ) : (
      <TextLink asChild className="[overflow-wrap:anywhere]">
        <Link to="/sessions/$id" params={{ id: item.session_id }}>
          {title}
        </Link>
      </TextLink>
    );
  const slack = item.slack_permalink ? (
    <TextLink
      href={item.slack_permalink}
      target="_blank"
      newTabLabel={t("sessionCleanups.newTab")}
    >
      {t("sessionCleanups.slackThread")}
    </TextLink>
  ) : null;
  const lines = linesOf(list, item, t, at);
  return (
    <SettingRow
      title={name}
      badge={<RowBadge list={list} item={item} />}
      description={
        <span className="flex flex-col gap-1">
          {lines.map((line) => (
            <span key={line}>{line}</span>
          ))}
          {slack ? <span>{slack}</span> : null}
        </span>
      }
      actions={
        list === "deleted" ? (
          <RestoreButton item={item} title={title} />
        ) : undefined
      }
    />
  );
}

function linesOf(
  list: CleanupList,
  item: Item,
  t: Translate,
  at: (iso: string) => string,
): string[] {
  if (list === "deferred") {
    return [
      item.deferred_at
        ? t("sessionCleanups.deferredAt", { at: at(item.deferred_at) })
        : "",
      item.deferred_reason
        ? t(
            known(DEFERRED_REASON, item.deferred_reason) ??
              "sessionCleanups.deferredReason.unknown",
          )
        : "",
    ].filter(Boolean);
  }
  if (list === "deleted") {
    return [
      item.deleted_at
        ? t("sessionCleanups.deletedAt", { at: at(item.deleted_at) })
        : "",
      item.purge_after
        ? t("sessionCleanups.purgeAfter", { at: at(item.purge_after) })
        : "",
      notRestorableText(item, t) ?? "",
    ].filter(Boolean);
  }
  return [
    t("sessionCleanups.lastUsed", { at: at(item.last_used_at) }),
    item.delete_after
      ? t("sessionCleanups.deleteAfter", { at: at(item.delete_after) })
      : t("sessionCleanups.deleteAfterPending"),
    item.slack_notice === "no_thread" || item.slack_notice === "failed"
      ? t(NOTICE_DETAIL[item.slack_notice])
      : "",
  ].filter(Boolean);
}

function RowBadge({
  list,
  item,
}: {
  readonly list: CleanupList;
  readonly item: Item;
}) {
  const { t } = useI18n();
  if (list === "deferred") {
    const key = item.deferred_reason
      ? known(DEFERRED_BADGE, item.deferred_reason)
      : undefined;
    return key ? <Badge variant="amber">{t(key)}</Badge> : null;
  }
  if (list === "deleted") {
    return item.state === "purging" ? (
      <Badge variant="gray">{t("sessionCleanups.purging")}</Badge>
    ) : null;
  }
  const variant =
    item.slack_notice === "failed"
      ? "red"
      : item.slack_notice === "sent"
        ? "gray"
        : "amber";
  const key = known(NOTICE, item.slack_notice);
  return key ? <Badge variant={variant}>{t(key)}</Badge> : null;
}

/** Why the restore button is off, or undefined while it can bring it back. */
function notRestorableText(item: Item, t: Translate): string | undefined {
  if (item.restorable) return undefined;
  return t(
    item.state === "purging"
      ? "sessionCleanups.notRestorable.purging"
      : "sessionCleanups.notRestorable.expired",
  );
}

function RestoreButton({
  item,
  title,
}: {
  readonly item: Item;
  readonly title: string;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const restores = useHasPermission("session.cleanup_restore");
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: scopedKey(client, "session-cleanups"),
    });
  const restore = useMutation<RestoreSessionCleanupResponse, ApiError>({
    mutationFn: () =>
      unwrap(
        client.POST("/v1/admin/session-cleanups/{session_id}/restore", {
          params: { path: { session_id: item.session_id } },
        }),
      ),
    onSuccess: async () => {
      notify(t("sessionCleanups.restored"));
      await refresh();
    },
    onError: (error) => {
      notify(
        error.code === "REQUEST_STALE"
          ? t("sessionCleanups.restoreStale")
          : t(errorKey(error.code)),
        { tone: "error" },
      );
      void refresh();
    },
  });
  if (!restores) return null;
  return (
    <DisabledReason
      mode="control"
      reason={notRestorableText(item, t)}
      aria-label={t("sessionCleanups.restoreFor", { title })}
    >
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-busy={restore.isPending || undefined}
        once={true}
        onClick={() => {
          if (!restore.isPending) restore.mutate();
        }}
      >
        {restore.isPending
          ? t("sessionCleanups.restoring")
          : t("sessionCleanups.restore")}
      </Button>
    </DisabledReason>
  );
}
