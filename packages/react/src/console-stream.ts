import type { Query, QueryClient } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import { type ApiClient, subscribeConsoleEvents } from "@werft-ai/client";
import type { ConsoleSessionChange } from "@werft-ai/contracts";
import { queryKeysOf } from "@werft-ai/core";
import { useEffect, useState } from "react";
import { useWerft } from "./provider.tsx";

/**
 * After a frame was drawn into the cache, the reads that bring it in line
 * with the server run at most once this long: at once for the first frame
 * after a quiet spell, then once at its end if more came.
 */
export const CONSOLE_ALIGN_MS = 15_000;
/** While the stream is open, what it may have missed is read this often. */
export const CONSOLE_COVER_MS = 60_000;

type Listed = { id: string; status: string };
type Page = { items: Listed[] };
type Pages = { pages: Page[] };
type Request = { request_id: string };

const isPage = (data: unknown): data is Page =>
  Array.isArray((data as Page | undefined)?.items) &&
  (data as Page).items.every(
    (item) => typeof item?.id === "string" && typeof item.status === "string",
  );
const isPages = (data: unknown): data is Pages =>
  Array.isArray((data as Pages | undefined)?.pages) &&
  (data as Pages).pages.every(isPage);

// The status a list's key filters on (`waitingSessions`: needs_input).
const statusFilterOf = (query: Query) => {
  for (const part of query.queryKey) {
    const status = (part as { status?: unknown } | null)?.status;
    if (typeof status === "string") return status;
  }
  return undefined;
};

const isSessionList = (query: Query) =>
  isPage(query.state.data) || isPages(query.state.data);

/**
 * Draws `changes` into what the cache holds before any read: each session
 * listed or opened takes its new status, a list filtered on a status drops
 * the sessions that left it, and an answered or lapsed request leaves its
 * session's requests and the inbox. What the cache cannot draw (a session or
 * request it never read) waits for the next read.
 */
export function applyConsoleChanges(
  queryClient: QueryClient,
  client: ApiClient,
  changes: readonly ConsoleSessionChange[],
): void {
  const keys = queryKeysOf(client);
  const byId = new Map(changes.map((change) => [change.session_id, change]));
  const page = (data: Page, filter: string | undefined): Page => {
    const items = data.items.flatMap((item) => {
      const change = byId.get(item.id);
      if (change === undefined) return [item];
      // Only a row its own status put in the list leaves on a new one: a
      // tab such as cut_off filters on more than the status it shows.
      if (item.status === filter && change.status !== filter) return [];
      return [{ ...item, status: change.status }];
    });
    return { ...data, items };
  };
  for (const query of queryClient
    .getQueryCache()
    .findAll({ queryKey: keys.sessions })) {
    const data = query.state.data;
    const filter = statusFilterOf(query);
    if (isPage(data)) {
      queryClient.setQueryData(query.queryKey, page(data, filter));
    } else if (isPages(data)) {
      queryClient.setQueryData(query.queryKey, {
        ...data,
        pages: data.pages.map((each) => page(each, filter)),
      });
    }
  }
  for (const change of changes) {
    const open = new Set(change.open_request_ids);
    queryClient.setQueryData<Listed>(keys.session(change.session_id), (d) =>
      d === undefined ? d : { ...d, status: change.status },
    );
    queryClient.setQueryData<{ items: Request[] }>(
      keys.pendingRequests(change.session_id),
      (d) =>
        d === undefined
          ? d
          : { ...d, items: d.items.filter((r) => open.has(r.request_id)) },
    );
  }
  queryClient.setQueryData<{
    items: { session_id: string; request: Request }[];
  }>(keys.answerablePendingRequests, (d) =>
    d === undefined
      ? d
      : {
          ...d,
          items: d.items.filter((item) => {
            const change = byId.get(item.session_id);
            return (
              change === undefined ||
              change.open_request_ids.includes(item.request.request_id)
            );
          }),
        },
  );
}

/** Reads again what the console's frames draw, `sessionIds`' own reads too. */
export function readConsoleAgain(
  queryClient: QueryClient,
  client: ApiClient,
  sessionIds: Iterable<string>,
): void {
  const keys = queryKeysOf(client);
  void queryClient.invalidateQueries({
    queryKey: keys.sessions,
    predicate: isSessionList,
  });
  void queryClient.invalidateQueries({
    queryKey: keys.answerablePendingRequests,
  });
  for (const id of sessionIds) {
    void queryClient.invalidateQueries({
      queryKey: keys.session(id),
      exact: true,
    });
    void queryClient.invalidateQueries({ queryKey: keys.pendingRequests(id) });
  }
}

/**
 * Runs `align` with what gathered: at once when it has not run for
 * CONSOLE_ALIGN_MS, otherwise once when that time is up.
 */
export function createAligner(
  align: (sessionIds: Set<string>) => void,
  schedule: (run: () => void, ms: number) => () => void = (run, ms) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
) {
  let gathered: Set<string> | null = null;
  let cancel: (() => void) | null = null;
  const run = () => {
    cancel = null;
    if (gathered === null) return;
    const ids = gathered;
    gathered = null;
    cancel = schedule(run, CONSOLE_ALIGN_MS);
    align(ids);
  };
  return {
    add(sessionIds: Iterable<string>) {
      gathered ??= new Set();
      for (const id of sessionIds) gathered.add(id);
      if (cancel === null) run();
    },
    stop() {
      cancel?.();
      cancel = null;
      gathered = null;
    },
  };
}

/**
 * Opens the console stream while `enabled`: each frame is drawn into the
 * cache at once, then read again within CONSOLE_ALIGN_MS; a `resync` reads
 * again at once, and while open everything it draws is read again every
 * CONSOLE_COVER_MS. `live`: the stream is open now.
 */
export function useConsoleStream(enabled = true): { live: boolean } {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const [live, setLive] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    const stop = new AbortController();
    const aligner = createAligner((ids) =>
      readConsoleAgain(queryClient, client, ids),
    );
    let cover: ReturnType<typeof setInterval> | undefined;
    void subscribeConsoleEvents(client, {
      signal: stop.signal,
      onState: (state) => {
        setLive(state === "open");
        clearInterval(cover);
        if (state === "open") {
          cover = setInterval(
            () => readConsoleAgain(queryClient, client, []),
            CONSOLE_COVER_MS,
          );
        }
      },
      onEvent: (event) => {
        if (event.event === "resync") {
          readConsoleAgain(queryClient, client, []);
          return;
        }
        applyConsoleChanges(queryClient, client, event.data.items);
        aligner.add(event.data.items.map((change) => change.session_id));
      },
    });
    return () => {
      stop.abort();
      aligner.stop();
      clearInterval(cover);
      setLive(false);
    };
  }, [client, queryClient, enabled]);

  return { live };
}
