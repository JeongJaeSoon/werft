/// <reference lib="dom" />
import { describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  type ApiClient,
  type ApiClientOptions,
  createApiClient,
} from "@werft-ai/client";
import type { ConsoleSessionChange } from "@werft-ai/contracts";
import {
  queryKeys,
  queryKeysOf,
  queryScopeFilter,
  scopedKey,
  withQueryScope,
} from "@werft-ai/core";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";
import {
  applyConsoleChanges,
  CONSOLE_ALIGN_MS,
  CONSOLE_COVER_MS,
  createAligner,
  useConsoleStream,
} from "./console-stream.ts";
import { WerftProvider } from "./index.ts";

const { renderHook, waitFor } = await setupDom();

const SCOPE = { actor: "user:u-1", workspace: "w-1" };

function seededCache(client: ApiClient) {
  const queryClient = new QueryClient();
  const keys = queryKeysOf(client);
  const ids = Array.from({ length: 5 }, () => randomUUID());
  const waiting = (id: string) => ({ id, status: "needs_input", title: id });
  queryClient.setQueryData(keys.waitingSessions, {
    items: ids.map(waiting),
    next_cursor: null,
  });
  queryClient.setQueryData(keys.sessions, {
    pages: [{ items: ids.map(waiting), next_cursor: null }],
    pageParams: [null],
  });
  const [first] = ids as [string];
  queryClient.setQueryData(keys.session(first), {
    id: first,
    status: "needs_input",
  });
  queryClient.setQueryData(keys.pendingRequests(first), {
    items: [{ request_id: "req-a" }, { request_id: "req-b" }],
    answerable: true,
  });
  queryClient.setQueryData(keys.answerablePendingRequests, {
    items: ids.map((id) => ({
      session_id: id,
      request: { request_id: id === first ? "req-a" : `req-${id}` },
    })),
    more: false,
  });
  return { queryClient, keys, ids, first };
}

const scoped = (fetch?: (request: Request) => Promise<Response>) =>
  withQueryScope(
    createApiClient({
      baseUrl: "https://console.test",
      ...(fetch === undefined
        ? {}
        : {
            fetch: fetch as unknown as NonNullable<ApiClientOptions["fetch"]>,
          }),
    }),
    SCOPE,
  );

const answered = (sessionId: string): ConsoleSessionChange => ({
  session_id: sessionId,
  status: "running",
  open_request_ids: [],
});

