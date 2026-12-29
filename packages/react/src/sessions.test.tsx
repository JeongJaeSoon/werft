/// <reference lib="dom" />
import { describe, expect, spyOn, test } from "bun:test";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  type ApiClient,
  type ApiClientOptions,
  ApiError,
  createApiClient,
} from "@werft-ai/client";
import {
  agentSessionsQuery,
  consoleFrameKey,
  pendingRequestsQuery,
  queryKeysOf,
  sessionEgressDenialsQuery,
  sessionHandoffsQuery,
  sessionQuery,
  sessionRestartsQuery,
  sessionsQuery,
  sessionTurnsQuery,
  sessionUsageQuery,
  waitingSessionsQuery,
  withQueryScope,
} from "@werft-ai/core";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";
import { applyConsoleChanges, lastConsoleFrame } from "./console-stream.ts";
import {
  type SessionControl,
  useAnswer,
  useSendMessage,
  useSessionControl,
  useSessionEvents,
  WerftProvider,
} from "./index.ts";
import {
  ANSWER_WAIT_MS,
  eventToolCallId,
  useRecheckSessionReads,
  useSessionEgressDenials,
  useSessionTurns,
} from "./sessions.ts";

const { renderHook, waitFor, act } = await setupDom();

const SESSION_ID = "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01";
const RECEIPT_ID = "c4a1e9d2-7b3f-4e8a-a6c5-1d2e3f4a5b6c";
const AT = "2026-10-11T08:14:02.000Z";
const BASE = `/v1/sessions/${SESSION_ID}`;

