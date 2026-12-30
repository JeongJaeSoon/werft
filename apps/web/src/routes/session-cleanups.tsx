import {
  useInfiniteQuery,
  useMutation,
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
  LinkTab,
  LinkTabs,
  Page,
  RefusalNote,
  RowList,
  SettingRow,
  TableTime,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { ExternalLink } from "lucide-react";
import { Fragment } from "react";
import { scopedKey } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider, useNotify } from "../components/toast.tsx";
import { withNodes } from "../components/with-nodes.tsx";
import {
  errorKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { SessionTabs, useSessionTabCounts } from "./sessions.tsx";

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

/** The `deleted` list carries the sessions being purged too. */
const countOf = (counts: Counts, list: CleanupList) =>
  list === "deleted" ? counts.deleted + counts.purging : counts[list];

/** The sessions page's last tab: what the cleanup of unused sessions keeps track of. */
export function SessionCleanupsScreen() {
  const { t } = useI18n();
  if (!useHasPermission("session.workspace_list")) {
    return <StatusScreen kind="not-found" />;
  }
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <Page
        title={t("menu.sessions")}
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
  const sessions = useSessionTabCounts();
  const { tab = "notified" } = sessionCleanupsSearch(
    useSearch({ strict: false }),
  );
  const listed = useInfiniteQuery({
    queryKey: listKey(client, tab),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/workspace/session-cleanups", {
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
    <div className="flex min-w-0 flex-col gap-[var(--werft-space-block)] [--werft-stack-gap:var(--werft-space-block)]">
      <SessionTabs
        value="cleanups"
        counts={sessions.data}
        onPick={(status) =>
          void navigate({ to: "/sessions", search: status ? { status } : {} })
        }
      />
      <LinkTabs variant="segment" aria-label={t("sessionCleanups.tabs")}>
        {LISTS.map((list) => {
          const count = counts ? countOf(counts, list) : undefined;
          return (
            <LinkTab
              key={list}
              asChild
              current={list === tab}
              count={count || undefined}
              countLabel={
                !count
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
      {tab === "deleted" && counts && counts.purged > 0 ? (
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
            framed={false}
            aria-label={t(TAB[tab])}
            className="[--werft-row-padding-x:var(--werft-space-0)]"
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
  const { t } = useI18n();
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
      className="inline-flex items-center gap-1 font-normal text-description"
    >
      {t("sessionCleanups.slackThread")}
      <ExternalLink className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
    </TextLink>
  ) : null;
  const { when, why } = linesOf(list, item, t);
  return (
    <SettingRow
      title={name}
      badge={<RowBadge list={list} item={item} />}
      description={
        <span className="flex flex-col gap-1">
          {when.length > 0 ? (
            <span>
              {when.map(([key, iso], index) => (
                <Fragment key={key}>
                  {index > 0 ? " · " : null}
                  {iso === null ? t(key) : <Dated words={key} iso={iso} />}
                </Fragment>
              ))}
            </span>
          ) : null}
          {why ? <span>{why}</span> : null}
          {slack ? <span className="md:hidden">{slack}</span> : null}
        </span>
      }
      actions={
        slack || list === "deleted" ? (
          <>
            {slack ? <span className="max-md:hidden">{slack}</span> : null}
            {list === "deleted" ? (
              <RestoreButton item={item} title={title} />
            ) : null}
          </>
        ) : undefined
      }
    />
  );
}

/** Words about a day; the time of that day is a hover or a focus away. */
function Dated({
  words,
  iso,
}: {
  readonly words: MessageKey;
  readonly iso: string;
}) {
  const { t, locale } = useI18n();
  return withNodes((vars) => t(words, vars), {
    at: <TableTime value={iso} locale={locale} dateAlone />,
  });
}

/** When it was used and goes, on one line; and why it is as it is, under it. */
function linesOf(
  list: CleanupList,
  item: Item,
  t: Translate,
): {
  readonly when: readonly (readonly [MessageKey, string | null])[];
  readonly why: string | undefined;
} {
  if (list === "deferred") {
    return {
      when: item.deferred_at
        ? [["sessionCleanups.deferredAt", item.deferred_at]]
        : [],
      why: item.deferred_reason
        ? t(
            known(DEFERRED_REASON, item.deferred_reason) ??
              "sessionCleanups.deferredReason.unknown",
          )
        : undefined,
    };
  }
  if (list === "deleted") {
    return {
      when: [
        ...(item.deleted_at
          ? [["sessionCleanups.deletedAt", item.deleted_at] as const]
          : []),
        ...(item.purge_after
          ? [["sessionCleanups.purgeAfter", item.purge_after] as const]
          : []),
      ],
      why: notRestorableText(item, t),
    };
  }
  return {
    when: [
      ["sessionCleanups.lastUsed", item.last_used_at],
      item.delete_after
        ? ["sessionCleanups.deleteAfter", item.delete_after]
        : ["sessionCleanups.deleteAfterPending", null],
    ],
    why:
      item.slack_notice === "failed"
        ? t("sessionCleanups.noticeDetail.failed")
        : undefined,
  };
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
  const variant = item.slack_notice === "failed" ? "red" : "gray";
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
        client.POST("/v1/workspace/session-cleanups/{session_id}/restore", {
          params: { path: { session_id: item.session_id } },
        }),
      ),
    onSuccess: async () => {
      notify(t("sessionCleanups.restored"));
      await refresh();
    },
    onError: (error) => {
      // The list read again may no longer have this row, or its button on.
      if (error.code === "REQUEST_STALE")
        notify(t("sessionCleanups.restoreStale"), { tone: "error" });
      void refresh();
    },
  });
  if (!restores) return null;
  return (
    <>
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
          busy={restore.isPending && t("sessionCleanups.restoring")}
          onClick={() => {
            if (!restore.isPending) restore.mutate();
          }}
        >
          {t("sessionCleanups.restore")}
        </Button>
      </DisabledReason>
      {restore.error && restore.error.code !== "REQUEST_STALE" ? (
        <RefusalNote>{t(errorKey(restore.error.code))}</RefusalNote>
      ) : null}
    </>
  );
}
