import type {
  InfiniteData,
  UseInfiniteQueryResult,
} from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { cn, Pagination } from "@werft-ai/ui";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useI18n } from "../i18n/i18n.tsx";
import { MoreFailure } from "./paged-list-footer.tsx";

/** Rows one read asks for: at least the longest page, whatever the window. */
export const LIST_READ = 50;

const PHONE_ROWS = 12;
/** A table row, and what stands above and below a list: heads, filters, pager. */
const ROW_PX = 48;
const AROUND_PX = 380;

function rowsThatFit(): number {
  if (window.innerWidth < 768) return PHONE_ROWS;
  const fit = Math.floor((window.innerHeight - AROUND_PX) / ROW_PX);
  return Math.min(LIST_READ, Math.max(10, fit));
}

function onResize(changed: () => void) {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
}

/** Rows on a page: as many as the window is tall for, 10 to 50; 12 on a phone. */
export function usePerPage(): number {
  return useSyncExternalStore(onResize, rowsThatFit);
}

/** Where a page starts, 1-based; `replace` for a correction, not a step. */
export type GoTo = (
  from: number,
  options?: { readonly replace?: boolean },
) => void;

/** The `from` search param: a whole number from 2, else the first row. */
export function fromParam(value: unknown): number {
  const n =
    typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 1 ? n : 1;
}

/**
 * The first row shown, kept in the address: Back returns to the page before,
 * and a link opens the same rows. A screen whose filters write the address
 * leaves it out, which is the first page again.
 */
export function useListFrom(): readonly [number, GoTo] {
  const from = useSearch({
    strict: false,
    select: (search) => fromParam((search as { from?: unknown }).from),
  });
  const navigate = useNavigate();
  const goTo = useCallback<GoTo>(
    (next, options) =>
      void navigate({
        to: ".",
        // Not a param any route declares, so no route's types hold it.
        search: ((now: Record<string, unknown>) => {
          const { from: _, ...rest } = now;
          return next > 1 ? { ...rest, from: next } : rest;
        }) as never,
        replace: options?.replace ?? false,
        resetScroll: false,
      }),
    [navigate],
  );
  return [from, goTo];
}

export interface ListPage<T> {
  readonly items: readonly T[];
  /** 1-based position of the first row shown. */
  readonly start: number;
  readonly total: number | undefined;
  /** The count stopped here with rows left. */
  readonly over?: number | undefined;
  readonly hasNext: boolean;
  /** Rows on a full page. */
  readonly perPage: number;
  /** The rows shown are an earlier page's while the asked one is read. */
  readonly busy: boolean;
  readonly goTo: GoTo;
}

/** The number past which a long count reads "1,000개 넘음" and is no total. */
export const COUNT_STOPS = 1_000;

/** `from` while it has a row, else where the last page starts. */
export const rowOrLastPage = (
  from: number,
  rows: number,
  perPage: number,
): number =>
  from <= rows
    ? from
    : Math.max(0, Math.ceil(rows / perPage) - 1) * perPage + 1;

type CursorList<T> = UseInfiniteQueryResult<
  InfiniteData<{ readonly items: readonly T[] }>
>;

/**
 * One page of a list the API reads by cursor. A page is as long as the window
 * allows, whatever a read brings: reads are made in turn until the page asked
 * for is full, since a cursor only leads on. Rows that are gone move the
 * address to the last page; a read that failed leaves the rows before it,
 * with its retry under them.
 */
export function useCursorPage<T>({
  list,
  from,
  total,
  over,
  keep,
  stale = false,
  perPage: asked,
  goTo,
}: {
  readonly list: CursorList<T>;
  readonly from: number;
  /** Every row the list's filters match, when the API counts them. */
  readonly total?: number | undefined;
  /** In place of `total`, where the API stopped counting. */
  readonly over?: number | undefined;
  /** A choice the API cannot make: of each read, only these rows count. */
  readonly keep?: ((item: T) => boolean) | undefined;
  /** The rows belong to an earlier filter: neither move nor read on. */
  readonly stale?: boolean | undefined;
  /** Rows on a page, where not as many as the window is tall for. */
  readonly perPage?: number | undefined;
  readonly goTo: GoTo;
}): ListPage<T> {
  const fits = usePerPage();
  const perPage = asked ?? fits;
  const read = list.data?.pages.flatMap((page) => page.items) ?? [];
  const rows = keep ? read.filter(keep) : read;
  const more = list.hasNextPage;
  const wanted = more ? from : rowOrLastPage(from, rows.length, perPage);
  const full = !more || rows.length >= wanted + perPage - 1;
  const settled = !stale && list.data !== undefined && !list.isFetching;
  const failed = list.isError;
  const { fetchNextPage } = list;
  const reads = list.data?.pages.length;

  // biome-ignore lint/correctness/useExhaustiveDependencies: a read may come and go between two renders, so each one counts.
  useEffect(() => {
    if (!settled) return;
    if (wanted < from) goTo(wanted, { replace: true });
    // A failed read stays failed until asked again; reading on would loop.
    else if (!full && !failed) void fetchNextPage({ cancelRefetch: false });
  }, [reads, settled, wanted, from, full, failed, fetchNextPage, goTo]);

  const shown = useRef<number | null>(null);
  const start =
    full || rows.length === 0
      ? wanted
      : rowOrLastPage(shown.current ?? wanted, rows.length, perPage);
  useEffect(() => {
    shown.current = start;
  }, [start]);

  // A lagging count below the rows already read says nothing of the rest.
  const counted = more
    ? total !== undefined && total > rows.length
      ? total
      : undefined
    : rows.length;
  return {
    items: rows.slice(start - 1, start - 1 + perPage),
    start,
    total: stale ? undefined : counted,
    over: more && !stale ? over : undefined,
    hasNext: more || rows.length >= start + perPage,
    perPage,
    busy: !full && (!failed || list.isFetchingNextPage),
    goTo: (next, options) => {
      if (list.isFetchNextPageError && next > start)
        void fetchNextPage({ cancelRefetch: false });
      if (next !== from) goTo(next, options);
    },
  };
}