interface Sent {
  readonly method: string;
  readonly path: string;
  readonly search?: string;
  readonly idempotencyKey: string | null;
  readonly body: unknown;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const receipt = () =>
  json(202, { receipt_id: RECEIPT_ID, receipt_status: "accepted" });

const serverError = () =>
  json(500, {
    error: {
      code: "INTERNAL_ERROR",
      message: "Internal error",
      retryable: true,
      request_id: "req-1",
      details: null,
    },
  });

/**
 * The session's event stream, held open: frames go out when the test
 * pushes them, and a closed stream would only replay them on reconnect.
 */
function eventStream() {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  /** The Last-Event-ID of each connection, in order. */
  const opened: (string | null)[] = [];
  const response = (signal: AbortSignal, lastEventId: string | null) => {
    opened.push(lastEventId);
    const body = new ReadableStream<Uint8Array>({
      start: (c) => {
        controller = c;
      },
    });
    signal.addEventListener("abort", () =>
      controller?.error(new DOMException("aborted", "AbortError")),
    );
    return new Response(body, {
      headers: { "content-type": "text/event-stream" },
    });
  };
  let seq = 0;
  const frame = (event: string, data: unknown, id = `ev_${++seq}`) => {
    const envelope = {
      schema_version: 1,
      session_id: SESSION_ID,
      turn_id: "1",
      attempt_id: null,
      occurred_at: AT,
      data,
    };
    return `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(envelope)}\n\n`;
  };
  /** Every frame in one write, as one read of a busy stream delivers them. */
  const push = (...frames: (readonly [event: string, data: unknown])[]) =>
    controller?.enqueue(
      encoder.encode(frames.map(([e, d]) => frame(e, d)).join("")),
    );
  /** One frame again under an id already sent, as a replay sends it. */
  const replay = (id: string, [event, data]: readonly [string, unknown]) =>
    controller?.enqueue(encoder.encode(frame(event, data, id)));
  /** The server lets this stream rest for the person's busier ones. */
  const rest = () => {
    controller?.enqueue(encoder.encode(": rested\n\n"));
    controller?.close();
  };
  /** The connection ends with nothing said, as a dropped network does. */
  const drop = () => controller?.close();
  return { response, push, replay, rest, drop, opened };
}

function harness(
  answer: (sent: Sent) => Response,
  queryClient = new QueryClient(),
) {
  const sent: Sent[] = [];
  const stream = eventStream();
  const fakeFetch = async (request: Request) => {
    const { pathname: path, search } = new URL(request.url);
    if (path === `${BASE}/events`)
      return stream.response(
        request.signal,
        request.headers.get("last-event-id"),
      );
    const text = await request.text();
    const entry = {
      method: request.method,
      path,
      ...(search === "" ? {} : { search }),
      idempotencyKey: request.headers.get("idempotency-key"),
      body: text ? JSON.parse(text) : undefined,
    };
    sent.push(entry);
    return answer(entry);
  };
  const client: ApiClient = withQueryScope(
    createApiClient({
      baseUrl: "https://console.test",
      fetch: fakeFetch as unknown as NonNullable<ApiClientOptions["fetch"]>,
    }),
    { actor: "user:u-1", workspace: "w-1" },
  );
  const seeded = { id: SESSION_ID, status: "running" };
  queryClient.setQueryData(
    sessionQuery(client, SESSION_ID).queryKey,
    seeded as never,
  );
  const invalidate = spyOn(queryClient, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <WerftProvider
        client={client}
        locale="en"
        renderLink={() => null}
        eventRetry={{ initialMs: 1, maxMs: 4 }}
      >
        {children}
      </WerftProvider>
    </QueryClientProvider>
  );
  const keys = {
    list: sessionsQuery(client).queryKey,
    waiting: waitingSessionsQuery(client).queryKey,
    agentLists: queryKeysOf(client).agentSessionLists,
    detail: sessionQuery(client, SESSION_ID).queryKey,
    pending: pendingRequestsQuery(client, SESSION_ID).queryKey,
    usage: sessionUsageQuery(client, SESSION_ID).queryKey,
    turns: sessionTurnsQuery(client, SESSION_ID).queryKey,
    restarts: sessionRestartsQuery(client, SESSION_ID).queryKey,
    handoffs: sessionHandoffsQuery(client, SESSION_ID).queryKey,
    github: queryKeysOf(client).sessionPushes(SESSION_ID),
    denials: sessionEgressDenialsQuery(client, SESSION_ID).queryKey,
  };
  /** Each invalidation as the key it names and whether it matches exactly. */
  const invalidated = () =>
    invalidate.mock.calls.map(([filters]) => [
      filters?.queryKey,
      filters?.exact ?? false,
    ]);
  return {
    client,
    queryClient,
    seeded,
    sent,
    stream,
    wrapper,
    keys,
    invalidated,
  };
}

describe("useSessionEgressDenials", () => {
  const denial = (host: string) => ({
    turn_id: "1",
    host,
    port: 443,
    created_at: AT,
  });

  test("a viewer refused the read sees no refused destinations", async () => {
    const h = harness((sent) =>
      sent.path === `${BASE}/egress-denials`
        ? json(403, {
            error: {
              code: "FORBIDDEN",
              message: "Forbidden",
              retryable: false,
              request_id: "req-1",
              details: null,
            },
          })
        : json(404, {}),
    );
    const { result } = renderHook(
      () => useSessionEgressDenials(SESSION_ID, true),
      { wrapper: h.wrapper },
    );
    await waitFor(() =>
      expect(h.sent.map((s) => s.path)).toEqual([`${BASE}/egress-denials`]),
    );
    await waitFor(() =>
      expect(h.queryClient.getQueryState(h.keys.denials)?.status).toBe("error"),
    );
    expect(result.current).toEqual([]);
  });

  /** Counts the refusal reads; the second and later find one more host. */
  function counted() {
    const reads = { count: 0 };
    const h = harness((sent) => {
      if (sent.path !== `${BASE}/egress-denials`) return json(404, {});
      reads.count += 1;
      return json(200, {
        items:
          reads.count === 1
            ? [denial("api.example.com")]
            : [denial("api.example.com"), denial("cdn.example.com")],
        next_cursor: null,
      });
    });
    return { h, reads };
  }
  const toolResult = [
    "tool_result",
    { tool_use_id: "call_1", content: "" },
  ] as const;
  const question = [
    "question",
    {
      request_id: "req_1",
      tool_use_id: "call_2",
      kind: "permission",
      tool: "Bash",
      input: { command: "git push" },
    },
  ] as const;
  const turnEnd = [
    "result",
    { type: "result", subtype: "success", session_id: "engine-1" },
  ] as const;

  test("tool results read them no more; a turn's end reads them once", async () => {
    const { h, reads } = counted();
    const { result } = renderHook(
      () => ({
        events: useSessionEvents(SESSION_ID, true),
        denials: useSessionEgressDenials(SESSION_ID, true),
      }),
      { wrapper: h.wrapper },
    );
    await waitFor(() => expect(result.current.events.state).toBe("open"));
    await waitFor(() =>
      expect(result.current.denials.map((d) => d.host)).toEqual([
        "api.example.com",
      ]),
    );
    for (let step = 0; step < 3; step++) {
      act(() => {
        h.stream.push(toolResult);
      });
    }
    // A question after them proves a flush would have run by now.
    act(() => {
      h.stream.push(question);
    });
    await waitFor(() =>
      expect(h.invalidated().map(([key]) => key)).toContainEqual(
        h.keys.pending,
      ),
    );
    expect(reads.count).toBe(1);
    act(() => {
      h.stream.push(turnEnd);
    });
    await waitFor(() =>
      expect(result.current.denials.map((d) => d.host)).toEqual([
        "api.example.com",
        "cdn.example.com",
      ]),
    );
    expect(reads.count).toBe(2);
  });

  test("a viewer who may not read them asks nothing, at a turn's end too", async () => {
    const { h, reads } = counted();
    const { result } = renderHook(
      () => ({
        events: useSessionEvents(SESSION_ID, true),
        denials: useSessionEgressDenials(SESSION_ID, false),
      }),
      { wrapper: h.wrapper },
    );
    await waitFor(() => expect(result.current.events.state).toBe("open"));
    act(() => {
      h.stream.push(toolResult, turnEnd);
    });
    await waitFor(() =>
      expect(h.invalidated().map(([key]) => key)).toContainEqual(
        h.keys.denials,
      ),
    );
    expect(reads.count).toBe(0);
    expect(result.current.denials).toEqual([]);
  });
});

describe("useRecheckSessionReads", () => {
  const T1 = "2026-10-11T08:14:02.000Z";
  const T2 = "2026-10-11T08:15:02.000Z";

  test("reads the turns again when the session's newest event moves on, not on its first read", () => {
    const h = harness(receipt);
    const { rerender } = renderHook(
      ({ at }: { at: string | null | undefined }) =>
        useRecheckSessionReads(SESSION_ID, false, at),
      {
        wrapper: h.wrapper,
        initialProps: { at: undefined as string | null | undefined },
      },
    );
    rerender({ at: T1 });
    expect(h.invalidated()).toEqual([]);
    rerender({ at: T1 });
    expect(h.invalidated()).toEqual([]);
    rerender({ at: T2 });
    expect(h.invalidated()).toEqual([[h.keys.turns, false]]);
  });

  test("a turns read in flight when the newest event moves on gives way to a new one", async () => {
    const turn = (turn_id: string) => ({
      turn_id,
      session_id: SESSION_ID,
      status: "completed",
      message: `instruction ${turn_id}`,
      channel: "web",
      created_by: null,
      requester: null,
      slack_permalink: null,
      source_deleted_at: null,
      terminal_reason: null,
      prepended_turn_id: null,
      checkpoint_revision: null,
      created_at: T1,
      started_at: T1,
      ended_at: T1,
    });
    let reads = 0;
    let release: (() => void) | undefined;
    const h = harness(((sent: Sent) => {
      if (sent.path !== `${BASE}/turns`) return json(404, {});
      reads += 1;
      // The first read took the list before turn 2; its answer lags.
      if (reads === 1)
        return new Promise<Response>((resolve) => {
          release = () =>
            resolve(json(200, { items: [turn("1")], next_cursor: null }));
        });
      return json(200, { items: [turn("1"), turn("2")], next_cursor: null });
    }) as unknown as (sent: Sent) => Response);
    const { result, rerender } = renderHook(
      ({ at }: { at: string }) => {
        useRecheckSessionReads(SESSION_ID, false, at);
        return useSessionTurns(SESSION_ID, true);
      },
      { wrapper: h.wrapper, initialProps: { at: T1 } },
    );
    await waitFor(() => expect(reads).toBe(1));
    rerender({ at: T2 });
    await act(async () => release?.());
    await waitFor(() =>
      expect(result.current.data?.items.map((t) => t.turn_id)).toEqual([
        "1",
        "2",
      ]),
    );
  });

  test("a slow background turns read is joined, not restarted, by each event, then read past", async () => {
    const T3 = "2026-10-11T08:16:02.000Z";
    const turn = (turn_id: string) => ({
      turn_id,
      session_id: SESSION_ID,
      status: "completed",
      message: `instruction ${turn_id}`,
      channel: "web",
      created_by: null,
      requester: null,
      slack_permalink: null,
      source_deleted_at: null,
      terminal_reason: null,
      prepended_turn_id: null,
      checkpoint_revision: null,
      created_at: T1,
      started_at: T1,
      ended_at: T1,
    });
    const list = (...ids: string[]) =>
      json(200, { items: ids.map(turn), next_cursor: null });
    let reads = 0;
    let release: (() => void) | undefined;
    const h = harness(((sent: Sent) => {
      if (sent.path !== `${BASE}/turns`) return json(404, {});
      reads += 1;
      if (reads === 1) return list("1");
      if (reads === 2)
        return new Promise<Response>((resolve) => {
          release = () => resolve(list("1", "2"));
        });
      return list("1", "2", "3");
    }) as unknown as (sent: Sent) => Response);
    const { result, rerender } = renderHook(
      ({ at }: { at: string }) => {
        useRecheckSessionReads(SESSION_ID, false, at);
        return useSessionTurns(SESSION_ID, true);
      },
      { wrapper: h.wrapper, initialProps: { at: T1 } },
    );
    await waitFor(() => expect(result.current.data?.items.length).toBe(1));
    rerender({ at: T2 });
    await waitFor(() => expect(reads).toBe(2));
    rerender({ at: T3 });
    expect(reads).toBe(2);
    await act(async () => release?.());
    await waitFor(() =>
      expect(result.current.data?.items.map((t) => t.turn_id)).toEqual([
        "1",
        "2",
        "3",
      ]),
    );
    expect(reads).toBe(3);
  });

  test("reads the session and its turns again while they disagree, and stops once they agree", async () => {
    const h = harness(receipt);
    const { rerender } = renderHook(
      ({ disagree }: { disagree: boolean }) =>
        useRecheckSessionReads(SESSION_ID, disagree, T1),
      { wrapper: h.wrapper, initialProps: { disagree: true } },
    );
    expect(h.invalidated()).toEqual([
      [h.keys.detail, true],
      [h.keys.turns, false],
    ]);
    await waitFor(() => expect(h.invalidated().length).toBe(4), {
      timeout: 2_000,
    });
    rerender({ disagree: false });
    const settled = h.invalidated().length;
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(h.invalidated().length).toBe(settled);
  });
});

describe("useAnswer", () => {
  const request = (request_id: string) => ({
    request_id,
    turn_id: "1",
    attempt_id: "att_1",
    kind: "permission",
    tool: "Bash",
    input: { command: "ls" },
    created_at: AT,
    expires_at: AT,
  });
  const allow = {
    request_id: "req_1",
    kind: "permission",
    action: "allow",
  } as const;

  /**
   * Five waiting sessions, SESSION_ID first with `open` requests, each listed
   * across the workspace too; the answer waits until the test lets it go.
   */
  function seeded(open: string[]) {
    let release: (response: Response) => void = () => {};
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    // The answer to req_2 has a gate of its own, to let go after req_1's.
    let releaseSecond: (response: Response) => void = () => {};
    const second = new Promise<Response>((resolve) => {
      releaseSecond = resolve;
    });
    const h = harness(
      (sent) =>
        ((sent.body as { request_id?: string } | undefined)?.request_id ===
        "req_2"
          ? second
          : gate) as unknown as Response,
    );
    const waiting = {
      items: [SESSION_ID, ...[2, 3, 4, 5].map((n) => `session-${n}`)].map(
        (id) => ({ id, status: "needs_input" }),
      ),
      next_cursor: null,
    };
    const pending = { answerable: true, items: open.map(request) };
    const answerable = {
      items: open.map((id) => ({
        session_id: SESSION_ID,
        session_title: null,
        agent_name: null,
        request: request(id),
      })),
      more: false,
    };
    const answerableKey = queryKeysOf(h.client).answerablePendingRequests;
    h.queryClient.setQueryData(h.keys.waiting, waiting as never);
    h.queryClient.setQueryData(h.keys.pending, pending as never);
    h.queryClient.setQueryData(answerableKey, answerable as never);
    const data = (key: readonly unknown[]) =>
      h.queryClient.getQueryData<{ items: unknown[] }>(key);
    const { result } = renderHook(() => useAnswer(SESSION_ID), {
      wrapper: h.wrapper,
    });
    return {
      h,
      result,
      release,
      releaseSecond,
      before: { waiting, pending, answerable },
      waiting: () => data(h.keys.waiting),
      pending: () => data(h.keys.pending),
      answerable: () => data(answerableKey),
      answerableKey,
    };
  }

  test("posts the answer with an idempotency key, then refreshes the detail, the pending list, the badge's list and the answerable list", async () => {
    const h = harness(receipt);
    const { result } = renderHook(() => useAnswer(SESSION_ID), {
      wrapper: h.wrapper,
    });
    const answer = {
      request_id: "req_1",
      kind: "permission",
      action: "deny",
      reason: "not on main",
    } as const;
    await act(() => result.current.mutateAsync(answer));
    expect(h.sent).toEqual([
      {
        method: "POST",
        path: `${BASE}/answers`,
        idempotencyKey: expect.any(String),
        body: answer,
      },
    ]);
    expect(h.invalidated()).toEqual([
      [h.keys.detail, true],
      [h.keys.pending, false],
      [h.keys.waiting, true],
      [queryKeysOf(h.client).answerablePendingRequests, true],
    ]);
  });

  test("누르면 서버 답 전에 요청이 목록에서 빠지고, 세션의 마지막 요청이면 배지의 대기 목록이 5에서 4가 된다", async () => {
    const s = seeded(["req_1"]);
    act(() => s.result.current.mutate(allow));
    await waitFor(() => expect(s.waiting()?.items).toHaveLength(4));
    expect(s.h.sent).toHaveLength(1);
    expect(s.pending()?.items).toEqual([]);
    expect(s.answerable()?.items).toEqual([]);
    expect(
      s.waiting()?.items.map((item) => (item as { id: string }).id),
    ).toEqual([2, 3, 4, 5].map((n) => `session-${n}`));
    expect(s.result.current.isPending).toBe(true);
    s.release(receipt());
    await waitFor(() => expect(s.result.current.isSuccess).toBe(true));
  });

  test("다른 요청이 남은 세션은 배지에서 빠지지 않는다", async () => {
    const s = seeded(["req_1", "req_2"]);
    act(() => s.result.current.mutate(allow));
    await waitFor(() => expect(s.pending()?.items).toHaveLength(1));
    expect(s.waiting()).toEqual(s.before.waiting);
    expect(s.answerable()?.items).toHaveLength(1);
    s.release(receipt());
    await waitFor(() => expect(s.result.current.isSuccess).toBe(true));
  });

  test("서버가 거절하면 배지가 다시 5가 되고 요청이 돌아오며, 호출한 쪽은 오류를 받고 목록은 다시 읽힌다", async () => {
    const s = seeded(["req_1"]);
    act(() => s.result.current.mutate(allow));
    await waitFor(() => expect(s.waiting()?.items).toHaveLength(4));
    s.release(serverError());
    await waitFor(() => expect(s.result.current.isError).toBe(true));
    expect(s.result.current.error?.code).toBe("INTERNAL_ERROR");
    expect(s.waiting()).toEqual(s.before.waiting);
    expect(s.pending()).toEqual(s.before.pending);
    expect(s.answerable()).toEqual(s.before.answerable);
    // Refused or not, the reads then say what the server holds.
    expect(s.h.invalidated()).toEqual([
      [s.h.keys.detail, true],
      [s.h.keys.pending, false],
      [s.h.keys.waiting, true],
      [s.answerableKey, true],
    ]);
  });

  test("답이 가는 사이 새로 읽은 목록은 거절 뒤 되돌리기가 덮지 않는다", async () => {
    const s = seeded(["req_1"]);
    act(() => s.result.current.mutate(allow));
    await waitFor(() => expect(s.pending()?.items).toEqual([]));
    // An event's read lands while the answer is held: someone else answered.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const fresh = { answerable: true, items: [] };
    act(() => {
      s.h.queryClient.setQueryData(s.h.keys.pending, fresh as never);
    });
    s.release(serverError());
    await waitFor(() => expect(s.result.current.isError).toBe(true));
    expect(s.pending()).toEqual(fresh);
    // The lists the read did not touch come back as they were.
    expect(s.waiting()).toEqual(s.before.waiting);
  });

  test("성공하면 미리 고친 값을 두지 않고 다시 읽어 실제 값으로 맞춘다", async () => {
    const s = seeded(["req_1"]);
    act(() => s.result.current.mutate(allow));
    await waitFor(() => expect(s.waiting()?.items).toHaveLength(4));
    s.release(receipt());
    await waitFor(() => expect(s.result.current.isSuccess).toBe(true));
    for (const key of [s.h.keys.waiting, s.h.keys.pending, s.answerableKey]) {
      expect(s.h.queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    }
  });

  test("답이 가는 사이 읽기가 이미 되돌려 놓은 세션과 요청은 거절 뒤 두 번 들어가지 않는다", async () => {
    const s = seeded(["req_1"]);
    act(() => s.result.current.mutate(allow));
    await waitFor(() => expect(s.waiting()?.items).toHaveLength(4));
    act(() => {
      s.h.queryClient.setQueryData(s.h.keys.waiting, s.before.waiting as never);
      s.h.queryClient.setQueryData(
        s.answerableKey,
        s.before.answerable as never,
      );
    });
    s.release(serverError());
    await waitFor(() => expect(s.result.current.isError).toBe(true));
    expect(s.waiting()).toEqual(s.before.waiting);
    expect(s.answerable()).toEqual(s.before.answerable);
  });

  test("답이 ANSWER_WAIT_MS 안에 끝나지 않으면 거절처럼 되돌리고 다시 읽으며, 다시 보내지 않는다", async () => {
    // A spy would read to the DOM helpers as fake timers.
    const realSetTimeout = globalThis.setTimeout;
    let late: (() => void) | undefined;
    globalThis.setTimeout = ((run: () => void, ms?: number) => {
      if (ms === ANSWER_WAIT_MS) late = run;
      return realSetTimeout(run, ms);
    }) as typeof setTimeout;
    try {
      const s = seeded(["req_1"]);
      act(() => s.result.current.mutate(allow));
      await waitFor(() => expect(s.waiting()?.items).toHaveLength(4));
      await waitFor(() => expect(late).toBeDefined());
      act(() => late?.());
      await waitFor(() => expect(s.result.current.isError).toBe(true));
      expect(s.result.current.error?.code).toBe("NETWORK_ERROR");
      expect(s.waiting()).toEqual(s.before.waiting);
      expect(s.pending()).toEqual(s.before.pending);
      expect(s.answerable()).toEqual(s.before.answerable);
      expect(s.h.invalidated()).toEqual([
        [s.h.keys.detail, true],
        [s.h.keys.pending, false],
        [s.h.keys.waiting, true],
        [s.answerableKey, true],
      ]);
      expect(s.h.sent).toHaveLength(1);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  });

  /**
   * Five waiting sessions, each on one request; each session's answer waits
   * for the test's word, and reads after the first answer wait for
   * `openReads`.
   */
  function fiveWaiting() {
    const ids = Array.from({ length: 5 }, (): string => crypto.randomUUID());
    const open = new Map(ids.map((id) => [id, [request("req_1")]]));
    const answers = new Map<string, (response: Response) => void>();
    let readsHeld: Promise<void> | undefined;
    let openReads = () => {};
    const fakeFetch = async (sent: Request) => {
      const url = new URL(sent.url);
      const route = `${sent.method} ${url.pathname}${url.search}`;
      if (sent.method === "GET") await readsHeld;
      if (route === "GET /v1/sessions?status=needs_input") {
        return json(200, {
          items: ids
            .filter((id) => open.get(id)?.length)
            .map((id) => ({ id, title: null, status: "needs_input" })),
          next_cursor: null,
        });
      }
      const list = /^GET \/v1\/sessions\/([\w-]+)\/pending-requests$/.exec(
        route,
      )?.[1];
      if (list !== undefined) {
        return json(200, { answerable: true, items: open.get(list) ?? [] });
      }
      const post = /^POST \/v1\/sessions\/([\w-]+)\/answers$/.exec(route)?.[1];
      if (post !== undefined) {
        readsHeld ??= new Promise((resolve) => {
          openReads = resolve;
        });
        return new Promise<Response>((resolve) => answers.set(post, resolve));
      }
      return json(404, { error: { code: "NOT_FOUND", message: route } });
    };
    const client = withQueryScope(
      createApiClient({
        baseUrl: "https://console.test",
        fetch: fakeFetch as unknown as NonNullable<ApiClientOptions["fetch"]>,
      }),
      { actor: "user:u-1", workspace: "w-1" },
    );
    const queryClient = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <WerftProvider client={client} locale="en" renderLink={() => null}>
          {children}
        </WerftProvider>
      </QueryClientProvider>
    );
    const waitingKey = queryKeysOf(client).waitingSessions;
    queryClient.setQueryData(waitingKey, {
      items: ids.map((id) => ({ id, status: "needs_input" })),
      next_cursor: null,
    } as never);
    return {
      ids,
      client,
      queryClient,
      waitingKey,
      /** Seeds `id`'s own list as a read of it left it. */
      listed: (id: string) =>
        queryClient.setQueryData(pendingRequestsQuery(client, id).queryKey, {
          answerable: true,
          items: [request("req_1")],
        } as never),
      answering: (id: string) =>
        renderHook(() => useAnswer(id), { wrapper }).result,
      waitingIds: () =>
        queryClient
          .getQueryData<{ items: { id: string }[] }>(waitingKey)
          ?.items.map((session) => session.id),
      answer: async (id: string, response: Response) => {
        await waitFor(() => expect(answers.get(id)).toBeDefined());
        answers.get(id)?.(response);
      },
      holdReads: () => {
        readsHeld = new Promise((resolve) => {
          openReads = resolve;
        });
      },
      openReads: () => act(async () => openReads()),
    };
  }

  const refusal = () =>
    json(400, {
      error: {
        code: "BAD_REQUEST",
        message: "refused",
        details: { reason_code: "something_else" },
      },
    });

  test("A의 답이 가는 사이 B에 답한 뒤 A가 거절되면, 읽기 전에 A만 배지에 돌아온다", async () => {
    const s = fiveWaiting();
    const [a, b] = s.ids as [string, string];
    s.listed(a);
    s.listed(b);
    const answerA = s.answering(a);
    const answerB = s.answering(b);
    act(() => answerA.current.mutate(allow));
    await waitFor(() => expect(s.waitingIds()).toHaveLength(4));
    // B writes the waiting list after A did.
    await new Promise((resolve) => setTimeout(resolve, 5));
    act(() => answerB.current.mutate(allow));
    await waitFor(() => expect(s.waitingIds()).toHaveLength(3));
    await s.answer(a, refusal());
    await waitFor(() => expect(answerA.current.isError).toBe(true));
    expect(s.waitingIds()).toEqual(s.ids.filter((id) => id !== b));
    // B is still on its way: a read now would bring it back.
    expect(s.queryClient.getQueryState(s.waitingKey)?.isInvalidated).toBe(
      false,
    );
    await s.answer(b, receipt());
    await waitFor(() => expect(answerB.current.isSuccess).toBe(true));
    expect(s.queryClient.getQueryState(s.waitingKey)?.isInvalidated).toBe(true);
    await s.openReads();
  });

  test("답을 누를 때 이미 가던 대기 목록 읽기는 답한 세션을 배지에 되돌리지 않는다", async () => {
    const s = fiveWaiting();
    const [a] = s.ids as [string];
    s.listed(a);
    s.holdReads();
    const answer = s.answering(a);
    void s.queryClient
      .fetchQuery({
        queryKey: s.waitingKey,
        queryFn: () =>
          s.client
            .GET("/v1/sessions", {
              params: { query: { status: "needs_input" } },
            })
            .then((read) => read.data),
        staleTime: 0,
      })
      .catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 5));
    act(() => answer.current.mutate(allow));
    await waitFor(() => expect(s.waitingIds()).toHaveLength(4));
    await s.openReads();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(s.waitingIds()).toEqual(s.ids.filter((id) => id !== a));
    await s.answer(a, receipt());
  });

  test("첫째가 아닌 세션에 답하면 그 세션이 배지에서 빠진다", async () => {
    const s = fiveWaiting();
    const c = s.ids[2] as string;
    s.listed(c);
    const answer = s.answering(c);
    act(() => answer.current.mutate(allow));
    await waitFor(() => expect(s.waitingIds()).toHaveLength(4));
    expect(s.waitingIds()).toEqual(s.ids.filter((id) => id !== c));
    await s.answer(c, receipt());
    await s.openReads();
  });

  test("네트워크 오류 하나로도 배지와 목록이 되돌아온다", async () => {
    const s = fiveWaiting();
    const [a] = s.ids as [string];
    s.listed(a);
    const answer = s.answering(a);
    act(() => answer.current.mutate(allow));
    await waitFor(() => expect(s.waitingIds()).toHaveLength(4));
    await s.answer(a, Response.error());
    await waitFor(() => expect(answer.current.isError).toBe(true));
    expect(s.waitingIds()).toEqual(s.ids);
    expect(
      s.queryClient.getQueryData<{ items: unknown[] }>(
        pendingRequestsQuery(s.client, a).queryKey,
      )?.items,
    ).toHaveLength(1);
    await s.openReads();
  });

  test("Home(answerable 목록)에서 답하면 세션별 목록 없이도 배지가 바로 준다", async () => {
    const s = fiveWaiting();
    const [a, b] = s.ids as [string, string];
    const answerableKey = queryKeysOf(s.client).answerablePendingRequests;
    s.queryClient.setQueryData(answerableKey, {
      items: [a, b].map((id) => ({
        session_id: id,
        session_title: null,
        agent_name: null,
        request: request("req_1"),
      })),
      more: false,
    } as never);
    const answer = s.answering(a);
    act(() => answer.current.mutate(allow));
    await waitFor(() =>
      expect(
        s.queryClient.getQueryData<{ items: { session_id: string }[] }>(
          answerableKey,
        )?.items,
      ).toEqual([expect.objectContaining({ session_id: b })]),
    );
    expect(s.waitingIds()).toEqual(s.ids.filter((id) => id !== a));
    await s.answer(a, receipt());
    await s.openReads();
  });

  test("Home에서 같은 세션의 다른 요청이 answerable 목록에 남으면, 옛 세션별 목록이 비어 있어도 배지는 그대로다", async () => {
    const s = fiveWaiting();
    const [a] = s.ids as [string];
    const answerableKey = queryKeysOf(s.client).answerablePendingRequests;
    s.queryClient.setQueryData(answerableKey, {
      items: ["req_1", "req_2"].map((requestId) => ({
        session_id: a,
        session_title: null,
        agent_name: null,
        request: request(requestId),
      })),
      more: false,
    } as never);
    // An old read of the session's own list, from before req_2 came.
    s.listed(a);
    const answer = s.answering(a);
    act(() => answer.current.mutate(allow));
    await waitFor(() =>
      expect(
        s.queryClient.getQueryData<{ items: unknown[] }>(answerableKey)?.items,
      ).toHaveLength(1),
    );
    expect(s.waitingIds()).toEqual(s.ids);
    await s.answer(a, receipt());
    await s.openReads();
  });

  test("(a) 답이 가는 사이 다른 세션의 프레임이 목록을 고친 뒤 거절되면, 거절된 요청과 배지의 세션이 돌아온다", async () => {
    const s = seeded(["req_1"]);
    const other = {
      session_id: "session-2",
      session_title: null,
      agent_name: null,
      request: request("req_9"),
    };
    act(() => {
      s.h.queryClient.setQueryData(s.answerableKey, {
        ...s.before.answerable,
        items: [...s.before.answerable.items, other],
      } as never);
    });
    act(() => s.result.current.mutate(allow));
    await waitFor(() => expect(s.waiting()?.items).toHaveLength(4));
    await new Promise((resolve) => setTimeout(resolve, 5));
    act(() =>
      applyConsoleChanges(s.h.queryClient, s.h.client, [
        { session_id: "session-2", status: "running", open_request_ids: [] },
      ]),
    );
    expect(s.waiting()?.items).toHaveLength(3);
    s.release(serverError());
    await waitFor(() => expect(s.result.current.isError).toBe(true));
    expect(s.waiting()?.items).toEqual(
      s.before.waiting.items.filter((item) => item.id !== "session-2"),
    );
    expect(s.answerable()).toEqual(s.before.answerable);
    expect(s.pending()).toEqual(s.before.pending);
  });

  test("(b) 답이 가는 사이 같은 세션의 요청이 닫혔다는 프레임이 온 뒤 거절되어도, 그 요청과 배지의 세션은 되살아나지 않는다", async () => {
    const s = seeded(["req_1"]);
    act(() => s.result.current.mutate(allow));
    await waitFor(() => expect(s.waiting()?.items).toHaveLength(4));
    await new Promise((resolve) => setTimeout(resolve, 5));
    act(() =>
      applyConsoleChanges(s.h.queryClient, s.h.client, [
        { session_id: SESSION_ID, status: "running", open_request_ids: [] },
      ]),
    );
    s.release(serverError());
    await waitFor(() => expect(s.result.current.isError).toBe(true));
    expect(s.pending()?.items).toEqual([]);
    expect(s.answerable()?.items).toEqual([]);
    expect(
      s.waiting()?.items.map((item) => (item as { id: string }).id),
    ).toEqual([2, 3, 4, 5].map((n) => `session-${n}`));
  });

  test("(b) 프레임이 그 요청을 닫았어도 세션이 다른 요청에 머물면, 거절 뒤 배지의 세션만 돌아온다", async () => {
    const s = seeded(["req_1"]);
    act(() => s.result.current.mutate(allow));
    await waitFor(() => expect(s.waiting()?.items).toHaveLength(4));
    act(() =>
      applyConsoleChanges(s.h.queryClient, s.h.client, [
        {
          session_id: SESSION_ID,
          status: "needs_input",
          open_request_ids: ["req_2"],
        },
      ]),
    );
    s.release(serverError());
    await waitFor(() => expect(s.result.current.isError).toBe(true));
    expect(s.waiting()).toEqual(s.before.waiting);
    expect(s.pending()?.items).toEqual([]);
    expect(s.answerable()?.items).toEqual([]);
  });

  test("(b) 답 전에 온 프레임은 거절 뒤 되돌리기를 막지 않는다", async () => {
    const s = seeded(["req_1"]);
    // A frame said the session ran on; a read since brought req_1.
    act(() => {
      applyConsoleChanges(s.h.queryClient, s.h.client, [
        { session_id: SESSION_ID, status: "running", open_request_ids: [] },
      ]);
      s.h.queryClient.setQueryData(s.h.keys.waiting, s.before.waiting as never);
      s.h.queryClient.setQueryData(s.h.keys.pending, s.before.pending as never);
      s.h.queryClient.setQueryData(
        s.answerableKey,
        s.before.answerable as never,
      );
    });
    act(() => s.result.current.mutate(allow));
    await waitFor(() => expect(s.waiting()?.items).toHaveLength(4));
    s.release(serverError());
    await waitFor(() => expect(s.result.current.isError).toBe(true));
    expect(s.pending()).toEqual(s.before.pending);
    expect(s.answerable()).toEqual(s.before.answerable);
    expect(s.waiting()).toEqual(s.before.waiting);
  });

  test("(b) 답 전에 온 프레임과 내용이 같은 프레임이 답이 가는 사이 요청을 닫으면, 거절 뒤에도 그 요청과 배지의 세션은 되살아나지 않는다", async () => {
    const s = seeded(["req_1"]);
    const closed = () => ({
      session_id: SESSION_ID,
      status: "running" as const,
      open_request_ids: [],
    });
    // A frame said the session ran on; a read since brought req_1.
    act(() => {
      applyConsoleChanges(s.h.queryClient, s.h.client, [closed()]);
      s.h.queryClient.setQueryData(s.h.keys.waiting, s.before.waiting as never);
      s.h.queryClient.setQueryData(s.h.keys.pending, s.before.pending as never);
      s.h.queryClient.setQueryData(
        s.answerableKey,
        s.before.answerable as never,
      );
    });
    act(() => s.result.current.mutate(allow));
    await waitFor(() => expect(s.waiting()?.items).toHaveLength(4));
    // The server took the answer and closed req_1: the cache shares the
    // equal frame's structure with the one before.
    act(() => applyConsoleChanges(s.h.queryClient, s.h.client, [closed()]));
    s.release(Response.error());
    await waitFor(() => expect(s.result.current.isError).toBe(true));
    expect(s.pending()?.items).toEqual([]);
    expect(s.answerable()?.items).toEqual([]);
    expect(
      s.waiting()?.items.map((item) => (item as { id: string }).id),
    ).toEqual([2, 3, 4, 5].map((n) => `session-${n}`));
  });

  test("(b) 세션의 첫 프레임에서 gcTime이 지나도, 답이 가는 사이 요청을 닫은 프레임은 거절 뒤 되살아남을 막는다", async () => {
    const s = seeded(["req_1"]);
    // The app's default gcTime, shortened: the first frame starts the timer.
    s.h.queryClient.setQueryDefaults(consoleFrameKey(s.h.client, SESSION_ID), {
      gcTime: 300,
    });
    const started = Date.now();
    const at = (ms: number) =>
      new Promise((resolve) =>
        setTimeout(resolve, Math.max(0, started + ms - Date.now())),
      );
    act(() => {
      applyConsoleChanges(s.h.queryClient, s.h.client, [
        {
          session_id: SESSION_ID,
          status: "needs_input",
          open_request_ids: ["req_1"],
        },
      ]);
      s.h.queryClient.setQueryData(s.h.keys.waiting, s.before.waiting as never);
      s.h.queryClient.setQueryData(s.h.keys.pending, s.before.pending as never);
      s.h.queryClient.setQueryData(
        s.answerableKey,
        s.before.answerable as never,
      );
    });
    act(() => s.result.current.mutate(allow));
    await waitFor(() => expect(s.waiting()?.items).toHaveLength(4));
    await at(150);
    act(() =>
      applyConsoleChanges(s.h.queryClient, s.h.client, [
        { session_id: SESSION_ID, status: "running", open_request_ids: [] },
      ]),
    );
    await at(380);
    s.release(Response.error());
    await waitFor(() => expect(s.result.current.isError).toBe(true));
    expect(s.pending()?.items).toEqual([]);
    expect(s.answerable()?.items).toEqual([]);
    expect(
      s.waiting()?.items.map((item) => (item as { id: string }).id),
    ).toEqual([2, 3, 4, 5].map((n) => `session-${n}`));
  });

  test("답할 때 가던 자기 세션 pending 읽기는 답한 요청을 되돌리지 않는다", async () => {
    const s = fiveWaiting();
    const [a] = s.ids as [string];
    s.listed(a);
    s.holdReads();
    const answer = s.answering(a);
    void s.queryClient
      .fetchQuery({ ...pendingRequestsQuery(s.client, a), staleTime: 0 })
      .catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 5));
    act(() => answer.current.mutate(allow));
    const own = () =>
      s.queryClient.getQueryData<{ items: unknown[] }>(
        pendingRequestsQuery(s.client, a).queryKey,
      )?.items;
    await waitFor(() => expect(own()).toEqual([]));
    await s.openReads();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(own()).toEqual([]);
    await s.answer(a, receipt());
  });

  test("(b) 같은 세션의 프레임이 그 요청을 아직 열린 것으로 들면, 거절 뒤 요청과 배지의 세션이 돌아온다", async () => {
    const s = seeded(["req_1"]);
    act(() => s.result.current.mutate(allow));
    await waitFor(() => expect(s.waiting()?.items).toHaveLength(4));
    act(() =>
      applyConsoleChanges(s.h.queryClient, s.h.client, [
        {
          session_id: SESSION_ID,
          status: "needs_input",
          open_request_ids: ["req_1"],
        },
      ]),
    );
    s.release(serverError());
    await waitFor(() => expect(s.result.current.isError).toBe(true));
    expect(s.pending()).toEqual(s.before.pending);
    expect(s.answerable()).toEqual(s.before.answerable);
    expect(s.waiting()).toEqual(s.before.waiting);
  });

  test("답이 가는 사이에는 끝난 세션의 프레임도 남아 거절 뒤 닫힌 요청이 되살아나지 않고, 답이 끝나면 그 프레임이 지워진다", async () => {
    const s = seeded(["req_1"]);
    act(() => s.result.current.mutate(allow));
    await waitFor(() => expect(s.waiting()?.items).toHaveLength(4));
    act(() =>
      applyConsoleChanges(s.h.queryClient, s.h.client, [
        { session_id: SESSION_ID, status: "stopped", open_request_ids: [] },
      ]),
    );
    expect(
      lastConsoleFrame(s.h.queryClient, s.h.client, SESSION_ID),
    ).toBeDefined();
    s.release(serverError());
    await waitFor(() => expect(s.result.current.isError).toBe(true));
    expect(s.pending()?.items).toEqual([]);
    expect(s.answerable()?.items).toEqual([]);
    expect(
      s.waiting()?.items.map((item) => (item as { id: string }).id),
    ).toEqual([2, 3, 4, 5].map((n) => `session-${n}`));
    expect(
      lastConsoleFrame(s.h.queryClient, s.h.client, SESSION_ID),
    ).toBeUndefined();
  });

  test("같은 세션에 답 둘이 가는 사이 두 요청을 닫고 멈춘 프레임은 두 답이 차례로 거절된 뒤에도 요청을 되살리지 않고, 마지막 답 뒤에야 지워진다", async () => {
    const s = seeded(["req_1", "req_2"]);
    act(() => {
      s.result.current.mutate(allow);
      s.result.current.mutate({ ...allow, request_id: "req_2" });
    });
    await waitFor(() => expect(s.h.sent).toHaveLength(2));
    expect(s.pending()?.items).toEqual([]);
    expect(s.answerable()?.items).toEqual([]);
    const sessions = () =>
      s.waiting()?.items.map((item) => (item as { id: string }).id);
    const others = [2, 3, 4, 5].map((n) => `session-${n}`);
    expect(sessions()).toEqual(others);
    // The server took both answers and the session stopped.
    act(() =>
      applyConsoleChanges(s.h.queryClient, s.h.client, [
        { session_id: SESSION_ID, status: "stopped", open_request_ids: [] },
      ]),
    );
    const frame = () =>
      lastConsoleFrame(s.h.queryClient, s.h.client, SESSION_ID);
    expect(frame()).toBeDefined();
    const [first, last] = s.h.queryClient.getMutationCache().getAll();
    s.release(Response.error());
    await waitFor(() => expect(first?.state.status).toBe("error"));
    // The other answer is still on its way and may read the frame.
    expect(last?.state.status).toBe("pending");
    expect(frame()).toBeDefined();
    expect(s.pending()?.items).toEqual([]);
    expect(s.answerable()?.items).toEqual([]);
    expect(sessions()).toEqual(others);
    s.releaseSecond(Response.error());
    await waitFor(() => expect(last?.state.status).toBe("error"));
    expect(s.pending()?.items).toEqual([]);
    expect(s.answerable()?.items).toEqual([]);
    expect(sessions()).toEqual(others);
    expect(frame()).toBeUndefined();
  });

  test("끝난 세션의 프레임이 지워진 뒤 시작한 답은 프레임 없이 가고, 그 뒤 요청을 닫은 프레임이 거절 뒤 되살아남을 막는다", async () => {
    const s = seeded(["req_1"]);
    // The session ended with nothing open; a read since brought req_1.
    act(() => {
      applyConsoleChanges(s.h.queryClient, s.h.client, [
        { session_id: SESSION_ID, status: "idle", open_request_ids: [] },
      ]);
      s.h.queryClient.setQueryData(s.h.keys.waiting, s.before.waiting as never);
      s.h.queryClient.setQueryData(s.h.keys.pending, s.before.pending as never);
      s.h.queryClient.setQueryData(
        s.answerableKey,
        s.before.answerable as never,
      );
    });
    expect(
      lastConsoleFrame(s.h.queryClient, s.h.client, SESSION_ID),
    ).toBeUndefined();
    act(() => s.result.current.mutate(allow));
    await waitFor(() => expect(s.waiting()?.items).toHaveLength(4));
    const [answer] = s.h.queryClient.getMutationCache().getAll();
    await waitFor(() => expect(answer?.state.context).toBeDefined());
    expect(
      (answer?.state.context as { frameSeq: number | undefined }).frameSeq,
    ).toBeUndefined();
    act(() =>
      applyConsoleChanges(s.h.queryClient, s.h.client, [
        { session_id: SESSION_ID, status: "running", open_request_ids: [] },
      ]),
    );
    s.release(serverError());
    await waitFor(() => expect(s.result.current.isError).toBe(true));
    expect(s.pending()?.items).toEqual([]);
    expect(s.answerable()?.items).toEqual([]);
    expect(
      s.waiting()?.items.map((item) => (item as { id: string }).id),
    ).toEqual([2, 3, 4, 5].map((n) => `session-${n}`));
  });

  test("세션 화면이 자기 pending 목록을 읽고 있으면, Home 목록에 그 세션의 다른 요청이 없어도 자기 목록에 남은 요청이 세션을 배지에 둔다", async () => {
    const s = seeded(["req_1", "req_2"]);
    // The workspace's list was read before req_2 came.
    act(() => {
      s.h.queryClient.setQueryData(s.answerableKey, {
        ...s.before.answerable,
        items: s.before.answerable.items.slice(0, 1),
      } as never);
    });
    const reader = renderHook(
      () =>
        useQuery({
          ...pendingRequestsQuery(s.h.client, SESSION_ID),
          staleTime: Infinity,
          refetchInterval: false,
        }),
      { wrapper: s.h.wrapper },
    );
    act(() => s.result.current.mutate(allow));
    await waitFor(() => expect(s.pending()?.items).toHaveLength(1));
    expect(s.answerable()?.items).toEqual([]);
    expect(s.waiting()).toEqual(s.before.waiting);
    reader.unmount();
    s.release(receipt());
    await waitFor(() => expect(s.result.current.isSuccess).toBe(true));
  });
});

