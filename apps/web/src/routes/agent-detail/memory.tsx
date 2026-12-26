import {
  infiniteQueryOptions,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import {
  type ApiClient,
  type ApiError,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import type {
  ListMemoryHarvestRefusalsResponse,
  ListMemoryHeldRevisionsResponse,
  MemoryHarvestRefusalItem,
  MemoryHeldRevisionItem,
  MemoryHeldRevisionResponse,
  MemoryIndexResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { LoadMoreButton } from "@werft-ai/react/components";
import {
  Alert,
  Button,
  CodeBlock,
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  EmptyState,
  Link,
  RowLines,
  SettingsSection,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import { scopedKey } from "../../api/queries.ts";
import { useRole } from "../../auth/guard.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { OutcomeLine } from "../../components/outcome.tsx";
import { reasonRefusal } from "../../components/refusal.ts";
import {
  PHONE_LINE,
  PHONE_ROW,
  WRAPPED_CELL,
} from "../../components/stacked-cells.ts";
import { dialogOf, useOpened } from "../../components/window-steps.tsx";
import { type MessageKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import { MemorySettings } from "./memory-settings.tsx";

/** Rows one read of a list asks for. */
const PAGE_SIZE = 50;

type Refusal = MemoryHarvestRefusalItem;

/** The path a turn refused whole is recorded under. */
const WHOLE_TURN_PATH = "(turn)";

/**
 * Code points a recorded path keeps: the server cuts a longer name here, so a
 * path this long may be a cut one. The screen cannot tell it from a name that
 * is exactly this long. Kept as a literal because the web reads contracts as
 * types only.
 */
const RECORDED_PATH_LENGTH = 200;

const REASON_LABEL = {
  path: "agent.memory.reason.path",
  size: "agent.memory.reason.size",
  file_count: "agent.memory.reason.file_count",
  folder_size: "agent.memory.reason.folder_size",
  secret: "agent.memory.reason.secret",
  variable_value: "agent.memory.reason.variable_value",
  sources_overflow: "agent.memory.reason.sources_overflow",
  source_deleted: "agent.memory.reason.source_deleted",
  check_failed: "agent.memory.reason.check_failed",
  no_turn: "agent.memory.reason.no_turn",
  other_agent: "agent.memory.reason.other_agent",
  memory_off: "agent.memory.reason.memory_off",
  memory_not_mounted: "agent.memory.reason.memory_not_mounted",
  turn_not_read_write: "agent.memory.reason.turn_not_read_write",
} as const satisfies Record<Refusal["reason"], MessageKey>;

// Which body was over a file's size; a row without a cause is from before
// the server recorded one.
const SIZE_CAUSE_LABEL = {
  handed_in: "agent.memory.reason.size.handed_in",
  merged: "agent.memory.reason.size.merged",
  held_apart: "agent.memory.reason.size.held_apart",
} as const satisfies Record<NonNullable<Refusal["cause"]>, MessageKey>;

type Held = MemoryHeldRevisionItem;

const HELD_CAUSE_LABEL = {
  held_apart: "agent.memory.held.cause.held_apart",
  instructions: "agent.memory.held.cause.instructions",
} as const satisfies Record<Held["cause"], MessageKey>;

// Format, separator, control and private-use characters: a recorded name may
// carry one meant to reorder or hide what is drawn beside it.
const UNDRAWN = /[\p{Cc}\p{Cf}\p{Co}\p{Zl}\p{Zp}]/gu;

const named = (char: string) =>
  `⟨U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`;

/** The path with every character that is not drawn as itself named instead. */
function shownPath(path: string): string {
  return path.replace(UNDRAWN, named);
}

/** A body drawn the same way, its line breaks and tabs kept. */
function shownBody(body: string): string {
  return body.replace(UNDRAWN, (char) =>
    char === "\n" || char === "\t" ? char : named(char),
  );
}

function refusalPagesQuery(
  client: ApiClient,
  agentId: string,
  enabled: boolean,
) {
  return infiniteQueryOptions({
    queryKey: scopedKey(client, "agent-memory-refusals", agentId),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/agents/{id}/memory/refusals", {
          params: {
            path: { id: agentId },
            query: {
              limit: PAGE_SIZE,
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ) as Promise<ListMemoryHarvestRefusalsResponse>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    enabled,
    retry: false,
  });
}

function heldPagesQuery(client: ApiClient, agentId: string, enabled: boolean) {
  return infiniteQueryOptions({
    queryKey: scopedKey(client, "agent-memory-held", agentId),
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/agents/{id}/memory/held", {
          params: {
            path: { id: agentId },
            query: {
              limit: PAGE_SIZE,
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ) as Promise<ListMemoryHeldRevisionsResponse>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    enabled,
    retry: false,
  });
}

function memoryIndexQuery(
  client: ApiClient,
  agentId: string,
  enabled: boolean,
) {
  return queryOptions({
    queryKey: scopedKey(client, "agent-memory-index", agentId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/memory/index", {
          params: { path: { id: agentId } },
        }),
      ) as Promise<MemoryIndexResponse>,
    enabled,
    retry: false,
  });
}

/** How the agent uses its memory, and what was not written to it. */
export function MemoryTab({
  agentId,
  manages,
  mounted,
}: {
  readonly agentId: string;
  /** Admin or the agent's admin: who the server answers. */
  readonly manages: boolean;
  /** Read once the tab has been opened. */
  readonly mounted: boolean;
}) {
  const { t } = useI18n();
  if (!manages) {
    return <Text variant="sub">{t("agent.memory.forbidden")}</Text>;
  }
  return (
    <div className="flex min-w-0 flex-col gap-8">
      <MemorySettings agentId={agentId} enabled={mounted} />
      <IndexNotice agentId={agentId} enabled={mounted} />
      <NotWritten agentId={agentId} enabled={mounted} />
    </div>
  );
}

/** Said when the index file is longer than what a session loads of it. */
function IndexNotice({
  agentId,
  enabled,
}: {
  readonly agentId: string;
  readonly enabled: boolean;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const index = useQuery(memoryIndexQuery(client, agentId, enabled)).data
    ?.index;
  if (!index?.over) return null;
  const count = new Intl.NumberFormat(locale);
  // A control host older than `length` judged `over` by UTF-8 bytes.
  const length: number | undefined = index.length;
  return (
    <Alert variant="amber" data-status="index-over">
      <output>
        {length === undefined
          ? t("agent.memory.index.overBytes", {
              lines: count.format(index.lines),
              bytes: count.format(index.bytes),
            })
          : t("agent.memory.index.over", {
              lines: count.format(index.lines),
              length: count.format(length),
            })}
      </output>
    </Alert>
  );
}

type NotWrittenRow = {
  readonly key: string;
  readonly at: string;
  readonly firstAt?: string;
  readonly path: string;
  readonly reason: string;
  /** The text kept apart, for a file that was not refused. */
  readonly held?: Held;
};

/** The time a list's unread rows are older than; empty once all are read. */
const readBackTo = (
  list: { readonly hasNextPage: boolean },
  rows: readonly NotWrittenRow[],
) => (list.hasNextPage ? (rows.at(-1)?.at ?? "") : "");

/**
 * What a turn left in the memory folder that was not written down, newest
 * first and why: files refused, whose text is gone, and texts kept apart,
 * which a person reads and erases one at a time. Nothing here lets one in.
 */
function NotWritten({
  agentId,
  enabled,
}: {
  readonly agentId: string;
  readonly enabled: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const refusals = useInfiniteQuery(
    refusalPagesQuery(client, agentId, enabled),
  );
  const held = useInfiniteQuery(heldPagesQuery(client, agentId, enabled));
  const refused = (refusals.data?.pages ?? []).flatMap((page, at) =>
    page.items.map((row, index) => refusedRow(t, row, `${at}:${index}`)),
  );
  const apart = (held.data?.pages ?? []).flatMap((page) =>
    page.items.map(
      (row): NotWrittenRow => ({
        key: `${row.document_id}:${row.revision}`,
        at: row.created_at,
        path: shownPath(row.path),
        reason: t(
          Object.hasOwn(HELD_CAUSE_LABEL, row.cause)
            ? HELD_CAUSE_LABEL[row.cause]
            : "agent.memory.reason.unknown",
        ),
        held: row,
      }),
    ),
  );
  // One list may be read further back than the other: a row older than what
  // either still has to give waits, or it would stand in the wrong place.
  const back = [readBackTo(refusals, refused), readBackTo(held, apart)]
    .sort()
    .at(-1) as string;
  const rows = [...refused, ...apart]
    .filter((row) => row.at >= back)
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const lists = [refusals, held];
  // An api from before a list answers 404 for its path; the other says the rest.
  const absent = (list: (typeof lists)[number]) =>
    isApiError(list.error) && list.error.status === 404;
  const failed = lists.find((list) => list.error !== null && !absent(list));
  const more = lists.filter((list) => list.hasNextPage);
  return (
    <SettingsSection
      title={t("agent.memory.title")}
      description={t("agent.memory.hint")}
    >
      {lists.some((list) => list.isPending) ? (
        <Skeleton lines={3} label={t("agent.memory.loading")} />
      ) : absent(refusals) ? (
        <EmptyState
          framed
          size="sm"
          title={t("agent.memory.unavailable.title")}
          description={t("agent.memory.unavailable.body")}
        />
      ) : (
        <>
          {rows.length > 0 ? (
            <NotWrittenTable agentId={agentId} rows={rows} />
          ) : failed ? null : (
            <EmptyState
              framed
              size="sm"
              title={t("agent.memory.empty")}
              description={t("agent.memory.emptyHint")}
            />
          )}
          {failed?.error ? (
            <LoadFailure
              error={failed.error}
              onRetry={() =>
                void (failed.isFetchNextPageError
                  ? failed.fetchNextPage()
                  : failed.refetch())
              }
            />
          ) : null}
          <LoadMoreButton
            hasMore={failed === undefined && more.length > 0}
            loading={lists.some((list) => list.isFetchingNextPage)}
            busy={lists.some((list) => list.isFetching)}
            onLoadMore={() => {
              for (const list of more) {
                void list.fetchNextPage({ cancelRefetch: false });
              }
            }}
            messages={{
              more: t("sessions.more"),
              loading: t("sessions.loadingMore"),
            }}
          />
        </>
      )}
    </SettingsSection>
  );
}

function refusedRow(t: Translate, row: Refusal, key: string): NotWrittenRow {
  // A folder that could not be listed is recorded as the whole turn with the
  // path reason; it is not a name that cannot be a memory file.
  const reason: MessageKey =
    row.path === WHOLE_TURN_PATH && row.reason === "path"
      ? "agent.memory.reason.folderUnread"
      : row.reason === "size" &&
          row.cause != null &&
          Object.hasOwn(SIZE_CAUSE_LABEL, row.cause)
        ? SIZE_CAUSE_LABEL[row.cause]
        : Object.hasOwn(REASON_LABEL, row.reason)
          ? REASON_LABEL[row.reason]
          : "agent.memory.reason.unknown";
  return {
    key,
    at: row.last_at,
    ...(row.first_at === row.last_at ? {} : { firstAt: row.first_at }),
    path:
      row.path === WHOLE_TURN_PATH
        ? t("agent.memory.wholeTurn")
        : shownPath(row.path) +
          ([...row.path].length >= RECORDED_PATH_LENGTH ? "…" : ""),
    reason: t(reason),
  };
}

function NotWrittenTable({
  agentId,
  rows,
}: {
  readonly agentId: string;
  readonly rows: readonly NotWrittenRow[];
}) {
  const { t, locale } = useI18n();
  return (
    <TableContainer label={t("agent.memory.title")} framed>
      <Table aria-label={t("agent.memory.title")} stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={1.5}>
              {t("agent.memory.column.text")}
            </TableHead>
            <TableHead scope="col" ratio={1}>
              {t("agent.memory.column.reason")}
            </TableHead>
            <TableHead scope="col" ratio={0}>
              {t("agent.memory.column.time")}
            </TableHead>
            <TableHead scope="col" ratio={0} variant="actions">
              <span className="sr-only">
                {t("agent.memory.column.actions")}
              </span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(({ key, at, firstAt, path, reason, held }) => (
            <TableRow key={key} className={PHONE_ROW}>
              <TableCell keepOnPhone className={WRAPPED_CELL}>
                <Text
                  as="span"
                  dir="ltr"
                  translate="no"
                  className="wrap-anywhere font-mono"
                  title={path}
                >
                  {path}
                </Text>
              </TableCell>
              <TableCell keepOnPhone className={WRAPPED_CELL}>
                {reason}
              </TableCell>
              <TableCell keepOnPhone className={PHONE_LINE}>
                <RowLines>
                  <TableTime value={at} locale={locale} />
                  {firstAt ? (
                    <Text variant="meta">
                      {t("agent.memory.firstAt")}{" "}
                      <TableTime value={firstAt} locale={locale} />
                    </Text>
                  ) : null}
                </RowLines>
              </TableCell>
              <TableCell
                keepOnPhone={held !== undefined}
                variant="actions"
                className={PHONE_LINE}
              >
                {held === undefined ? null : held.erased_at ? (
                  <RowLines>
                    <Text
                      as="span"
                      variant="meta"
                      className="whitespace-normal wrap-anywhere"
                    >
                      {held.erased_by
                        ? t("agent.memory.held.erasedBy", {
                            name: held.erased_by.name,
                          })
                        : t("agent.memory.held.erasedAtRestore")}
                    </Text>
                    <TableTime value={held.erased_at} locale={locale} />
                  </RowLines>
                ) : (
                  <div className="flex min-w-0 flex-wrap justify-end gap-2 whitespace-normal max-md:justify-start">
                    <HeldBody agentId={agentId} row={held} />
                    <EraseRevision agentId={agentId} row={held} />
                  </div>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

/**
 * Erasing one held revision's text for good, after a confirmation that says
 * what stays: its place, who and when, and the records of sessions that read it.
 */
function EraseRevision({
  agentId,
  row,
}: {
  readonly agentId: string;
  readonly row: Held;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const [confirming, setConfirming] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const path = shownPath(row.path);
  const erase = useMutation<unknown, ApiError>({
    mutationFn: () =>
      unwrap(
        client.POST(
          "/v1/agents/{id}/memory/revisions/{document_id}/{revision}/erase",
          {
            params: {
              path: {
                id: agentId,
                document_id: row.document_id,
                revision: row.revision,
              },
            },
          },
        ),
      ),
    onMutate: () => setRefused(null),
    onSuccess: async () => {
      setConfirming(false);
      // The body read before must not stay in this tab's cache.
      queryClient.removeQueries({
        queryKey: scopedKey(
          client,
          "agent-memory-held-body",
          agentId,
          row.document_id,
          String(row.revision),
        ),
      });
      await queryClient.invalidateQueries({
        queryKey: scopedKey(client, "agent-memory-held", agentId),
      });
    },
    onError: (error) => {
      setConfirming(false);
      setRefused(
        reasonRefusal(
          t,
          error,
          {
            deletion_record_not_written: "agent.memory.held.eraseNotRecorded",
            deletion_record_unconfirmed: "agent.memory.held.eraseUnconfirmed",
          },
          "agent.manage",
          role,
        ),
      );
    },
  });
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={t("agent.memory.held.eraseOf", {
          path,
          revision: row.revision,
        })}
        disabled={erase.isPending}
        onClick={() => setConfirming(true)}
      >
        {t("agent.memory.held.erase")}
      </Button>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("agent.memory.held.eraseTitle", { path })}
        consequence={t("agent.memory.held.eraseConsequence", {
          revision: row.revision,
        })}
        confirmLabel={t("agent.memory.held.erase")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        role="alertdialog"
        busy={erase.isPending}
        onConfirm={() => erase.mutate()}
      />
      {refused === null ? null : (
        // Under the buttons, not beside them: a refusal is longer than a
        // narrow cell has room for next to them.
        <div className="basis-full">
          <OutcomeLine outcome={{ kind: "error", text: refused }} />
        </div>
      )}
    </>
  );
}

/** One held revision's body, read when its dialog opens. */
function HeldBody({
  agentId,
  row,
}: {
  readonly agentId: string;
  readonly row: Held;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const { open, onOpenChange } = dialogOf(
    useOpened("held"),
    `${row.document_id}:${row.revision}`,
  );
  const read = useQuery({
    queryKey: scopedKey(
      client,
      "agent-memory-held-body",
      agentId,
      row.document_id,
      String(row.revision),
    ),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/memory/held/{document_id}/{revision}", {
          params: {
            path: {
              id: agentId,
              document_id: row.document_id,
              revision: row.revision,
            },
          },
        }),
      ) as Promise<MemoryHeldRevisionResponse>,
    enabled: open,
    retry: false,
  });
  const path = shownPath(row.path);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={t("agent.memory.held.viewOf", { path })}
        >
          {t("agent.memory.held.view")}
        </Button>
      </DialogTrigger>
      <DialogContent
        phone="page"
        backLabel={t("agent.memory.held.close")}
        className="max-h-[85vh] overflow-y-auto sm:max-w-[48rem]"
      >
        <DialogHeader>
          <DialogTitle>
            <span dir="ltr" translate="no" className="wrap-anywhere font-mono">
              {path}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t("agent.memory.held.bodyHint", { revision: row.revision })}
          </DialogDescription>
        </DialogHeader>
        {read.isPending ? (
          <Skeleton lines={4} label={t("agent.memory.held.bodyLoading")} />
        ) : read.error ? (
          <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
        ) : (
          <CodeBlock dir="ltr" translate="no">
            {shownBody(read.data.body)}
          </CodeBlock>
        )}
        {row.session_id ? (
          <Link asChild>
            <RouterLink to="/sessions/$id" params={{ id: row.session_id }}>
              {row.turn_id === null
                ? t("agent.memory.held.session")
                : t("agent.memory.held.turn", { turn: row.turn_id })}
            </RouterLink>
          </Link>
        ) : null}
        <DialogFooter closeOnly>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t("agent.memory.held.close")}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