/** One page of a list already read whole. */
export function useClientPage<T>({
  items,
  from,
  goTo,
}: {
  /** Undefined while it is read. */
  readonly items: readonly T[] | undefined;
  readonly from: number;
  readonly goTo: GoTo;
}): ListPage<T> {
  const perPage = usePerPage();
  const start = items ? rowOrLastPage(from, items.length, perPage) : from;
  useEffect(() => {
    if (start < from) goTo(start, { replace: true });
  }, [start, from, goTo]);
  return {
    items: items?.slice(start - 1, start - 1 + perPage) ?? [],
    start,
    total: items?.length,
    hasNext: (items?.length ?? 0) >= start + perPage,
    perPage,
    busy: false,
    goTo,
  };
}

/** Where a page starts for a list that has no address: in a window, or beside another. */
export function useLocalFrom(): readonly [number, GoTo] {
  const [from, setFrom] = useState(1);
  return [from, setFrom];
}

/** Whether the rows run past one page. */
export function isPaged(list: ListPage<unknown>): boolean {
  return list.start > 1 || list.hasNext;
}

/**
 * The rows, a failed read and the way on. The last page's rows stay, paler,
 * while the next is read; a quick answer comes before they fade.
 */
export function ListFrame({
  list,
  busy = list.busy,
  className,
  children,
}: {
  readonly list: ListPage<unknown>;
  readonly busy?: boolean | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div
      aria-busy={busy}
      data-busy={busy}
      className={cn(
        "flex min-w-0 flex-col gap-4 transition-opacity data-[busy=true]:opacity-60 data-[busy=true]:delay-150",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Which rows these are and the way on, gone when every row fits on one page. */
export function ListPagination({
  list,
  above = 0,
}: {
  readonly list: ListPage<unknown>;
  /** Rows the screen puts before the first page's own, counted with them. */
  readonly above?: number | undefined;
}) {
  const { t, locale } = useI18n();
  const mark = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  const { start } = list;
  // The next page is read from its first row; the button keeps the focus.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the page changes.
  useEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    const top = mark.current?.parentElement;
    if (top && top.getBoundingClientRect().top < 0)
      top.scrollIntoView({ block: "start" });
  }, [start]);
  if (!isPaged(list)) return null;
  const count = new Intl.NumberFormat(locale);
  const place = {
    start: count.format(start > 1 ? start + above : start),
    end: count.format(above + start + list.items.length - 1),
  };
  const go = (from: number) => () => {
    pressed.current = true;
    list.goTo(from);
  };
  return (
    <div ref={mark} className="w-full">
      <Pagination
        className="mt-0"
        range={
          list.items.length === 0
            ? undefined
            : list.total !== undefined
              ? t("pagination.range", {
                  ...place,
                  total: count.format(above + list.total),
                })
              : list.over !== undefined
                ? t("pagination.rangeOver", {
                    ...place,
                    over: count.format(list.over),
                  })
                : t("pagination.rangeOpen", place)
        }
        onPrevious={
          start > 1 ? go(Math.max(1, start - list.perPage)) : undefined
        }
        onNext={list.hasNext ? go(start + list.perPage) : undefined}
        messages={{
          label: t("pagination.label"),
          previous: t("pagination.previous"),
          next: t("pagination.next"),
        }}
      />
    </div>
  );
}

/**
 * Why the last read of a cursor list failed, with its retry: the page that
 * failed to come, or the refresh of those already read.
 */
export function CursorListFailure({
  list,
}: {
  readonly list: CursorList<unknown>;
}) {
  const { t } = useI18n();
  if (!list.error) return null;
  return (
    <MoreFailure
      error={list.error}
      title={list.isFetchNextPageError ? t("pagination.nextFailed") : undefined}
      busy={list.isFetching}
      onRetry={() =>
        void (list.isFetchNextPageError
          ? list.fetchNextPage({ cancelRefetch: false })
          : list.refetch({ cancelRefetch: false }))
      }
    />
  );
}