describe("useSendMessage", () => {
  test("queues the message as the next turn", async () => {
    const h = harness(() =>
      json(202, {
        turn_id: "2",
        receipt_id: RECEIPT_ID,
        receipt_status: "accepted",
      }),
    );
    const { result } = renderHook(() => useSendMessage(SESSION_ID), {
      wrapper: h.wrapper,
    });
    const turn = await act(() =>
      result.current.mutateAsync({ message: "and the tests too" }),
    );
    expect(turn.turn_id).toBe("2");
    expect(h.sent).toEqual([
      {
        method: "POST",
        path: `${BASE}/messages`,
        idempotencyKey: expect.any(String),
        body: { message: "and the tests too", mode: "enqueue" },
      },
    ]);
    expect(h.invalidated()).toEqual([
      [h.keys.list, true],
      [h.keys.waiting, true],
      [h.keys.agentLists, false],
      [h.keys.detail, true],
      [h.keys.turns, false],
    ]);
  });
});

describe("useSessionControl", () => {
  test("sends each command to its own endpoint, each with a fresh idempotency key", async () => {
    const h = harness(receipt);
    const { result } = renderHook(() => useSessionControl(SESSION_ID), {
      wrapper: h.wrapper,
    });
    const commands: SessionControl[] = [
      { action: "interrupt", body: { target_turn_id: "1" } },
      { action: "pause", body: { expected_revision: 3, reason: "lunch" } },
      { action: "resume", body: { expected_revision: 4 } },
      { action: "terminate", body: { expected_revision: 5 } },
      // A restart takes no body.
      { action: "restart" },
      { action: "restart", discardUnsaved: false },
      { action: "restart", discardUnsaved: true },
    ];
    for (const command of commands)
      await act(() => result.current.mutateAsync(command));
    expect(
      h.sent.map(({ method, path, body }) => [method, path, body]),
    ).toEqual(
      commands.map((command) => [
        "POST",
        `${BASE}/${command.action}`,
        "body" in command ? command.body : undefined,
      ]),
    );
    // Only what someone was told goes is given up.
    expect(h.sent.map(({ search }) => search)).toEqual([
      ...commands.slice(1).map(() => undefined),
      "?discard_unsaved=true",
    ]);
    expect(new Set(h.sent.map((s) => s.idempotencyKey)).size).toBe(7);
    // The queued turns a restart cancelled are read again too.
    expect(h.invalidated().slice(0, 6)).toEqual([
      [h.keys.list, true],
      [h.keys.waiting, true],
      [h.keys.agentLists, false],
      [h.keys.detail, true],
      [h.keys.pending, false],
      [h.keys.turns, false],
    ]);
  });
});