describe("the console stream's frames draw into the cache", () => {
  test("a session that no longer waits leaves the badge at once: 5 becomes 4", () => {
    const client = scoped();
    const { queryClient, keys, ids, first } = seededCache(client);
    const count = () =>
      (queryClient.getQueryData(keys.waitingSessions) as { items: unknown[] })
        .items.length;
    expect(count()).toBe(5);

    applyConsoleChanges(queryClient, client, [answered(first)]);

    expect(count()).toBe(4);
    const all = queryClient.getQueryData(keys.sessions) as {
      pages: { items: { id: string; status: string }[] }[];
    };
    // The unfiltered list keeps it, with its new status.
    expect(all.pages[0]?.items.find((item) => item.id === first)?.status).toBe(
      "running",
    );
    expect(
      (queryClient.getQueryData(keys.session(first)) as { status: string })
        .status,
    ).toBe("running");
    expect(
      (
        queryClient.getQueryData(keys.pendingRequests(first)) as {
          items: unknown[];
        }
      ).items,
    ).toEqual([]);
    const inbox = queryClient.getQueryData(keys.answerablePendingRequests) as {
      items: { session_id: string }[];
    };
    expect(inbox.items.map((item) => item.session_id)).toEqual(ids.slice(1));
  });

  test("a request still open stays, the one answered leaves", () => {
    const client = scoped();
    const { queryClient, keys, first } = seededCache(client);
    applyConsoleChanges(queryClient, client, [
      { session_id: first, status: "needs_input", open_request_ids: ["req-b"] },
    ]);
    expect(
      (
        queryClient.getQueryData(keys.pendingRequests(first)) as {
          items: { request_id: string }[];
        }
      ).items,
    ).toEqual([{ request_id: "req-b" }]);
    expect(
      (queryClient.getQueryData(keys.waitingSessions) as { items: unknown[] })
        .items,
    ).toHaveLength(5);
  });

  test("a list filtered on more than the status it shows keeps its rows", () => {
    const client = scoped();
    const queryClient = new QueryClient();
    const id = randomUUID();
    // The sessions screen's cut-off tab: idle rows under a cut_off filter.
    const key = [
      ...queryKeysOf(client).sessions,
      "status",
      { status: "cut_off" },
    ];
    queryClient.setQueryData(key, {
      pages: [{ items: [{ id, status: "idle" }], next_cursor: null }],
      pageParams: [null],
    });
    applyConsoleChanges(queryClient, client, [
      { session_id: id, status: "idle", open_request_ids: [] },
    ]);
    expect(
      (queryClient.getQueryData(key) as { pages: { items: unknown[] }[] })
        .pages[0]?.items,
    ).toEqual([{ id, status: "idle" }]);
  });

  test("a session takes the frame's state, without the reason of the one it left, and leaves the tabs it is no longer under", () => {
    const client = scoped();
    const queryClient = new QueryClient();
    const id = randomUUID();
    const keys = queryKeysOf(client);
    const tab = (state: string) => [...keys.sessions, "status", { state }];
    const idle = {
      id,
      status: "idle",
      state: "idle",
      state_reason: null,
    };
    for (const key of [keys.sessions, tab("idle,stopped"), tab("idle")])
      queryClient.setQueryData(key, { items: [idle], next_cursor: null });
    queryClient.setQueryData(keys.session(id), {
      ...idle,
      state: "queued",
      state_reason: "waiting_for_slot",
    });
    // Stopped by a person: its status alone would have told of no change.
    applyConsoleChanges(queryClient, client, [
      {
        session_id: id,
        status: "idle",
        state: "stopped",
        open_request_ids: [],
      },
    ]);
    const stopped = { ...idle, state: "stopped" };
    const items = (key: readonly unknown[]) =>
      queryClient.getQueryData<{ items: object[] }>(key)?.items;
    expect(items(keys.sessions)).toEqual([stopped]);
    expect(items(tab("idle,stopped"))).toEqual([stopped]);
    expect(items(tab("idle"))).toEqual([]);
    expect(queryClient.getQueryData<object>(keys.session(id))).toEqual(stopped);
  });

  test("a session the cache never read is left for the next read", () => {
    const client = scoped();
    const { queryClient, keys } = seededCache(client);
    const before = queryClient.getQueryData(keys.waitingSessions);
    applyConsoleChanges(queryClient, client, [answered(randomUUID())]);
    expect(queryClient.getQueryData(keys.waitingSessions)).toEqual(before);
  });

  test("a frame that changes no row leaves every entry and its dataUpdatedAt alone", () => {
    const client = scoped();
    const { queryClient, keys, first } = seededCache(client);
    const entries = [
      keys.waitingSessions,
      keys.sessions,
      keys.session(first),
      keys.pendingRequests(first),
      keys.answerablePendingRequests,
    ];
    // A fixed old time: a write, whatever it holds, would move it to now.
    for (const key of entries) {
      queryClient.setQueryData(key, queryClient.getQueryData(key), {
        updatedAt: 1,
      });
    }
    const before = entries.map((key) => queryClient.getQueryData(key));

    applyConsoleChanges(queryClient, client, [
      answered(randomUUID()),
      {
        session_id: first,
        status: "needs_input",
        open_request_ids: ["req-a", "req-b"],
      },
    ]);

    expect(
      entries.map((key) => queryClient.getQueryState(key)?.dataUpdatedAt),
    ).toEqual(entries.map(() => 1));
    entries.forEach((key, at) => {
      expect(queryClient.getQueryData(key)).toBe(before[at]);
    });
  });

  test("a frame is kept for its session under its own scope only", () => {
    const client = scoped();
    const other = withQueryScope(
      createApiClient({ baseUrl: "https://console.test" }),
      {
        actor: "user:u-2",
        workspace: "w-1",
      },
    );
    const queryClient = new QueryClient();
    const id = randomUUID();
    applyConsoleChanges(queryClient, client, [answered(id)]);
    expect(
      queryClient.getQueryData(queryKeysOf(client).consoleFrame(id)),
    ).toEqual({ change: answered(id), seq: expect.any(Number) });
    expect(
      queryClient.getQueryData(queryKeysOf(other).consoleFrame(id)),
    ).toBeUndefined();
  });

  test("a frame stays until its scope is dropped, and goes with it", () => {
    const client = scoped();
    const otherScope = { actor: "user:u-2", workspace: "w-1" };
    const other = withQueryScope(
      createApiClient({ baseUrl: "https://console.test" }),
      otherScope,
    );
    // Outside a browser the cache keeps entries forever by default.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { gcTime: 5 * 60 * 1000 } },
    });
    const id = randomUUID();
    applyConsoleChanges(queryClient, client, [answered(id)]);
    applyConsoleChanges(queryClient, other, [answered(id)]);
    const frame = queryKeysOf(client).consoleFrame(id);
    expect(queryClient.getQueryCache().find({ queryKey: frame })?.gcTime).toBe(
      Infinity,
    );
    const sessions = queryKeysOf(client).sessions;
    queryClient.setQueryData(sessions, { items: [] });
    expect(
      queryClient.getQueryCache().find({ queryKey: sessions })?.gcTime,
    ).toBe(5 * 60 * 1000);
    queryClient.removeQueries(queryScopeFilter(SCOPE));
    expect(queryClient.getQueryData(frame)).toBeUndefined();
    expect(
      queryClient.getQueryData(queryKeysOf(other).consoleFrame(id)),
    ).toEqual({ change: answered(id), seq: expect.any(Number) });
  });

  test("an ended session's frame goes when no answer is on its way; a running or waiting one stays", () => {
    const client = scoped();
    const queryClient = new QueryClient();
    const [ended, running, waiting] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    applyConsoleChanges(queryClient, client, [
      { session_id: ended, status: "stopped", open_request_ids: [] },
      answered(running),
      { session_id: waiting, status: "idle", open_request_ids: ["req-a"] },
    ]);
    const frame = (id: string) =>
      queryClient.getQueryCache().find({
        queryKey: queryKeysOf(client).consoleFrame(id),
        exact: true,
      });
    expect(frame(ended)).toBeUndefined();
    expect(frame(running)).toBeDefined();
    expect(frame(waiting)).toBeDefined();
  });

  test("a session that stopped leaves the home screen's running list", () => {
    const client = scoped();
    const queryClient = new QueryClient();
    const [id, other] = [randomUUID(), randomUUID()];
    const key = [...queryKeysOf(client).sessions, "home", "running"];
    queryClient.setQueryData(key, {
      items: [
        { id, status: "running" },
        { id: other, status: "running" },
      ],
      next_cursor: null,
    });
    applyConsoleChanges(queryClient, client, [
      { session_id: id, status: "stopped", open_request_ids: [] },
    ]);
    expect(
      (queryClient.getQueryData(key) as { items: { id: string }[] }).items.map(
        (item) => item.id,
      ),
    ).toEqual([other]);
  });
});

