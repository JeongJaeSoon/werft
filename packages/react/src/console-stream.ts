import type { Query, QueryClient, QueryFilters } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import {
  type ApiClient,
  isApiError,
  subscribeConsoleEvents,
} from "@werft-ai/client";
import type { ConsoleSessionChange } from "@werft-ai/contracts";
import {
  answerablePendingRequestsQuery,
  consoleFrameFilter,
  consoleFrameKey,
  consoleFramesKey,
  meQuery,
  pendingRequestsQuery,
  scopedKey,
  sessionListStatesOf,
  sessionListStatusOf,
  sessionListsFilter,
  sessionQuery,
  workspacePermissionsQuery,
} from "@werft-ai/core";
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

type Listed = {
  id: string;
  status: string;
  state?: string | undefined;
  state_reason?: string | null | undefined;
};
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

const isSessionList = (query: Query) =>
  isPage(query.state.data) || isPages(query.state.data);

/** A session's last console frame, as the cache keeps it. */
export interface ConsoleFrame {
  readonly change: ConsoleSessionChange;
  /**
   * Counts every frame drawn here. The cache keeps an equal frame's object
   * from before, so only this tells a later frame from an earlier one.
   */
  readonly seq: number;
}

/** The last word of a DM of the reader's own, under the frame key `talk`. */
export interface TalkFrame {
  readonly agentId: string;
  readonly seq: number;
}

let framesDrawn = 0;

/** The session's last console frame, if one came. */
export function lastConsoleFrame(
  queryClient: QueryClient,
  client: ApiClient,
  sessionId: string,
): ConsoleFrame | undefined {
  return queryClient.getQueryData<ConsoleFrame>(
    consoleFrameKey(client, sessionId),
  );
}

/** The mutations of the answers to a session's requests. */
export const answerKey = (client: ApiClient, id: string) =>
  scopedKey(client, "answer", id);

/**
 * Lets go of the session's last frame once no answer can read it: the
 * session is out of running with no request open, and no answer to it is on
 * its way beyond the `settling` ones still counted as pending. An answer that
 * starts after reads no frame, so every frame it then sees came after it.
 */
export function dropEndedFrame(
  queryClient: QueryClient,
  client: ApiClient,
  sessionId: string,
  settling = 0,
): void {
  const frame = lastConsoleFrame(queryClient, client, sessionId)?.change;
  if (
    frame === undefined ||
    frame.status === "running" ||
    frame.open_request_ids.length > 0 ||
    queryClient.isMutating({ mutationKey: answerKey(client, sessionId) }) >
      settling
  ) {
    return;
  }
  queryClient.removeQueries(consoleFrameFilter(client, sessionId));
}