describe("a retried command", () => {
  test("sends its retry under the same idempotency key, the next call under a new one", async () => {
    let calls = 0;
    const h = harness(
      () => (++calls === 1 ? serverError() : receipt()),
      new QueryClient({
        defaultOptions: { mutations: { retry: 1, retryDelay: 0 } },
      }),
    );
    const { result } = renderHook(() => useSessionControl(SESSION_ID), {
      wrapper: h.wrapper,
    });
    const interrupt = {
      action: "interrupt",
      body: { target_turn_id: "1" },
    } as const;
    await act(() => result.current.mutateAsync(interrupt));
    await act(() => result.current.mutateAsync(interrupt));
    const [first, retry, next] = h.sent.map((s) => s.idempotencyKey);
    expect(h.sent).toHaveLength(3);
    expect(retry).toBe(first as string);
    expect(next).not.toBe(first as string);
  });

  test("overlapping calls with the same variables each keep their own key", async () => {
    // The first request under each key fails once, so every call retries.
    const seen = new Set<string | null>();
    const h = harness(
      ({ idempotencyKey }) => {
        if (seen.has(idempotencyKey)) return receipt();
        seen.add(idempotencyKey);
        return serverError();
      },
      new QueryClient({
        defaultOptions: { mutations: { retry: 1, retryDelay: 0 } },
      }),
    );
    const { result } = renderHook(() => useSessionControl(SESSION_ID), {
      wrapper: h.wrapper,
    });
    const interrupt = {
      action: "interrupt",
      body: { target_turn_id: "1" },
    } as const;
    await act(() =>
      Promise.all([
        result.current.mutateAsync(interrupt),
        result.current.mutateAsync(interrupt),
      ]),
    );
    const uses = new Map<string | null, number>();
    for (const { idempotencyKey } of h.sent)
      uses.set(idempotencyKey, (uses.get(idempotencyKey) ?? 0) + 1);
    expect([...uses.values()]).toEqual([2, 2]);
  });
});

