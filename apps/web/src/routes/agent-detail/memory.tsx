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
  Section,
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
import {
  CursorListFailure,
  ListPagination,
  useCursorPage,
} from "../../components/list-pages.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { OutcomeLine } from "../../components/outcome.tsx";
import { reasonRefusal } from "../../components/refusal.ts";
import { PHONE_LINE, PHONE_ROW } from "../../components/stacked-cells.ts";
import { type MessageKey, useI18n } from "../../i18n/i18n.tsx";
import { MemorySettings } from "./memory-settings.tsx";

/** Rows on one page of the list. */
export const REFUSAL_PAGE_SIZE = 50;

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
export function shownPath(path: string): string {
  return path.replace(UNDRAWN, named);
}

/** A body drawn the same way, its line breaks and tabs kept. */
export function shownBody(body: string): string {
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
              limit: REFUSAL_PAGE_SIZE,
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
              limit: REFUSAL_PAGE_SIZE,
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

/**
 * What harvests left out of the agent's memory folder, newest first: when,
 * why and which path. Never a file's body.
 */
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
  const { client } = useWerft();
  const [page, setPage] = useState(1);
  const pages = useInfiniteQuery(
    refusalPagesQuery(client, agentId, manages && mounted),
  );
  const listed = useCursorPage({
    list: pages,
    page,
    pageSize: REFUSAL_PAGE_SIZE,
    onPageChange: setPage,
  });
  const forbidden = !manages || isApiError(pages.error, "FORBIDDEN");
  // The tab only opens on an agent the screen has read, and an api that has the
  // route answers a missing agent with the same 404 as one that has none, so a
  // 404 here is an older api that does not list this yet.
  const unavailable = isApiError(pages.error) && pages.error.status === 404;
  return (
    <div className="flex min-w-0 flex-col gap-6">
      {manages ? <MemorySettings agentId={agentId} enabled={mounted} /> : null}
      <Section
        className="min-w-0"
        title={t("agent.memory.title")}
        description={t("agent.memory.hint")}
      >
        <IndexNotice agentId={agentId} enabled={manages && mounted} />
        {forbidden ? (
          <Text variant="sub">{t("agent.memory.forbidden")}</Text>
        ) : unavailable ? (
          <EmptyState
            framed
            size="sm"
            title={t("agent.memory.unavailable.title")}
            description={t("agent.memory.unavailable.body")}
          />
        ) : pages.isPending ? (
          <Skeleton lines={3} label={t("agent.memory.loading")} />
        ) : pages.error &&
          !pages.data?.pages.some((one) => one.items.length > 0) ? (
          <LoadFailure
            error={pages.error}
            onRetry={() => void pages.refetch()}
          />
        ) : listed.items.length === 0 ? (
          <EmptyState
            framed
            size="sm"
            title={t("agent.memory.empty")}
            description={t("agent.memory.emptyHint")}
          />
        ) : (
          <div
            aria-busy={listed.busy}
            data-busy={listed.busy}
            className="flex min-w-0 flex-col gap-4 transition-opacity data-[busy=true]:opacity-60 data-[busy=true]:delay-150"
          >
            <RefusalTable rows={listed.items} />
            <CursorListFailure list={pages} page={listed} />
            <ListPagination list={listed} />
          </div>
        )}
      </Section>
      {forbidden || unavailable ? null : (
        <HeldSection agentId={agentId} enabled={manages && mounted} />
      )}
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
    <Alert variant="amber" data-status="index-over" className="mb-4">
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

/**
 * Revisions kept outside the folder, newest first: when, why, which path and
 * whose turn, each body read one at a time. Nothing here lets one in.
 */
function HeldSection({
  agentId,
  enabled,
}: {
  readonly agentId: string;
  readonly enabled: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const [page, setPage] = useState(1);
  const pages = useInfiniteQuery(heldPagesQuery(client, agentId, enabled));
  const listed = useCursorPage({
    list: pages,
    page,
    pageSize: REFUSAL_PAGE_SIZE,
    onPageChange: setPage,
  });
  // An api from before this list answers 404; the refusals above say the rest.
  if (isApiError(pages.error) && pages.error.status === 404) return null;
  return (
    <Section
      className="min-w-0"
      title={t("agent.memory.held.title")}
      description={t("agent.memory.held.hint")}
    >
      {pages.isPending ? (
        <Skeleton lines={2} label={t("agent.memory.held.loading")} />
      ) : pages.error &&
        !pages.data?.pages.some((one) => one.items.length > 0) ? (
        <LoadFailure error={pages.error} onRetry={() => void pages.refetch()} />
      ) : listed.items.length === 0 ? (
        <Text variant="sub">{t("agent.memory.held.empty")}</Text>
      ) : (
        <div
          aria-busy={listed.busy}
          data-busy={listed.busy}
          className="flex min-w-0 flex-col gap-4 transition-opacity data-[busy=true]:opacity-60 data-[busy=true]:delay-150"
        >
          <HeldTable agentId={agentId} rows={listed.items} />
          <CursorListFailure list={pages} page={listed} />
          <ListPagination list={listed} />
        </div>
      )}
    </Section>
  );
}

// A reason is a sentence and a path has no spaces: both wrap.
const WRAPPED = `${PHONE_LINE} whitespace-normal wrap-anywhere`;

function HeldTable({
  agentId,
  rows,
}: {
  readonly agentId: string;
  readonly rows: readonly Held[];
}) {
  const { t, locale } = useI18n();
  const column = {
    time: t("agent.memory.column.time"),
    reason: t("agent.memory.column.reason"),
    path: t("agent.memory.column.path"),
    session: t("agent.memory.held.column.session"),
    body: t("agent.memory.held.column.body"),
  };
  return (
    <TableContainer label={t("agent.memory.held.title")} framed>
      <Table aria-label={t("agent.memory.held.title")} stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={0}>
              {column.time}
            </TableHead>
            <TableHead scope="col" ratio={1}>
              {column.reason}
            </TableHead>
            <TableHead scope="col" ratio={1.5}>
              {column.path}
            </TableHead>
            <TableHead scope="col" ratio={0}>
              {column.session}
            </TableHead>
            <TableHead scope="col" ratio={0} variant="actions">
              {column.body}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow
              key={`${row.document_id}:${row.revision}`}
              className={PHONE_ROW}
            >
              <TableCell className={PHONE_LINE}>
                <TableTime value={row.created_at} locale={locale} />
              </TableCell>
              <TableCell keepOnPhone className={WRAPPED}>
                {t(
                  Object.hasOwn(HELD_CAUSE_LABEL, row.cause)
                    ? HELD_CAUSE_LABEL[row.cause]
                    : "agent.memory.reason.unknown",
                )}
              </TableCell>
              <TableCell keepOnPhone className={WRAPPED}>
                <Text
                  as="span"
                  dir="ltr"
                  translate="no"
                  className="wrap-anywhere font-mono"
                  title={shownPath(row.path)}
                >
                  {shownPath(row.path)}
                </Text>
              </TableCell>
              <TableCell
                keepOnPhone
                className={PHONE_LINE}
                data-label={column.session}
              >
                {row.session_id ? (
                  <Link asChild variant="table">
                    <RouterLink
                      to="/sessions/$id"
                      params={{ id: row.session_id }}
                      title={row.session_id}
                    >
                      {row.turn_id === null
                        ? t("agent.memory.held.session")
                        : t("agent.memory.held.turn", { turn: row.turn_id })}
                    </RouterLink>
                  </Link>
                ) : (
                  <Text as="span" variant="meta">
                    {t("agent.memory.held.noSession")}
                  </Text>
                )}
              </TableCell>
              <TableCell keepOnPhone variant="actions" className={PHONE_LINE}>
                {row.erased_at ? (
                  <RowLines>
                    <Text
                      as="span"
                      variant="meta"
                      className="whitespace-normal wrap-anywhere"
                    >
                      {row.erased_by
                        ? t("agent.memory.held.erasedBy", {
                            name: row.erased_by.name,
                          })
                        : t("agent.memory.held.erasedAtRestore")}
                    </Text>
                    <TableTime value={row.erased_at} locale={locale} />
                  </RowLines>
                ) : (
                  <div className="flex min-w-0 flex-wrap justify-end gap-2 whitespace-normal max-md:justify-start">
                    <HeldBody agentId={agentId} row={row} />
                    <EraseRevision agentId={agentId} row={row} />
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
  const [open, setOpen] = useState(false);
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
    <Dialog open={open} onOpenChange={setOpen}>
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
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-[48rem]">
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
        <DialogFooter>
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

function RefusalTable({ rows }: { readonly rows: readonly Refusal[] }) {
  const { t, locale } = useI18n();
  const column = {
    time: t("agent.memory.column.time"),
    reason: t("agent.memory.column.reason"),
    path: t("agent.memory.column.path"),
  };
  return (
    <TableContainer label={t("agent.memory.title")} framed>
      <Table aria-label={t("agent.memory.title")} stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={0}>
              {column.time}
            </TableHead>
            <TableHead scope="col" ratio={1}>
              {column.reason}
            </TableHead>
            <TableHead scope="col" ratio={1.5}>
              {column.path}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, index) => {
            // A folder that could not be listed is recorded as the whole turn with
            // the path reason; it is not a name that cannot be a memory file.
            const reasonKey: MessageKey =
              row.path === WHOLE_TURN_PATH && row.reason === "path"
                ? "agent.memory.reason.folderUnread"
                : row.reason === "size" &&
                    row.cause != null &&
                    Object.hasOwn(SIZE_CAUSE_LABEL, row.cause)
                  ? SIZE_CAUSE_LABEL[row.cause]
                  : Object.hasOwn(REASON_LABEL, row.reason)
                    ? REASON_LABEL[row.reason]
                    : "agent.memory.reason.unknown";
            const path =
              row.path === WHOLE_TURN_PATH
                ? t("agent.memory.wholeTurn")
                : shownPath(row.path) +
                  ([...row.path].length >= RECORDED_PATH_LENGTH ? "…" : "");
            return (
              // A path and body make a row; neither is unique alone on a page.
              // biome-ignore lint/suspicious/noArrayIndexKey: the page's order is the server's
              <TableRow key={index} className={PHONE_ROW}>
                <TableCell className={PHONE_LINE}>
                  <RowLines>
                    <TableTime value={row.last_at} locale={locale} />
                    {row.first_at !== row.last_at ? (
                      <Text variant="meta">
                        {t("agent.memory.firstAt")}{" "}
                        <TableTime value={row.first_at} locale={locale} />
                      </Text>
                    ) : null}
                  </RowLines>
                </TableCell>
                <TableCell keepOnPhone className={WRAPPED}>
                  {t(reasonKey)}
                </TableCell>
                <TableCell keepOnPhone className={WRAPPED}>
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
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}