describe("the reads that bring a drawn cache in line", () => {
  test("run at once for the first frame, then at most once every 15 seconds", () => {
    const due: { run: () => void; ms: number }[] = [];
    const runs: string[][] = [];
    const aligner = createAligner(
      (ids) => runs.push([...ids]),
      (run, ms) => {
        due.push({ run, ms });
        return () => {};
      },
    );
    aligner.add(["a"]);
    expect(runs).toEqual([["a"]]);
    expect(due.map((entry) => entry.ms)).toEqual([CONSOLE_ALIGN_MS]);
    expect(CONSOLE_ALIGN_MS).toBe(15_000);

    aligner.add(["b"]);
    aligner.add(["c", "b"]);
    expect(runs).toHaveLength(1);

    due.shift()?.run();
    expect(runs).toEqual([["a"], ["b", "c"]]);
    // Nothing gathered by the end: the next frame reads at once.
    due.shift()?.run();
    aligner.add(["d"]);
    expect(runs.at(-1)).toEqual(["d"]);
  });
});

describe("useConsoleStream", () => {
  test("opens the stream, draws a frame at once, and reads everything again every 60 seconds while open", async () => {
    const encoder = new TextEncoder();
    let push: (text: string) => void = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        push = (text) => controller.enqueue(encoder.encode(text));
      },
    });
    const client = scoped(async (request) => {
      expect(new URL(request.url).pathname).toBe("/v1/console/stream");
      return new Response(body, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    });
    const { queryClient, keys, first } = seededCache(client);
    const intervals = spyOn(globalThis, "setInterval");
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <WerftProvider client={client} locale="en" renderLink={() => null}>
          {children}
        </WerftProvider>
      </QueryClientProvider>
    );
    const { result, unmount } = renderHook(() => useConsoleStream(), {
      wrapper,
    });
    try {
      await waitFor(() => expect(result.current.live).toBe(true));
      expect(
        intervals.mock.calls.some(([, ms]) => ms === CONSOLE_COVER_MS),
      ).toBe(true);
      expect(CONSOLE_COVER_MS).toBe(60_000);

      const effective = scopedKey(
        client,
        "permissions",
        "effective",
        2,
        randomUUID(),
      );
      const other = [{ ...SCOPE, workspace: "w-2" }, "permissions"];
      for (const key of [queryKeys.me, effective, other])
        queryClient.setQueryData(key, {});
      push(": connected\n\n");
      push(
        `event: sessions\ndata: ${JSON.stringify({ items: [answered(first)] })}\n\n`,
      );
      await waitFor(() =>
        expect(
          (
            queryClient.getQueryData(keys.waitingSessions) as {
              items: unknown[];
            }
          ).items,
        ).toHaveLength(4),
      );
      expect(queryClient.getQueryState(effective)?.isInvalidated).toBe(false);
      push("event: resync\ndata: {}\n\n");
      await waitFor(() =>
        expect(queryClient.getQueryState(effective)?.isInvalidated).toBe(true),
      );
      expect(queryClient.getQueryState(queryKeys.me)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false);
    } finally {
      unmount();
      intervals.mockRestore();
    }
  });

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const wrapperOf =
    (client: ApiClient, queryClient: QueryClient) =>
    ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <WerftProvider client={client} locale="en" renderLink={() => null}>
          {children}
        </WerftProvider>
      </QueryClientProvider>
    );

  test("unmount aborts the connection and opens no other", async () => {
    const signals: AbortSignal[] = [];
    const client = scoped(async (request) => {
      signals.push(request.signal);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          request.signal.addEventListener("abort", () =>
            controller.error(new DOMException("aborted", "AbortError")),
          );
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    });
    const active = () => signals.filter((signal) => !signal.aborted).length;
    const { result, unmount } = renderHook(() => useConsoleStream(), {
      wrapper: wrapperOf(client, new QueryClient()),
    });
    await waitFor(() => expect(result.current.live).toBe(true));
    expect(active()).toBe(1);
    unmount();
    await waitFor(() => expect(active()).toBe(0));
    // Longer than the first reconnect wait.
    await wait(1_200);
    expect(signals).toHaveLength(1);
  });

  test.each([
    [401, "UNAUTHORIZED", 1],
    [403, "FORBIDDEN", 0],
    [404, "NOT_FOUND", 0],
  ] as const)(
    "a stream refused with %d (%s) calls onUnauthorized %d time(s)",
    async (status, code, calledTimes) => {
      let calls = 0;
      const client = scoped(async () => {
        calls += 1;
        return new Response(
          JSON.stringify({ error: { code, message: "no" } }),
          {
            status,
            headers: { "content-type": "application/json" },
          },
        );
      });
      let unauthorized = 0;
      const queryClient = new QueryClient();
      const onUnauthorized = () => {
        unauthorized += 1;
      };
      const { unmount } = renderHook(() => useConsoleStream(), {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            <WerftProvider
              client={client}
              locale="en"
              renderLink={() => null}
              onUnauthorized={onUnauthorized}
            >
              {children}
            </WerftProvider>
          </QueryClientProvider>
        ),
      });
      try {
        await waitFor(() => expect(calls).toBe(1));
        await wait(100);
        expect(unauthorized).toBe(calledTimes);
        // A refusal ends the stream: it is not asked again.
        expect(calls).toBe(1);
      } finally {
        unmount();
      }
    },
  );

  test("a reconnect reads the session lists again (resync)", async () => {
    let calls = 0;
    const client = scoped(async (request) => {
      calls += 1;
      const first = calls === 1;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          if (first) controller.close();
          request.signal.addEventListener("abort", () =>
            controller.error(new DOMException("aborted", "AbortError")),
          );
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    });
    const queryClient = new QueryClient();
    const waiting = queryKeysOf(client).waitingSessions;
    queryClient.setQueryData(waiting, {
      items: [{ id: randomUUID(), status: "needs_input" }],
      next_cursor: null,
    });
    const { unmount } = renderHook(() => useConsoleStream(), {
      wrapper: wrapperOf(client, queryClient),
    });
    try {
      await waitFor(() => expect(calls).toBe(2), { timeout: 3_000 });
      await waitFor(() =>
        expect(queryClient.getQueryState(waiting)?.isInvalidated).toBe(true),
      );
    } finally {
      unmount();
    }
  });
});