// An answer reads its lists again refused or not; useAnswer's own tests cover it.
describe("a refused command", () => {
  const cases: [string, (h: ReturnType<typeof harness>) => Promise<unknown>][] =
    [
      [
        "useSendMessage",
        async (h) => {
          const { result } = renderHook(() => useSendMessage(SESSION_ID), {
            wrapper: h.wrapper,
          });
          return act(() => result.current.mutateAsync({ message: "hi" }));
        },
      ],
      [
        "useSessionControl",
        async (h) => {
          const { result } = renderHook(() => useSessionControl(SESSION_ID), {
            wrapper: h.wrapper,
          });
          return act(() =>
            result.current.mutateAsync({
              action: "interrupt",
              body: { target_turn_id: "1" },
            }),
          );
        },
      ],
    ];

  for (const [name, run] of cases) {
    test(`${name} hands the caller the error and leaves the cache alone`, async () => {
      const h = harness(serverError);
      const error = await run(h).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).status).toBe(500);
      expect((error as ApiError).code).toBe("INTERNAL_ERROR");
      expect(h.sent).toHaveLength(1);
      expect(h.invalidated()).toEqual([]);
      const detail = h.queryClient
        .getQueryCache()
        .find({ queryKey: h.keys.detail });
      expect(detail?.state.data).toBe(h.seeded);
      expect(detail?.state.isInvalidated).toBe(false);
    });
  }
});

