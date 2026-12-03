import { infiniteQueryOptions, useInfiniteQuery } from "@tanstack/react-query";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type {
  ListMemoryHarvestRefusalsResponse,
  MemoryHarvestRefusalItem,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  EmptyState,
  GridTable,
  GridTableCell,
  GridTableColumnHeader,
  GridTableHeader,
  GridTableRow,
  RowLines,
  Section,
  Skeleton,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { useState } from "react";
import { scopedKey } from "../../api/queries.ts";
import {
  CursorListFailure,
  ListPagination,
  useCursorPage,
} from "../../components/list-pages.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { type MessageKey, useI18n } from "../../i18n/i18n.tsx";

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

// Format, separator, control and private-use characters: a recorded name may
// carry one meant to reorder or hide what is drawn beside it.
const UNDRAWN = /[\p{Cc}\p{Cf}\p{Co}\p{Zl}\p{Zp}]/gu;

/** The path with every character that is not drawn as itself named instead. */
export function shownPath(path: string): string {
  return path.replace(
    UNDRAWN,
    (char) =>
      `⟨U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`,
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
    <Section
      className="min-w-0"
      title={t("agent.memory.title")}
      description={t("agent.memory.hint")}
    >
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
        <LoadFailure error={pages.error} onRetry={() => void pages.refetch()} />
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
  );
}

// Time | reason | path; one card per row at 640px or less.
const COLUMNS = "max-content minmax(0,1fr) minmax(0,1.5fr)";
const ALIGN = ["start", "start", "start"] as const;

function RefusalTable({ rows }: { readonly rows: readonly Refusal[] }) {
  const { t, locale } = useI18n();
  const column = {
    time: t("agent.memory.column.time"),
    reason: t("agent.memory.column.reason"),
    path: t("agent.memory.column.path"),
  };
  return (
    <GridTable
      aria-label={t("agent.memory.title")}
      columns={COLUMNS}
      align={ALIGN}
      narrowAt={640}
      narrowCards={true}
      framed={true}
    >
      <GridTableHeader>
        <GridTableColumnHeader>{column.time}</GridTableColumnHeader>
        <GridTableColumnHeader>{column.reason}</GridTableColumnHeader>
        <GridTableColumnHeader>{column.path}</GridTableColumnHeader>
      </GridTableHeader>
      {rows.map((row, index) => {
        // A folder that could not be listed is recorded as the whole turn with
        // the path reason; it is not a name that cannot be a memory file.
        const reasonKey: MessageKey =
          row.path === WHOLE_TURN_PATH && row.reason === "path"
            ? "agent.memory.reason.folderUnread"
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
          <GridTableRow key={index}>
            <GridTableCell>
              <RowLines>
                <TableTime value={row.last_at} locale={locale} />
                {row.first_at !== row.last_at ? (
                  <Text variant="meta">
                    {t("agent.memory.firstAt")}{" "}
                    <TableTime value={row.first_at} locale={locale} />
                  </Text>
                ) : null}
              </RowLines>
            </GridTableCell>
            <GridTableCell cardLabel={column.reason} className="min-w-0">
              <Text as="span" className="min-w-0 whitespace-normal">
                {t(reasonKey)}
              </Text>
            </GridTableCell>
            <GridTableCell cardLabel={column.path} className="min-w-0">
              <Text
                as="span"
                dir="ltr"
                translate="no"
                className="min-w-0 wrap-anywhere font-mono"
                title={path}
              >
                {path}
              </Text>
            </GridTableCell>
          </GridTableRow>
        );
      })}
    </GridTable>
  );
}