/** `session` as the frame says it stands; itself where that is no change. */
function standsAt(session: Listed, change: ConsoleSessionChange): Listed {
  const state = change.state ?? session.state;
  if (session.status === change.status && session.state === state)
    return session;
  return {
    ...session,
    status: change.status,
    // Why it is at a new state is the next read's to say.
    ...(session.state === state ? {} : { state, state_reason: null }),
  };
}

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
  const byId = new Map(changes.map((change) => [change.session_id, change]));
  // The same object comes back when nothing changed, so a frame about other
  // sessions leaves a cache entry, and its dataUpdatedAt, alone.
  const page = (
    data: Page,
    filter: string | undefined,
    states: readonly string[] | undefined,
  ): Page => {
    let changed = false;
    const items = data.items.flatMap((item) => {
      const change = byId.get(item.id);
      const next = change && standsAt(item, change);
      if (change === undefined || next === item) return [item];
      changed = true;
      if (states && change.state && !states.includes(change.state)) return [];
      // Only a row its own status put in the list leaves on a new one: a
      // tab such as cut_off filters on more than the status it shows.
      if (item.status === filter && change.status !== filter) return [];
      return [next ?? item];
    });
    return changed ? { ...data, items } : data;
  };
  const draw = (
    filters: QueryFilters,
    update: (data: unknown, query: Query) => unknown,
  ) => {
    for (const query of queryClient.getQueryCache().findAll(filters)) {
      const data = query.state.data;
      if (data === undefined) continue;
      const next = update(data, query);
      if (next !== data) query.setData(next);
    }
  };
  draw(sessionListsFilter(client), (data, query) => {
    const filter = sessionListStatusOf(query);
    const states = sessionListStatesOf(query);
    if (isPage(data)) return page(data, filter, states);
    if (!isPages(data)) return data;
    const pages = data.pages.map((each) => page(each, filter, states));
    return pages.some((each, at) => each !== data.pages[at])
      ? { ...data, pages }
      : data;
  });
  // Nothing observes a frame, and a later frame's write does not restart the
  // cache's drop timer from the first, so a frame would vanish while an
  // answer still reads it. An ended session's frame goes once no answer
  // reads it; dropping the scope drops the rest.
  queryClient.setQueryDefaults(consoleFramesKey(client), {
    gcTime: Infinity,
  });
  for (const change of changes) {
    // An answer refused after this frame reads here whether the request it
    // took out of the lists closed meanwhile.
    queryClient.setQueryData<ConsoleFrame>(
      consoleFrameKey(client, change.session_id),
      { change, seq: ++framesDrawn },
    );
    dropEndedFrame(queryClient, client, change.session_id);
    const open = new Set(change.open_request_ids);
    draw({ ...sessionQuery(client, change.session_id), exact: true }, (data) =>
      standsAt(data as Listed, change),
    );
    draw(pendingRequestsQuery(client, change.session_id), (data) => {
      const requests = data as { items: Request[] };
      const items = requests.items.filter((r) => open.has(r.request_id));
      return items.length === requests.items.length
        ? requests
        : { ...requests, items };
    });
  }
  draw(answerablePendingRequestsQuery(client), (data) => {
    const inbox = data as {
      items: { session_id: string; request: Request }[];
    };
    const items = inbox.items.filter((item) => {
      const change = byId.get(item.session_id);
      return (
        change === undefined ||
        change.open_request_ids.includes(item.request.request_id)
      );
    });
    return items.length === inbox.items.length ? inbox : { ...inbox, items };
  });
}

/** Reads again what the console's frames draw, `sessionIds`' own reads too. */
export function readConsoleAgain(
  queryClient: QueryClient,
  client: ApiClient,
  sessionIds: Iterable<string>,
): void {
  void queryClient.invalidateQueries({
    ...sessionListsFilter(client),
    predicate: isSessionList,
  });
  void queryClient.invalidateQueries(answerablePendingRequestsQuery(client));
  for (const id of sessionIds) {
    void queryClient.invalidateQueries({
      ...sessionQuery(client, id),
      exact: true,
    });
    void queryClient.invalidateQueries(pendingRequestsQuery(client, id));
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
  const { client, onUnauthorized } = useWerft();
  const queryClient = useQueryClient();
  const [live, setLive] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    const stop = new AbortController();
    const aligner = createAligner((ids) =>
      readConsoleAgain(queryClient, client, ids),
    );
    let cover: ReturnType<typeof setInterval> | undefined;
    const resync = () => {
      void queryClient.invalidateQueries(meQuery(client));
      void queryClient.invalidateQueries(workspacePermissionsQuery(client));
      readConsoleAgain(queryClient, client, []);
    };
    void subscribeConsoleEvents(client, {
      signal: stop.signal,
      onState: (state) => {
        setLive(state === "open");
        clearInterval(cover);
        if (state === "open") {
          cover = setInterval(resync, CONSOLE_COVER_MS);
        }
      },
      onEvent: (event) => {
        if (event.event === "resync") {
          // Told as a frame of no session: who listens for frames may have
          // missed some.
          queryClient.setQueryData(
            consoleFrameKey(client, "resync"),
            ++framesDrawn,
          );
          resync();
          return;
        }
        if (event.event === "talk") {
          queryClient.setQueryData<TalkFrame>(consoleFrameKey(client, "talk"), {
            agentId: event.data.agent_id,
            seq: ++framesDrawn,
          });
          return;
        }
        applyConsoleChanges(queryClient, client, event.data.items);
        aligner.add(event.data.items.map((change) => change.session_id));
      },
      // The stream ends on a refusal; only a 401 means the sign-in is gone.
      onError: (error) => {
        if (isApiError(error, "UNAUTHORIZED")) onUnauthorized?.();
      },
    });
    return () => {
      stop.abort();
      aligner.stop();
      clearInterval(cover);
      setLive(false);
    };
  }, [client, queryClient, enabled, onUnauthorized]);

  return { live };
}