describe("eventToolCallId", () => {
  test("a permission or question request carries the call it holds back", () => {
    for (const kind of ["permission", "question"] as const) {
      expect(
        eventToolCallId({
          event: "question",
          data: {
            request_id: "req_1",
            tool_use_id: "call_2",
            kind,
            input: {},
          },
        }),
      ).toBe("call_2");
    }
  });
});

describe("useSessionEvents", () => {
  const status = ["status", { phase: "running" }] as const;
  const assistant = [
    "assistant",
    {
      type: "assistant",
      message: { content: [{ type: "text", text: "on it" }] },
    },
  ] as const;
  const toolUse = [
    "tool_use",
    {
      type: "assistant",
      message: {
        content: [{ type: "tool_use", id: "call_1", name: "Bash", input: {} }],
      },
    },
  ] as const;
  const toolResult = [
    "tool_result",
    { tool_use_id: "call_1", content: "ok" },
  ] as const;
  const question = [
    "question",
    {
      request_id: "req_1",
      tool_use_id: "call_2",
      kind: "permission",
      tool: "Bash",
      input: { command: "git push" },
    },
  ] as const;
  const result = [
    "result",
    { type: "result", subtype: "success", session_id: "engine-1" },
  ] as const;
  const error = ["error", { message: "engine crashed" }] as const;

  function open() {
    const h = harness(receipt);
    const hook = renderHook(() => useSessionEvents(SESSION_ID, true), {
      wrapper: h.wrapper,
    });
    return { h, hook };
  }

  test("a burst refreshes each query its events make stale, once", async () => {
    const { h, hook } = open();
    await waitFor(() => expect(hook.result.current.state).toBe("open"));
    act(() => {
      h.stream.push(status, assistant, question, status, result, error);
    });
    await waitFor(() => expect(hook.result.current.events).toHaveLength(6));
    await waitFor(() => expect(h.invalidated()).toHaveLength(11));
    expect(h.invalidated()).toEqual([
      [h.keys.list, true],
      [h.keys.waiting, true],
      [h.keys.agentLists, false],
      [h.keys.detail, true],
      [h.keys.pending, false],
      [h.keys.usage, false],
      [h.keys.turns, false],
      [h.keys.restarts, false],
      [h.keys.handoffs, false],
      [h.keys.github, false],
      [h.keys.denials, false],
    ]);
  });

  test("a status event marks the sidebar's waiting count stale at once", async () => {
    const { h, hook } = open();
    h.queryClient.setQueryData(h.keys.waiting, {
      items: [],
      next_cursor: null,
    });
    await waitFor(() => expect(hook.result.current.state).toBe("open"));
    act(() => {
      h.stream.push(status);
    });
    await waitFor(() =>
      expect(h.queryClient.getQueryState(h.keys.waiting)?.isInvalidated).toBe(
        true,
      ),
    );
  });

  test("a status event marks every agent's session list stale, and no session detail", async () => {
    const { h, hook } = open();
    const page = { items: [], next_cursor: null };
    const agentList = (agentId: string) =>
      agentSessionsQuery(h.client, agentId).queryKey;
    h.queryClient.setQueryData(agentList("agent-a"), page);
    h.queryClient.setQueryData(agentList("agent-b"), page);
    const other = sessionQuery(h.client, "other-session").queryKey;
    h.queryClient.setQueryData(other, { id: "other-session" } as never);
    await waitFor(() => expect(hook.result.current.state).toBe("open"));
    act(() => {
      h.stream.push(status);
    });
    await waitFor(() =>
      expect(
        ["agent-a", "agent-b"].map(
          (id) => h.queryClient.getQueryState(agentList(id))?.isInvalidated,
        ),
      ).toEqual([true, true]),
    );
    expect(h.queryClient.getQueryState(other)?.isInvalidated).toBe(false);
  });

  test("each event kind refreshes what it can change", async () => {
    const { h, hook } = open();
    await waitFor(() => expect(hook.result.current.state).toBe("open"));
    const expected = [
      [question, [h.keys.detail, h.keys.pending]],
      [result, [h.keys.detail, h.keys.usage, h.keys.github, h.keys.denials]],
      [error, [h.keys.detail, h.keys.denials]],
      [
        [
          "system",
          {
            type: "system",
            subtype: "workspace_limit_mode",
            bytes: "hard",
            inodes: "unknown",
            reason: "storage_declaration_and_capacity",
          },
        ],
        [h.keys.detail],
      ],
      [
        [
          "system",
          {
            type: "system",
            subtype: "agent_settings_changed",
            from: "sha256:earlier",
            to: "sha256:active",
          },
        ],
        [h.keys.detail],
      ],
    ] as const;
    let seen = 0;
    for (const [event, keys] of expected) {
      act(() => {
        h.stream.push(event);
      });
      await waitFor(() =>
        expect(h.invalidated().length).toBe(seen + keys.length),
      );
      expect(
        h
          .invalidated()
          .slice(seen)
          .map(([key]) => key),
      ).toEqual([...keys]);
      seen += keys.length;
    }
  });

  test("a reconnect by hand keeps the events shown and adds a replayed one once", async () => {
    const { h, hook } = open();
    await waitFor(() => expect(hook.result.current.state).toBe("open"));
    act(() => {
      h.stream.push(status, assistant);
    });
    await waitFor(() => expect(hook.result.current.events).toHaveLength(2));
    act(() => hook.result.current.reconnect());
    await waitFor(() => expect(hook.result.current.state).toBe("open"));
    act(() => {
      h.stream.replay("ev_2", assistant);
      h.stream.push(result);
    });
    await waitFor(() => expect(hook.result.current.events).toHaveLength(3));
    expect(hook.result.current.events.map((e) => e.id)).toEqual([
      "ev_1",
      "ev_2",
      "ev_3",
    ]);
  });

  describe("a stream put to rest", () => {
    test("stays shut until woken, then resumes after its last event", async () => {
      const { h, hook } = open();
      await waitFor(() => expect(hook.result.current.state).toBe("open"));
      act(() => {
        h.stream.push(status, assistant);
      });
      await waitFor(() => expect(hook.result.current.events).toHaveLength(2));
      act(() => h.stream.rest());
      await waitFor(() => expect(hook.result.current.rest).toBe("resting"));
      // Long past the backoff a dropped stream would wait.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(h.stream.opened).toEqual([null]);
      expect(hook.result.current.state).not.toBe("closed");
      expect(hook.result.current.events).toHaveLength(2);

      act(() => hook.result.current.wake());
      await waitFor(() => expect(h.stream.opened).toEqual([null, "ev_2"]));
      await waitFor(() => expect(hook.result.current.rest).toBe("awake"));
      act(() => {
        h.stream.push(result);
      });
      await waitFor(() => expect(hook.result.current.events).toHaveLength(3));
      expect(hook.result.current.events.map((e) => e.id)).toEqual([
        "ev_1",
        "ev_2",
        "ev_3",
      ]);
    });

    test("is caught up while its mark says so", async () => {
      const { h, hook } = open();
      await waitFor(() => expect(hook.result.current.state).toBe("open"));
      act(() => h.stream.rest());
      await waitFor(() => expect(hook.result.current.rest).toBe("resting"));
      const seen: string[] = [];
      act(() => hook.result.current.wake());
      seen.push(hook.result.current.rest);
      await waitFor(() => expect(hook.result.current.rest).toBe("awake"));
      expect(seen).toEqual(["resuming"]);
    });

    test("a dropped stream still reconnects at once, unwoken", async () => {
      const { h, hook } = open();
      await waitFor(() => expect(hook.result.current.state).toBe("open"));
      act(() => {
        h.stream.push(status);
      });
      await waitFor(() => expect(hook.result.current.events).toHaveLength(1));
      act(() => h.stream.drop());
      await waitFor(() => expect(h.stream.opened).toEqual([null, "ev_1"]));
      expect(hook.result.current.rest).toBe("awake");
    });
  });

  test("messages and tool calls refresh nothing", async () => {
    const { h, hook } = open();
    await waitFor(() => expect(hook.result.current.state).toBe("open"));
    act(() => {
      h.stream.push(assistant, toolUse, toolResult);
    });
    await waitFor(() => expect(hook.result.current.events).toHaveLength(3));
    // A question after them proves a flush would have run by now.
    act(() => {
      h.stream.push(question);
    });
    await waitFor(() => expect(h.invalidated()).toHaveLength(2));
    expect(h.invalidated().map(([key]) => key)).toEqual([
      h.keys.detail,
      h.keys.pending,
    ]);
  });
});
