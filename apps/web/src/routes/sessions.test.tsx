import { beforeEach, describe, expect, test } from "bun:test";
import {
  type ListPendingRequestsResponse,
  SAVE_BLOCK_KINDS,
  SESSION_STATE_VALUES,
  SESSION_STATE_WORDS,
  type SessionDetail,
  type SessionState,
  type SessionSummary,
  type SessionUsageResponse,
} from "@werft-ai/contracts";
import { READ_ONCE_MORE_MS } from "@werft-ai/core";
import {
  letPass,
  resizeViewport,
  setupUser,
  setViewport,
} from "@werft-ai/ui/test-support/dom";
import {
  AGENT_ID,
  agentListItem,
  agentServer,
} from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  keys,
  me,
  memberMe,
  RECEIPT_ID,
  USER_ID,
} from "../test-support/fake-api.ts";
import { pacesOf } from "../test-support/paces.ts";
import { appHarness } from "../test-support/render-app.tsx";
import {
  sessionCommand,
  sessionMenu,
  unfoldDetails,
} from "../test-support/session-parts.ts";
import { pageCost } from "./session-overview.tsx";
import type { SessionsSearch } from "./sessions.tsx";

const { cleanup, renderAt, screen, waitFor, act, within, fireEvent } =
  await appHarness();

// After the harness: the screen's kit has to see the DOM when it loads.
const { withSessionsFilter } = await import("./sessions.tsx");
const { formatSettingLabel } = await import("@werft-ai/ui");

const SESSION_ID = "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01";
const OTHER_ID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const THIRD_ID = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const AT = "2026-10-11T08:14:02.000Z";
const SLACK_PERMALINK =
  "https://acme.slack.com/archives/C0OPS/p1793000000000100";
// Far enough ahead that a request still takes answers.
const LATER = "2099-01-01T00:00:00.000Z";
/** A session list row's opener, named as the screen names it. */
const opener = (name: string) => `세션 열기: ${name}`;
/** The composer's button while the field is empty and work runs. */
const STOP = { name: "지금 하는 일 멈추기" };
const TERMINATE_ACCEPTED = {
  receipt_id: RECEIPT_ID,
  receipt_status: "accepted",
  external_effects_reverted: false,
};
const receiptAccepted = () =>
  json(202, { receipt_id: RECEIPT_ID, receipt_status: "accepted" });

const posts = (api: {
  calls: readonly {
    method: string;
    path: string;
    body: unknown;
    headers: Headers;
  }[];
}) => api.calls.filter((call) => call.method === "POST");

interface Connection {
  readonly request: Request;
  push(text: string): void;
  end(): void;
}

/**
 * The server's side of the session's event stream. Each connection the
 * screen asks for waits until the test calls open(), so the screen's
 * "connecting" state can be seen; frames go to the newest open one.
 */
class FakeEventStream {
  readonly requests: Request[] = [];
  private waiting: (() => void)[] = [];
  private live: Connection | null = null;
  private refusal: (() => Response) | null = null;

  readonly route = (request: Request): Promise<Response> => {
    this.requests.push(request);
    if (this.refusal) return Promise.resolve(this.refusal());
    return new Promise((resolve, reject) => {
      request.signal.addEventListener("abort", () =>
        reject(new DOMException("aborted", "AbortError")),
      );
      this.waiting.push(() => resolve(this.connect(request)));
    });
  };

  private connect(request: Request): Response {
    const encoder = new TextEncoder();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => {
        controller = c;
      },
    });
    request.signal.addEventListener("abort", () =>
      controller.error(new DOMException("aborted", "AbortError")),
    );
    this.live = {
      request,
      push: (text) => controller.enqueue(encoder.encode(text)),
      end: () => controller.close(),
    };
    return new Response(body, {
      headers: { "content-type": "text/event-stream" },
    });
  }

  open() {
    for (const release of this.waiting.splice(0)) release();
  }
  emit(id: string, event: string, data: unknown, turnId: string | null = "1") {
    const envelope = {
      schema_version: 1,
      session_id: SESSION_ID,
      turn_id: turnId,
      attempt_id: null,
      occurred_at: AT,
      data,
    };
    this.live?.push(
      `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(envelope)}\n\n`,
    );
  }
  /** The server lets this stream rest for the person's busier ones. */
  rest() {
    this.live?.push(": rested\n\n");
    this.drop();
  }
  /** The connection ends; the screen reconnects with Last-Event-ID. */
  drop() {
    this.live?.end();
    this.live = null;
  }
  /** The server refuses every connection from now on (the share is gone). */
  fail() {
    this.refusal = () => apiError(404, "NOT_FOUND", "Resource not found");
    this.drop();
  }
  /**
   * Every connection from now on meets a policy that cannot decide, as while
   * storage is unreachable, until recover().
   */
  undecided() {
    this.refusal = () =>
      new Response(
        JSON.stringify({
          error: {
            code: "FORBIDDEN",
            message: "This principal does not hold session.read",
            details: { reason_code: "error" },
          },
        }),
        { status: 403, headers: { "content-type": "application/json" } },
      );
    this.drop();
  }
  recover() {
    this.refusal = null;
  }
  /** Whether the screen has let go of the newest connection. */
  get closed() {
    return this.requests.at(-1)?.signal.aborted ?? false;
  }
}

let stream: FakeEventStream;
beforeEach(() => {
  stream = new FakeEventStream();
  // The timeline view is remembered; each test starts in focus.
  globalThis.localStorage?.clear();
  // So is a draft, by the session the tests share.
  sessionStorage.clear();
});

/** The head's one line under the title: id, agent, channel, cost and tokens. */
async function sessionMeta() {
  return waitFor(() => {
    const meta = document.querySelector<HTMLElement>(
      "[data-slot='session-meta']",
    );
    if (!meta) throw new Error("no session meta line yet");
    return meta;
  });
}
/** The head's progress line: step, tool calls, time, cost and tokens. */
async function sessionProgress() {
  return waitFor(() => {
    const line = document.querySelector<HTMLElement>(
      "[data-slot='session-progress']",
    );
    if (!line) throw new Error("no session progress line yet");
    return line;
  });
}
/** The details tab's values, the folded ones too. */
async function sessionInfo() {
  await unfoldDetails();
  return waitFor(() => {
    const list = document.querySelector<HTMLElement>(
      "[data-slot='session-info']",
    );
    if (!list) throw new Error("no session info yet");
    return list;
  });
}
/** The head line's parts, without the dots between them. */
const headParts = (meta: HTMLElement) =>
  [...meta.children]
    .filter((part) => part.getAttribute("aria-hidden") !== "true")
    .map((part) => part.textContent);
/** The conversation's head: its title, the state beside it, its buttons. */
const pageHead = () =>
  screen
    .getByRole("heading", { level: 1 })
    .closest("[data-slot='page-header']") as HTMLElement;
const EVENTS_ROUTE = `GET /v1/sessions/${SESSION_ID}/events`;

/** The relation select by its label. */
const relationSelect = () =>
  screen.getByRole("combobox", { name: "관계" }) as HTMLSelectElement;

/** Picks a relation by its label. */
async function pickRelation(
  user: Awaited<ReturnType<typeof setupUser>>,
  label: string,
) {
  await user.selectOptions(relationSelect(), label);
}

function summary(id: string, overrides: Partial<SessionSummary> = {}) {
  return {
    id,
    revision: 3,
    admission_state: "active",
    status: "running",
    runtime: {
      kind: "claude_agent_sdk",
      version: "1.0.0",
      connection_id: "default",
      model: "model-default",
      permission_mode: "default",
    },
    repository_id: "demo",
    current_turn_id: "1",
    queued_turn_count: 0,
    turn_time_ms: 0,
    model: "model-default",
    last_event_at: AT,
    created_at: AT,
    updated_at: AT,
    ...overrides,
  } as SessionSummary;
}

/**
 * The list API over `count` running sessions titled "세션 1" on, read
 * `limit` at a time (at most `most`) with the offset as its cursor; `q` keeps
 * the titles that contain it, and any status but running gives none.
 */
function sessionPages(count: number, most = 50) {
  const all = Array.from({ length: count }, (_, index) =>
    summary(`00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, {
      title: `세션 ${index + 1}`,
    }),
  );
  return (request: Request) => {
    const params = new URL(request.url).searchParams;
    const status = params.get("status");
    const q = params.get("q");
    const matching = all.filter(
      (item) =>
        (status === null || status === "running") &&
        (q === null || (item.title ?? "").includes(q)),
    );
    const limit = Math.min(most, Number(params.get("limit") ?? 50));
    const from = Number(params.get("cursor")?.slice(1) ?? 0);
    const to = from + limit;
    return json(200, {
      items: matching.slice(from, to),
      next_cursor: to < matching.length ? `c${to}` : null,
    });
  };
}

const statesOf = (
  at: Partial<Record<SessionState, number>>,
): Record<SessionState, number> => ({
  ...(Object.fromEntries(
    SESSION_STATE_VALUES.map((state) => [state, 0]),
  ) as Record<SessionState, number>),
  ...at,
});

/** The tabs while no number is read. */
const NO_COUNTS = [
  "전체",
  "답변 대기",
  "진행 중",
  "쉬는 중·멈춤",
  "확인 필요",
  "종료됨",
  "숨긴 대화",
];

/** What the tabs' one read answers; they take nothing but `states`. */
const sessionCounts = (at: number | Partial<Record<SessionState, number>>) => ({
  counts: {
    queued: 0,
    running: 0,
    needs_input: 0,
    idle: 0,
    failed: 0,
    stopped: 0,
    cut_off: 0,
  },
  total: 0,
  states: statesOf(typeof at === "number" ? { running: at } : at),
});

/** A page's worth of rows, `first` the first: the test window shows ten. */
const fullPage = (first: SessionSummary) => [
  first,
  ...Array.from({ length: 9 }, () => summary(crypto.randomUUID())),
];

/** The titles of the session rows shown, in order. */
function listedTitles() {
  return screen
    .queryAllByRole("link", { name: /^세션 열기: / })
    .map((link) => link.getAttribute("title"));
}

/** The list's reads, leaving out the inbox's waiting page. */
function listReads(calls: readonly { path: string; search: string }[]) {
  return calls
    .filter(
      (call) =>
        call.path === "/v1/sessions" && call.search !== "?status=needs_input",
    )
    .map((call) => call.search);
}

const detail = {
  ...summary(SESSION_ID, { status: "needs_input" }),
  execution: null,
  checkpoint_revision: null,
  pending_request_count: 1,
  attention: { code: "BUDGET_EXCEEDED", reason: "cost limit reached" },
  durability: {
    last_transcript_persisted_at: null,
    checkpoint_committed_at: null,
    checkpoint_revision: null,
    last_completed_turn_id: null,
    last_checkpointed_turn_id: null,
    checkpoint_pending_reason: null,
    checkpoint_fallback_revision: null,
    context_reset_turn_id: null,
  },
} as SessionDetail;

const usage: SessionUsageResponse = {
  session_id: SESSION_ID,
  period: "session_lifetime",
  refreshed_at: AT,
  cost: {
    amount_usd: "0.000042",
    kind: "estimated",
    source: "provider_usage",
    completeness_scope: "turn_reports",
    complete: false,
    reported_turn_count: 1,
    unreported_turn_count: 0,
    open_turn_count: 1,
    estimated_call_count: 0,
  },
  cost_limit_usd: "25",
  token_count: 1234,
  token_limit: null,
  unknown_price: {
    call_count: 0,
    token_count: 0,
  },
  budget_exceeded: true,
  queued_input_count: 0,
  opening_turn: null,
};

const pending: ListPendingRequestsResponse = {
  answerable: true,
  items: [
    {
      kind: "permission",
      request_id: "req_1",
      turn_id: "1",
      attempt_id: "att_1",
      created_at: AT,
      expires_at: AT,
      tool: "Bash",
      input: { command: "ls" },
    },
  ],
};

const detailRoutes = {
  "GET /v1/auth/me": () => json(200, me()),
  [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, detail),
  [`GET /v1/sessions/${SESSION_ID}/usage`]: () => json(200, usage),
  [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () => json(200, pending),
  [EVENTS_ROUTE]: (request: Request) => stream.route(request),
};

/** The list's route, answering one page of `items` with no next one. */
const sessionList = (items: SessionSummary[]) => () =>
  json(200, { items, next_cursor: null });

/** `detailRoutes` for a session that differs from `detail` by `body`. */
const detailWith = (body: Record<string, unknown>) => ({
  ...detailRoutes,
  [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, { ...detail, ...body }),
});

describe("sessions screen without the approval inbox", () => {
  test("a waiting session's requests are answered in the inbox, not above the list", async () => {
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/sessions": sessionList([
        summary(SESSION_ID, { status: "needs_input" }),
      ]),
    });
    await screen.findByRole("table");
    expect(screen.queryByRole("region", { name: "답변 대기" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^허용/ })).toBeNull();
  });

  test("renders a session and its status tabs from an older server without routine provenance", async () => {
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/sessions": sessionList([
        summary(SESSION_ID, { title: "기존 세션" }),
      ]),
    });
    await screen.findByRole("table");
    expect(
      await screen.findByRole("link", { name: opener("기존 세션") }),
    ).toBeDefined();
    const tabs = await screen.findByRole("tablist", { name: "상태로 보기" });
    expect(tabs.getAttribute("data-variant")).toBe("line");
  });

  // Layout the DOM cannot measure, so the classes that make it are named.
  test("the tabs keep the classes that place them", async () => {
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/sessions": sessionList([summary(SESSION_ID)]),
    });
    const classes = (node: Element | null | undefined) =>
      node?.className.split(" ") ?? [];
    const tabs = await screen.findByRole("tablist", { name: "상태로 보기" });
    expect(classes(tabs)).toEqual(
      expect.arrayContaining([
        "w-auto",
        "justify-start",
        "gap-5",
        "border-b",
        "max-md:-mx-4",
        "max-md:px-4",
        "md:w-full",
      ]),
    );
  });
});

describe("sessions list", () => {
  test("shows the caller's sessions and pages on with the cursor", async () => {
    const user = await setupUser();
    const { api } = renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/sessions": (request) =>
        new URL(request.url).searchParams.get("cursor") === "next-1"
          ? json(200, { items: [summary(OTHER_ID)], next_cursor: null })
          : json(200, {
              items: fullPage(
                summary(SESSION_ID, { status: "idle", turn_time_ms: 30_000 }),
              ),
              next_cursor: "next-1",
            }),
    });

    const link = await screen.findByRole("link", { name: opener(SESSION_ID) });
    expect(link.getAttribute("href")).toBe(`/sessions/${SESSION_ID}`);
    const row = link.closest("tr") as HTMLElement;
    expect(listedTitles()).toHaveLength(10);
    // Untitled: the title cell shows the id's head, the link keeps the whole id.
    expect(within(row).getAllByText(SESSION_ID.slice(0, 8))).toHaveLength(1);
    expect(row.textContent).toContain("상태: 쉬는 중");
    // Idle after a 30-second turn: its run time, not "in progress".
    expect(within(row).getByText("1분 미만")).toBeTruthy();
    expect(screen.getByText(/나에게 공유된 세션입니다/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "다음" }));
    await screen.findByRole("link", { name: opener(OTHER_ID) });
    expect(screen.queryByRole("link", { name: opener(SESSION_ID) })).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "다음" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      api.calls
        .filter(
          (call) =>
            call.path === "/v1/sessions" &&
            call.search !== "?status=needs_input",
        )
        .map((call) => call.search),
    ).toEqual(["?limit=50", "?cursor=next-1&limit=50"]);
  });

  test("shows as many sessions as the window holds, steps through the pages and keeps the first row in the address", async () => {
    const user = await setupUser();
    const { api, history } = renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionPages(18),
      "GET /v1/sessions/counts": () => json(200, sessionCounts(18)),
    });
    await screen.findByRole("link", { name: opener("세션 1") });
    expect(listedTitles()).toHaveLength(10);
    expect(listedTitles().at(-1)).toBe("세션 10");
    const nav = screen.getByRole("navigation", { name: "페이지 이동" });
    expect(screen.getByText("18개 가운데 1–10")).toBeTruthy();
    // The sum under the rows is of these ten.
    expect(screen.getAllByText("이 쪽 비용 합계").length).toBeGreaterThan(0);
    expect(
      within(nav)
        .getByRole("button", { name: "이전" })
        .getAttribute("aria-disabled"),
    ).toBe("true");

    await user.click(within(nav).getByRole("button", { name: "다음" }));
    await screen.findByRole("link", { name: opener("세션 11") });
    expect(listedTitles()).toEqual([
      "세션 11",
      "세션 12",
      "세션 13",
      "세션 14",
      "세션 15",
      "세션 16",
      "세션 17",
      "세션 18",
    ]);
    expect(history.location.search).toBe("?from=11");
    expect(screen.getByText("18개 가운데 11–18")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "다음" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(listReads(api.calls)).toEqual(["?limit=50"]);

    await user.click(screen.getByRole("button", { name: "이전" }));
    await screen.findByRole("link", { name: opener("세션 1") });
    expect(history.location.search).toBe("");
    // Each page is its own entry: back returns to the second.
    act(() => history.back());
    await screen.findByRole("link", { name: opener("세션 11") });
    expect(history.location.search).toBe("?from=11");
    expect(listReads(api.calls)).toHaveLength(1);
  });

  test("a piled-up count past 1,000 reads 1,000+ and gives the pages no total; 1,000 and a live count stay exact", async () => {
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      // More than one read brings, so the list does not know its own end.
      "GET /v1/sessions": sessionPages(60),
      "GET /v1/sessions/counts": () =>
        json(
          200,
          sessionCounts({
            running: 1_005,
            idle: 1_000,
            needs_look: 1_001,
            ended: 1_001,
          }),
        ),
    });
    const tabs = await screen.findByRole("tablist", { name: "상태로 보기" });
    await waitFor(() =>
      expect(
        within(tabs)
          .getAllByRole("tab")
          .map((tab) => tab.textContent),
      ).toEqual([
        "전체 1,000+",
        // Nothing in a tab is no number at all.
        "답변 대기",
        "진행 중 1005",
        "쉬는 중·멈춤 1000",
        "확인 필요 1,000+",
        "종료됨 1,000+",
        "숨긴 대화",
      ]),
    );
    expect(screen.getByText("1,000개 넘음 · 1–10")).toBeTruthy();
    expect(screen.queryByText(/^4007개/)).toBeNull();
  });

  test("a list that fits on one page shows no page links", async () => {
    const { api } = renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionPages(10),
      "GET /v1/sessions/counts": () => json(200, sessionCounts(10)),
    });
    await screen.findByRole("link", { name: opener("세션 10") });
    // A member's counts are of the sessions they can see: the line about the
    // whole workspace is the owner's.
    expect(screen.queryByText(/^수는 워크스페이스의/)).toBeNull();
    expect(listedTitles()).toHaveLength(10);
    expect(
      screen.queryByRole("navigation", { name: "페이지 이동" }),
    ).toBeNull();
    // Every row is here, so the sum is not a page's.
    expect(screen.queryByText("이 쪽 비용 합계")).toBeNull();
    expect(listReads(api.calls)).toEqual(["?limit=50"]);
  });

  test.each([
    [
      "ko",
      "볼 수 없는 세션 5개: 남의 DM과 비공개 세션, 내가 들어가 있지 않은 비공개 채널의 세션",
      "볼 수 없는 세션 1개: 남의 DM이나 비공개 세션, 또는 내가 들어가 있지 않은 비공개 채널의 세션",
      "20개 가운데 1–10",
      "숫자는 전체 세션, 목록은 볼 수 있는 세션입니다.",
    ],
    [
      "en",
      "5 sessions you can't see: others' DMs and private sessions, and sessions in private channels you are not in",
      "1 session you can't see: another person's DM or private session, or one in a private channel you are not in",
      "1–10 of 20",
      "Counts cover every session; the list shows the ones you can see.",
    ],
    [
      "ja",
      "見られないセッション 5件: 他の人のDMと非公開セッション、参加していない非公開チャンネルのセッション",
      "見られないセッション 1件: 他の人のDMか非公開セッション、または参加していない非公開チャンネルのセッション",
      "20件中 1–10",
      "件数はすべてのセッション、一覧は見られるセッションです。",
    ],
  ] as const)(
    "%s: owner sessions page by the window with the total, and a tab names how many sessions the reader cannot see",
    async (locale, many, one, range, intro) => {
      const hidden = statesOf({ running: 1, idle: 2, cut_off: 2 });
      const user = await setupUser();
      const admin = me();
      renderAt(
        "/sessions",
        {
          "GET /v1/auth/me": () =>
            json(200, {
              ...admin,
              permissions: [...admin.permissions, "session.workspace_list"],
            }),
          "GET /v1/sessions": sessionPages(20),
          "GET /v1/sessions/counts": () =>
            json(200, { ...sessionCounts(20), out_of_view_states: hidden }),
        },
        locale,
      );
      expect(await screen.findByText(many)).toBeTruthy();
      const numbers = () =>
        screen
          .getAllByRole("tab")
          .map((tab) => tab.textContent?.match(/\d+$/)?.[0]);
      // All, needs input, running, idle with the cut-off among them.
      expect(numbers().slice(0, 4)).toEqual(["25", undefined, "21", "4"]);
      expect(screen.getByText(range)).toBeTruthy();
      expect(screen.getByText(intro)).toBeTruthy();
      await user.click(screen.getAllByRole("tab")[2] as HTMLElement);
      expect(await screen.findByText(one)).toBeTruthy();
      // None of this status is out of view: no line at all.
      await user.click(screen.getAllByRole("tab")[4] as HTMLElement);
      await waitFor(() => expect(screen.queryByText(one)).toBeNull());
    },
  );

  // The second answer is an older server's, which still says a check is on.
  test.each([
    ["this server's answer", {}],
    ["an older server's answer", { private_channels_pending: true }],
  ])(
    "%s: the list and its counts read once more, and nothing speaks of a check",
    async (_name, older) => {
      const { services } = renderAt("/sessions", {
        "GET /v1/auth/me": () => json(200, memberMe()),
        "GET /v1/sessions": async (request) =>
          json(200, {
            ...(await (await sessionPages(3)(request)).json()),
            ...older,
          }),
        "GET /v1/sessions/counts": () =>
          json(200, { ...sessionCounts(3), ...older }),
      });
      await screen.findByRole("link", { name: opener("세션 3") });
      expect(document.body.textContent).not.toMatch(/확인 중/);
      const paces = pacesOf(services.queryClient, "status");
      expect(paces.length).toBeGreaterThan(1);
      expect(new Set(paces)).toEqual(new Set([READ_ONCE_MORE_MS]));
    },
  );

  test("says beside a session's status that it watches for a reminder, or that its reminders paused", async () => {
    // 10:20 in Seoul.
    const at = "2026-11-23T01:20:00.000Z";
    const idle = (
      id: string,
      title: string,
      wakeup?: SessionSummary["wakeup"],
    ) => ({
      ...summary(id, { status: "idle", title }),
      ...(wakeup === undefined ? {} : { wakeup }),
    });
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": () =>
        json(200, {
          items: [
            idle(SESSION_ID, "지켜보기", { state: "next", at }),
            idle(OTHER_ID, "멈춘 것", { state: "paused", at }),
            idle(crypto.randomUUID(), "옛 서버"),
          ],
          next_cursor: null,
        }),
      "GET /v1/sessions/counts": () => json(200, sessionCounts(3)),
    });
    const status = async (title: string) =>
      (await screen.findByRole("link", { name: opener(title) }))
        .closest("tr")
        ?.querySelectorAll("td")[2]?.textContent;
    expect(await status("지켜보기")).toBe(
      "상태: 쉬는 중 지켜보는 중 · 다음 리마인드 10:20",
    );
    expect(await status("멈춘 것")).toBe("상태: 쉬는 중 리마인드 멈춤");
    expect(await status("옛 서버")).toBe("상태: 쉬는 중");
  });

  test("an address with a first row opens on it, reading the rows before it in turn", async () => {
    const { api } = renderAt("/sessions?from=25", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionPages(40, 12),
      "GET /v1/sessions/counts": () => json(200, sessionCounts(40)),
    });
    await screen.findByRole("link", { name: opener("세션 25") });
    expect(listedTitles()).toHaveLength(10);
    expect(screen.getByText("40개 가운데 25–34")).toBeTruthy();
    expect(listReads(api.calls)).toEqual([
      "?limit=50",
      "?cursor=c12&limit=50",
      "?cursor=c24&limit=50",
    ]);
  });

  test("a first row past the end moves to the last page instead of an empty one", async () => {
    const { history } = renderAt("/sessions?from=91", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionPages(20),
      "GET /v1/sessions/counts": () => json(200, sessionCounts(20)),
    });
    await screen.findByRole("link", { name: opener("세션 11") });
    await waitFor(() => expect(history.location.search).toBe("?from=11"));
  });

  test("a window made taller or a phone keeps the first row, and shows as many as it holds", async () => {
    const { history } = renderAt("/sessions?from=11", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionPages(60),
      "GET /v1/sessions/counts": () => json(200, sessionCounts(60)),
    });
    await screen.findByText("60개 가운데 11–20");
    const rows = async (width: number, height: number) => {
      await resizeViewport(width, height);
      await waitFor(() => expect(listedTitles()[0]).toBe("세션 11"));
      return listedTitles().length;
    };
    try {
      expect(await rows(1440, 1100)).toBe(15);
      expect(await rows(1440, 4000)).toBe(50);
      expect(await rows(390, 844)).toBe(12);
      expect(history.location.search).toBe("?from=11");
    } finally {
      setViewport({ width: 1024, height: 768 });
    }
  });

  test("a count that lags behind the list never stops the address short of a page the list has", async () => {
    const { history } = renderAt("/sessions?from=25", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionPages(30, 12),
      // Counted before ten more sessions started.
      "GET /v1/sessions/counts": () => json(200, sessionCounts(20)),
    });
    await screen.findByRole("link", { name: opener("세션 25") });
    expect(listedTitles()).toHaveLength(6);
    expect(history.location.search).toBe("?from=25");
    // The list's own end, not the count, says how many there are.
    expect(screen.getByText("30개 가운데 25–30")).toBeTruthy();
  });

  test("rows that left between reads leave no empty last page behind", async () => {
    // The cursor promised a second page, but its rows were gone by then.
    const firstPage = sessionPages(13, 10);
    const { history } = renderAt("/sessions?from=11", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": (request) =>
        new URL(request.url).searchParams.has("cursor")
          ? json(200, { items: [], next_cursor: null })
          : firstPage(request),
    });
    await waitFor(() => expect(history.location.search).toBe(""));
    await screen.findByRole("link", { name: opener("세션 10") });
    expect(listedTitles()).toHaveLength(10);
    expect(
      screen.queryByRole("navigation", { name: "페이지 이동" }),
    ).toBeNull();
  });

  test("with no count, the list's last page says where a page past the end lands", async () => {
    const { history } = renderAt("/sessions?from=61", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionPages(20, 12),
    });
    await screen.findByRole("link", { name: opener("세션 11") });
    await waitFor(() => expect(history.location.search).toBe("?from=11"));
    expect(screen.getByText("20개 가운데 11–20")).toBeTruthy();
  });

  test("a new status, relation or search opens on the first page", async () => {
    const user = await setupUser();
    const { history } = renderAt("/sessions?from=11", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionPages(20),
      "GET /v1/sessions/counts": () => json(200, sessionCounts(20)),
    });
    await screen.findByRole("link", { name: opener("세션 11") });
    await user.click(
      within(screen.getByRole("tablist", { name: "상태로 보기" })).getByRole(
        "tab",
        { name: /^진행 중/ },
      ),
    );
    await screen.findByRole("link", { name: opener("세션 1") });
    expect(history.location.search).toBe("?status=running");

    await user.click(screen.getByRole("button", { name: "다음" }));
    await screen.findByRole("link", { name: opener("세션 11") });
    expect(history.location.search).toBe("?status=running&from=11");
    await pickRelation(user, "내가 시작한 것");
    await waitFor(() =>
      expect(history.location.search).toBe("?status=running&relation=started"),
    );
    await screen.findByRole("link", { name: opener("세션 1") });

    await user.click(screen.getByRole("button", { name: "다음" }));
    await screen.findByRole("link", { name: opener("세션 11") });
    await user.type(
      screen.getByRole("searchbox", { name: "제목, ID, PR로 찾기" }),
      "세션 2",
    );
    await waitFor(() =>
      expect(history.location.search).toBe("?status=running&relation=started"),
    );
    // "세션 2" and "세션 20": one page, so no page links.
    await waitFor(() => expect(listedTitles()).toEqual(["세션 2", "세션 20"]));
    expect(
      screen.queryByRole("navigation", { name: "페이지 이동" }),
    ).toBeNull();
  });

  test("a next page that failed is asked for again by the retry button", async () => {
    const user = await setupUser();
    let nextCalls = 0;
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/sessions": (request) =>
        new URL(request.url).searchParams.get("cursor") === "next-1"
          ? ++nextCalls === 1
            ? apiError(503, "BACKEND_UNAVAILABLE", "down")
            : json(200, { items: [summary(OTHER_ID)], next_cursor: null })
          : json(200, {
              items: fullPage(summary(SESSION_ID, { status: "idle" })),
              next_cursor: "next-1",
            }),
    });

    await user.click(await screen.findByRole("button", { name: "다음" }));
    await user.click(await screen.findByRole("button", { name: "다시 시도" }));
    await screen.findByRole("link", { name: opener(OTHER_ID) });
    expect(screen.queryByRole("link", { name: opener(SESSION_ID) })).toBeNull();
    expect(nextCalls).toBe(2);
  });

  test("a next page refused for access says so under the rows, with no retry", async () => {
    const user = await setupUser();
    const renderedAt = renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/sessions": (request) =>
        new URL(request.url).searchParams.get("cursor") === "next-1"
          ? apiError(403, "FORBIDDEN", "not allowed")
          : json(200, {
              items: fullPage(summary(SESSION_ID, { status: "idle" })),
              next_cursor: "next-1",
            }),
    });

    const { history } = renderedAt;
    await user.click(await screen.findByRole("button", { name: "다음" }));
    await screen.findByText("이 화면을 볼 권한이 없습니다");
    // The rows read stay, and the address keeps what was asked for.
    expect(screen.getByRole("link", { name: opener(SESSION_ID) })).toBeTruthy();
    expect(history.location.search).toBe("?from=11");
    expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
  });

  test("the retry asks for the page that failed, even after moving back from it", async () => {
    const user = await setupUser();
    const pages = sessionPages(30, 10);
    let failing = true;
    const { history } = renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": (request) =>
        failing && new URL(request.url).searchParams.get("cursor") === "c20"
          ? apiError(503, "BACKEND_UNAVAILABLE", "down")
          : pages(request),
      "GET /v1/sessions/counts": () => json(200, sessionCounts(30)),
    });
    await screen.findByRole("link", { name: opener("세션 1") });
    await user.click(screen.getByRole("button", { name: "다음" }));
    await screen.findByRole("link", { name: opener("세션 11") });
    await user.click(screen.getByRole("button", { name: "다음" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("다음 쪽을 불러오지 못했습니다");
    // The rows before it stay, and the pages say which those are.
    expect(screen.getByText("30개 가운데 11–20")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "이전" }));
    await screen.findByRole("link", { name: opener("세션 1") });
    expect(history.location.search).toBe("");
    failing = false;
    await user.click(within(alert).getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    // Read now, it waits where the reader left the list.
    expect(listedTitles()[0]).toBe("세션 1");
    await user.click(screen.getByRole("button", { name: "다음" }));
    await user.click(screen.getByRole("button", { name: "다음" }));
    await screen.findByRole("link", { name: opener("세션 21") });
    expect(history.location.search).toBe("?from=21");
  });

  test("a failed next page keeps the rows, and retry pressed again while asking asks once", async () => {
    const user = await setupUser();
    let release = () => {};
    let nextCalls = 0;
    const { api, history } = renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/sessions": async (request) => {
        if (new URL(request.url).searchParams.get("cursor") !== "next-1") {
          return json(200, {
            items: fullPage(summary(SESSION_ID, { status: "idle" })),
            next_cursor: "next-1",
          });
        }
        if (++nextCalls === 1) {
          return apiError(503, "BACKEND_UNAVAILABLE", "down");
        }
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return json(200, { items: [summary(OTHER_ID)], next_cursor: null });
      },
    });

    await user.click(await screen.findByRole("button", { name: "다음" }));
    const alert = await screen.findByRole("alert");
    // The rows already read stay above the failure.
    expect(screen.getByRole("link", { name: opener(SESSION_ID) })).toBeTruthy();
    const retry = within(alert).getByRole("button", { name: "다시 시도" });
    await user.click(retry);
    await waitFor(() =>
      expect(retry.getAttribute("aria-disabled")).toBe("true"),
    );
    await user.click(retry);
    await user.click(retry);
    release();
    await screen.findByRole("link", { name: opener(OTHER_ID) });
    // The retry goes on to the page that failed.
    expect(history.location.search).toBe("?from=11");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      api.calls.filter((call) => call.search === "?cursor=next-1&limit=50"),
    ).toHaveLength(2);
  });

  test("from the keyboard 다음 keeps the focus, asks once, and stays at the last page", async () => {
    const user = await setupUser();
    let release = () => {};
    let failing = true;
    const { api } = renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/sessions": async (request) => {
        if (new URL(request.url).searchParams.get("cursor") !== "next-1") {
          return json(200, {
            items: fullPage(summary(SESSION_ID, { status: "idle" })),
            next_cursor: "next-1",
          });
        }
        if (failing) return apiError(503, "BACKEND_UNAVAILABLE", "down");
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return json(200, { items: [summary(OTHER_ID)], next_cursor: null });
      },
    });

    const next = await screen.findByRole("button", { name: "다음" });
    await act(async () => next.focus());
    await user.keyboard("{Enter}");
    await screen.findByRole("alert");
    // A failed page keeps 다음, and the keyboard on it.
    expect(screen.getByRole("button", { name: "다음" }) === next).toBe(true);
    expect(document.activeElement === next).toBe(true);

    // Pressed again, it asks for the page that failed.
    failing = false;
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(
        screen
          .getByRole("link", { name: opener(SESSION_ID) })
          .closest("[aria-busy=true]"),
      ).not.toBeNull(),
    );
    expect(document.activeElement === next).toBe(true);
    await user.keyboard("{Enter}");
    release();
    await screen.findByRole("link", { name: opener(OTHER_ID) });
    // The list ends on the second page: the third pressed meanwhile lands there.
    await waitFor(() =>
      expect(next.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(document.activeElement === next).toBe(true);
    expect(
      api.calls.filter((call) => call.search === "?cursor=next-1&limit=50"),
    ).toHaveLength(2);
  });

  test("a refresh that failed under a shown list is retried as a refresh", async () => {
    const user = await setupUser();
    let down = false;
    const { api, services } = renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/sessions": () =>
        down
          ? apiError(503, "BACKEND_UNAVAILABLE", "down")
          : json(200, {
              items: [summary(SESSION_ID, { status: "idle" })],
              next_cursor: null,
            }),
    });
    const listReads = () =>
      api.calls.filter((call) => call.search === "?limit=50").length;

    await screen.findByRole("link", { name: opener(SESSION_ID) });
    down = true;
    await services.queryClient.invalidateQueries({ queryKey: keys.sessions });
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    // The rows read before stay under the failure.
    expect(screen.getByRole("link", { name: opener(SESSION_ID) })).toBeTruthy();
    down = false;
    const before = listReads();
    await user.click(retry);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull(),
    );
    // The first page again, never a cursor past it.
    expect(listReads()).toBe(before + 1);
    expect(api.calls.some((call) => call.search.includes("cursor"))).toBe(
      false,
    );
  });

  test("in ja the title says すべてのセッション and the way beside it 自分のセッション", async () => {
    renderAt(
      "/sessions",
      {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
      },
      "ja",
    );
    await screen.findByRole("heading", {
      level: 1,
      name: "すべてのセッション",
    });
    expect(
      within(screen.getByRole("main"))
        .getByRole("link", { name: "自分のセッション" })
        .getAttribute("href"),
    ).toBe("/my-sessions");
  });

  test("in ja a running row says 進行中 for the status and the duration", async () => {
    renderAt(
      "/sessions",
      {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/sessions": sessionList([summary(SESSION_ID)]),
      },
      "ja",
    );
    const link = await screen.findByRole("link", {
      name: `セッションを開く: ${SESSION_ID}`,
    });
    const row = link.closest("tr") as HTMLElement;
    expect(within(row).getAllByText("進行中")).toHaveLength(3);
  });

  test("in en the list speaks English", async () => {
    renderAt(
      "/sessions",
      {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/sessions": sessionList([summary(SESSION_ID)]),
      },
      "en",
    );
    const link = await screen.findByRole("link", {
      name: `Open session: ${SESSION_ID}`,
    });
    const row = link.closest("tr") as HTMLElement;
    expect(screen.getByRole("table", { name: "Sessions table" })).toBeTruthy();
    // The status cell, the phone's line under the title and the duration
    // cell all say "In progress" for running.
    expect(within(row).getAllByText("In progress")).toHaveLength(3);
    expect(screen.getByRole("searchbox", { name: "Find by title, ID or PR" }));
    expect(screen.queryByText(/세션/)).toBeNull();
    expect(
      screen.getAllByRole("columnheader").map((head) => head.textContent),
    ).toEqual([
      "Title",
      "Agent",
      "Status",
      "Requested by",
      "Started from",
      "Started",
      "Duration",
      "Cost",
      "Conversation menu",
    ]);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "All sessions",
    );
    // The start reads without its year; hovering it says how long ago.
    const time = row.querySelector("time") as HTMLElement;
    expect(time.textContent).toMatch(/^Oct \d+, \d\d:\d\d$/);
    expect(
      document.getElementById(time.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBeTruthy();
  });

  test("a row's link opens the session inside the app", async () => {
    const user = await setupUser();
    const { history } = renderAt("/sessions", {
      ...detailRoutes,
      "GET /v1/sessions": sessionList([summary(SESSION_ID)]),
    });
    await user.click(
      await screen.findByRole("link", { name: opener(SESSION_ID) }),
    );
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${SESSION_ID}`),
    );
    expect(await screen.findByText("Bash 도구 사용")).toBeTruthy();
  });

  test("a titled session shows its title and not its id", async () => {
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionList([
        summary(SESSION_ID, { title: "hello.txt 만들고 commit" }),
        summary(OTHER_ID, { repository_id: null, runtime: null }),
      ]),
    });
    const titled = await screen.findByRole("link", {
      name: opener("hello.txt 만들고 commit"),
    });
    const row = titled.closest("tr") as HTMLElement;
    expect(row.textContent).not.toContain(SESSION_ID.slice(0, 8));
    const untitled = screen.getByRole("link", { name: opener(OTHER_ID) });
    const bare = untitled.closest("tr") as HTMLElement;
    // No agent, requester, channel or cost in the summary: what is known,
    // not guesses.
    // The agent cell and its own part of the phone's line.
    expect(within(bare).getAllByText("에이전트 없음")).toHaveLength(2);
    // The requester, the time and the cost.
    expect(within(bare).getAllByText("—")).toHaveLength(3);
  });

  test("a row shows its agent, who asked, where it started, its id, time and cost", async () => {
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionList([
        summary(SESSION_ID, {
          title: "배포 점검",
          agent: {
            id: OTHER_ID,
            name: "Release helper",
            settings_label: "2026-10-30_14:30:28",
            settings_is_active: true,
            settings_unapplied_reason: null,
            archived: false,
          },
          created_by: { user_id: OTHER_ID, display_name: "김하나" },
          channel: "slack",
          cost_usd: "0.25",
        }),
        summary(OTHER_ID, {
          status: "stopped",
          title: "문서 정리",
          channel: "web",
          turn_time_ms: 125_000,
          cost_usd: "1.1",
        }),
      ]),
    });
    const link = await screen.findByRole("link", {
      name: "세션 열기: 배포 점검",
    });
    expect(link.getAttribute("href")).toBe(`/sessions/${SESSION_ID}`);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "모든 세션",
    );
    const table = screen.getByRole("table", { name: "세션 표" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual([
      "제목",
      "에이전트",
      "상태",
      "요청자",
      "시작 경로",
      "시작",
      "소요 시간",
      "비용",
      "대화 메뉴",
    ]);
    const row = link.closest("tr") as HTMLElement;
    const cells = within(row).getAllByRole("cell");
    expect(cells.map((cell) => cell.textContent)).toEqual([
      // The phone's row: the agent's face, the title, and under it status ·
      // agent · requester · start, the dots parts of their own.
      expect.stringMatching(
        /^RH배포 점검진행 중·Release helper·김하나·10월 11일 17:14/,
      ),
      "RHRelease helper",
      "상태: 진행 중",
      // A photo's initials before the name, hidden from screen readers.
      "하나김하나",
      "Slack",
      // The absolute time, then its relative hover text.
      expect.stringMatching(/^10월 11일 17:14./),
      "진행 중",
      "$0.25",
      "",
    ]);
    expect(
      row.querySelector("[data-slot=status-text]")?.getAttribute("data-status"),
    ).toBe("run");
    const stopped = screen
      .getByRole("link", { name: "세션 열기: 문서 정리" })
      .closest("tr") as HTMLElement;
    const other = within(stopped).getAllByRole("cell");
    expect(other[1]?.textContent).toBe("에이전트 없음");
    expect(other[3]?.textContent).toBe("—");
    expect(other[4]?.textContent).toBe("웹 콘솔");
    expect(other[6]?.textContent).toBe("2분");
    expect(other[7]?.textContent).toBe("$1.10");
    expect(
      stopped
        .querySelector("[data-slot=status-text]")
        ?.getAttribute("data-status"),
    ).toBe("idle");
    // The sum line: the cost sum under the cost column.
    const foot = table.querySelector("tfoot tr") as HTMLElement;
    expect(
      Array.from(foot.querySelectorAll("td")).map((cell) => cell.textContent),
    ).toEqual(["", "", "", "", "", "", "비용 합계", "비용 합계 $1.35", ""]);
  });

  test("the time cell adds the finished turns' sum to a running session and shows an idle one's sum or a dash", async () => {
    const IDLE_ID = crypto.randomUUID();
    const FRESH_ID = crypto.randomUUID();
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionList([
        summary(SESSION_ID, { status: "running", turn_time_ms: 780_000 }),
        summary(IDLE_ID, { status: "idle", turn_time_ms: 300_000 }),
        summary(FRESH_ID, { status: "idle", turn_time_ms: 0 }),
      ]),
    });
    const timeOf = async (id: string) => {
      const link = await screen.findByRole("link", { name: opener(id) });
      return within(link.closest("tr") as HTMLElement).getAllByRole("cell")[6];
    };
    const running = await timeOf(SESSION_ID);
    expect(running?.textContent).toBe("13분 · 진행 중");
    // A narrow cell drops the state's words, the hover keeps what the sum is.
    expect(running?.querySelector("span[title]")?.getAttribute("title")).toBe(
      "완료된 턴의 합계",
    );
    expect(
      running?.querySelector("span[title] > span")?.className.split(" "),
    ).toContain("max-xl:hidden");
    const idle = await timeOf(IDLE_ID);
    expect(idle?.textContent).toBe("5분");
    expect(idle?.querySelector("[title]")).toBeNull();
    expect((await timeOf(FRESH_ID))?.textContent).toBe("—");
  });

  test("a row says why it needs a look, preview, withheld title, archived and hidden agent", async () => {
    const THIRD_ID = crypto.randomUUID();
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionList([
        summary(SESSION_ID, {
          title: "미리 본 세션",
          preview: true,
          status: "failed",
          admission_state: "recovery_required",
          agent: {
            id: OTHER_ID,
            name: "Release helper",
            settings_label: "2026-10-30_14:30:28",
            settings_is_active: true,
            settings_unapplied_reason: null,
            archived: true,
          },
        }),
        summary(OTHER_ID, {
          title: null,
          title_deleted_at: AT,
          agent_hidden: true,
        }),
        summary(THIRD_ID, { title: "요청자 없음" }),
      ]),
    });
    const row = (
      await screen.findByRole("link", { name: opener("미리 본 세션") })
    ).closest("tr") as HTMLElement;
    const cells = within(row).getAllByRole("cell");
    expect(cells[0]?.textContent).toMatch(
      /^RH미리 본 세션미리보기확인 필요 마지막 일이 실패함·Release helper·\d+월 .+/,
    );
    expect(cells[1]?.textContent).toBe("RHRelease helper보관됨");
    expect(cells[2]?.textContent).toBe("상태: 확인 필요 마지막 일이 실패함");
    const withheld = screen
      .getByRole("link", { name: opener("Slack에서 삭제됨") })
      .closest("tr") as HTMLElement;
    const hidden = within(withheld).getAllByRole("cell");
    expect(hidden[0]?.textContent).toMatch(
      /^Slack에서 삭제됨진행 중·볼 수 없는 에이전트·\d+월 .+/,
    );
    expect(hidden[1]?.textContent).toBe("볼 수 없는 에이전트");
    // No requester: the phone's line leaves it out rather than say "—".
    const bare = screen
      .getByRole("link", { name: opener("요청자 없음") })
      .closest("tr") as HTMLElement;
    expect(within(bare).getAllByRole("cell")[0]?.textContent).toMatch(
      /^요청자 없음진행 중·에이전트 없음·\d+월 .+/,
    );
  });

  test("a row a routine began names the routine as its requester", async () => {
    const routine_source = {
      id: crypto.randomUUID(),
      name: "주간 문의 요약",
      schedule_text: "Runs on a schedule",
    };
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionList([
        summary(SESSION_ID, { title: "루틴이 연 것", routine_source }),
        summary(OTHER_ID, {
          title: "지운 루틴이 연 것",
          routine_source,
          routine_deleted: true,
        }),
      ]),
    });
    const requester = async (name: string) =>
      within(
        (await screen.findByRole("link", { name: opener(name) })).closest(
          "tr",
        ) as HTMLElement,
      ).getAllByRole("cell")[3]?.textContent;
    expect(await requester("루틴이 연 것")).toBe("루틴");
    expect(await requester("지운 루틴이 연 것")).toBe("삭제된 루틴");
  });

  test("a page none of whose rows says its cost sums to —", async () => {
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionList([summary(SESSION_ID)]),
    });
    const link = await screen.findByRole("link", { name: opener(SESSION_ID) });
    const cells = within(link.closest("tr") as HTMLElement).getAllByRole(
      "cell",
    );
    expect(cells[7]?.textContent).toBe("—");
    expect(document.querySelector("[data-slot=table-sum]")?.textContent).toBe(
      "—",
    );
  });

  test("pageCost adds the rows that say their cost, and is null with none", () => {
    expect(
      pageCost([
        summary(SESSION_ID, { cost_usd: "0.5" }),
        summary(OTHER_ID),
        summary(OTHER_ID, { cost_usd: "2.25" }),
      ]),
    ).toBe(2.75);
    expect(pageCost([summary(SESSION_ID)])).toBeNull();
    expect(pageCost([])).toBeNull();
  });

  test("a waiting row, a cut-off idle row and an approval wait all draw the wait's dot, each in its own words", async () => {
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionList([
        summary(SESSION_ID, { status: "needs_input", title: "기다림" }),
        summary(OTHER_ID, {
          status: "idle",
          last_turn_cut_off: true,
          title: "끊김",
        }),
        summary(THIRD_ID, {
          status: "needs_input",
          awaiting: ["question", "permission"],
          title: "승인과 질문",
        }),
      ]),
    });
    const shown = async (title: string) => {
      const status = (await screen.findByRole("link", { name: opener(title) }))
        .closest("tr")
        ?.querySelector("[data-slot=status-text]");
      return [status?.getAttribute("data-status"), status?.textContent];
    };
    expect(await shown("기다림")).toEqual(["wait", "답변 대기"]);
    expect(await shown("끊김")).toEqual(["wait", "끊김"]);
    expect(await shown("승인과 질문")).toEqual(["wait", "승인 대기"]);
  });

  test("the search box asks the API with the trimmed text, and an empty box sends none", async () => {
    const user = await setupUser();
    const { api } = renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": (request) => {
        const q = new URL(request.url).searchParams.get("q");
        const items = [
          summary(SESSION_ID, { title: "README 정리" }),
          summary(OTHER_ID, { title: "api6.txt 쓰고 push" }),
        ].filter(
          (item) => q === null || (item.title ?? "").toLowerCase().includes(q),
        );
        return json(200, { items, next_cursor: null });
      },
    });
    const search = await screen.findByRole("searchbox", {
      name: "제목, ID, PR로 찾기",
    });
    await screen.findByRole("link", { name: "세션 열기: README 정리" });
    expect((search as HTMLInputElement).maxLength).toBe(200);
    // The search box leads the toolbar row, ahead of the relation select.
    expect(
      document
        .querySelector("[data-slot=filter-bar]")
        ?.firstElementChild?.getAttribute("data-slot"),
    ).toBe("search-input");

    await user.type(search, "  readme ");
    // A boolean: a failing matcher that is handed a DOM node prints the page.
    await waitFor(() =>
      expect(
        screen.queryByRole("link", {
          name: "세션 열기: api6.txt 쓰고 push",
        }) === null,
      ).toBe(true),
    );
    const reads = api.calls.filter((call) => call.path === "/v1/sessions");
    expect(reads.map((call) => call.search)).toContain("?q=readme&limit=50");
    // Only the settled text goes out, not each keystroke.
    expect(
      reads
        .filter((call) => call.search.startsWith("?q="))
        .map((c) => c.search),
    ).toEqual(["?q=readme&limit=50"]);
    expect(
      api.calls.some(
        (call) =>
          call.path === "/v1/sessions/counts" &&
          call.search.startsWith("?q=readme&"),
      ),
    ).toBe(true);

    await user.clear(search);
    await user.type(search, "   ");
    await screen.findByRole("link", { name: "세션 열기: api6.txt 쓰고 push" });
    // Spaces alone are no search: the API would refuse an empty q.
    expect(api.calls.some((call) => /[?&]q=(&|$)/.test(call.search))).toBe(
      false,
    );

    await user.clear(search);
    await user.type(search, "없는 세션");
    expect(await screen.findByText("조건에 맞는 세션이 없습니다")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "필터 지우기" }));
    expect((search as HTMLInputElement).value).toBe("");
    expect(document.activeElement === search).toBe(true);
    expect(
      await screen.findByRole("link", { name: "세션 열기: README 정리" }),
    ).toBeTruthy();
  });

  test("a search emptied and typed again within the pause never reads the old term", async () => {
    const user = await setupUser();
    const { api } = renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionList([summary(SESSION_ID)]),
    });
    const search = await screen.findByRole("searchbox", {
      name: "제목, ID, PR로 찾기",
    });
    await screen.findByRole("link", { name: opener(SESSION_ID) });
    await user.type(search, "alpha");
    await waitFor(() =>
      expect(
        api.calls.some((call) => call.search.startsWith("?q=alpha&")),
      ).toBe(true),
    );
    const before = api.calls.length;
    await user.clear(search);
    await user.type(search, "beta");
    await waitFor(() =>
      expect(api.calls.some((call) => call.search.startsWith("?q=beta&"))).toBe(
        true,
      ),
    );
    expect(
      api.calls.slice(before).filter((call) => call.search.includes("alpha")),
    ).toEqual([]);
  });

  test("a new relation keeps the last rows, marked busy, until its own answer replaces them", async () => {
    const user = await setupUser();
    let answer: (() => void) | undefined;
    renderAt("/sessions?relation=shared", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": (request) =>
        new URL(request.url).searchParams.get("relation") === "assigned"
          ? new Promise<Response>((resolve) => {
              answer = () =>
                resolve(
                  json(200, {
                    items: [summary(SESSION_ID)],
                    next_cursor: null,
                  }),
                );
            })
          : json(200, { items: [summary(OTHER_ID)], next_cursor: null }),
    });
    await screen.findByRole("link", { name: opener(OTHER_ID) });
    await pickRelation(user, "담당 에이전트");
    await waitFor(() => expect(answer).toBeDefined());
    const kept = screen.getByRole("link", { name: opener(OTHER_ID) });
    expect(kept.closest("[aria-busy=true]")).not.toBeNull();
    expect(screen.queryByText(/불러오는 중/)).toBeNull();
    act(() => answer?.());
    const fresh = await screen.findByRole("link", {
      name: opener(SESSION_ID),
    });
    expect(screen.queryByRole("link", { name: opener(OTHER_ID) })).toBeNull();
    expect(fresh.closest("[aria-busy=true]")).toBeNull();
  });

  test("a new status tab keeps the last rows on screen while it reads, with no loading in between", async () => {
    const user = await setupUser();
    let answer: (() => void) | undefined;
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": (request) =>
        new URL(request.url).searchParams.get("state") === "needs_look"
          ? new Promise<Response>((resolve) => {
              answer = () =>
                resolve(
                  json(200, {
                    items: [summary(OTHER_ID, { status: "failed" })],
                    next_cursor: null,
                  }),
                );
            })
          : json(200, { items: [summary(SESSION_ID)], next_cursor: null }),
    });
    await screen.findByRole("link", { name: opener(SESSION_ID) });
    await user.click(screen.getByRole("tab", { name: "확인 필요" }));
    await waitFor(() => expect(answer).toBeDefined());
    expect(
      screen
        .getByRole("link", { name: opener(SESSION_ID) })
        .closest("[aria-busy=true]"),
    ).not.toBeNull();
    expect(screen.queryByText(/불러오는 중/)).toBeNull();
    act(() => answer?.());
    await screen.findByRole("link", { name: opener(OTHER_ID) });
    expect(screen.queryByRole("link", { name: opener(SESSION_ID) })).toBeNull();
  });

  test("a new tab after more pages reads its own first page, never the last tab's cursor, and offers no more meanwhile", async () => {
    const user = await setupUser();
    let answer: (() => void) | undefined;
    const { api } = renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": (request) => {
        const params = new URL(request.url).searchParams;
        if (params.get("state") === "needs_look") {
          return new Promise<Response>((resolve) => {
            answer = () =>
              resolve(
                json(200, {
                  items: [summary(OTHER_ID, { status: "failed" })],
                  next_cursor: null,
                }),
              );
          });
        }
        return params.get("cursor") === "next-1"
          ? json(200, {
              items: fullPage(summary(THIRD_ID)),
              next_cursor: "next-2",
            })
          : json(200, {
              items: fullPage(summary(SESSION_ID)),
              next_cursor: "next-1",
            });
      },
    });
    await screen.findByRole("link", { name: opener(SESSION_ID) });
    await user.click(screen.getByRole("button", { name: "다음" }));
    await screen.findByRole("link", { name: opener(THIRD_ID) });

    await user.click(screen.getByRole("tab", { name: "확인 필요" }));
    await waitFor(() => expect(answer).toBeDefined());
    // The new tab opens on page 1: meanwhile the last tab's first page shows.
    expect(screen.getByRole("link", { name: opener(SESSION_ID) })).toBeTruthy();
    expect(
      screen.queryByRole("navigation", { name: "페이지 이동" }),
    ).toBeNull();
    act(() => answer?.());
    await screen.findByRole("link", { name: opener(OTHER_ID) });
    const failedReads = api.calls.filter((call) =>
      call.search.includes("state=needs_look"),
    );
    expect(failedReads.map((call) => call.search)).toEqual([
      "?state=needs_look&limit=50",
    ]);
    expect(api.calls.filter((call) => call.search.includes("next-2"))).toEqual(
      [],
    );
  });

  test("a new tab that fails says so instead of leaving the last tab's rows as its answer", async () => {
    const user = await setupUser();
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": (request) =>
        new URL(request.url).searchParams.get("state") === "needs_look"
          ? apiError(503, "UNAVAILABLE", "down")
          : json(200, { items: [summary(SESSION_ID)], next_cursor: null }),
    });
    await screen.findByRole("link", { name: opener(SESSION_ID) });
    await user.click(screen.getByRole("tab", { name: "확인 필요" }));
    await screen.findByRole("button", { name: "다시 시도" });
    expect(screen.queryByRole("link", { name: opener(SESSION_ID) })).toBeNull();
  });

  test("the relation filter reads that relation, keeps it in the address and with the status tab", async () => {
    const user = await setupUser();
    const { api, history } = renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": (request) => {
        const params = new URL(request.url).searchParams;
        if (params.get("relation") !== "shared") {
          return json(200, { items: [summary(SESSION_ID)], next_cursor: null });
        }
        // The one shared session is running, so none of them needs a look.
        const items = params.get("state") ? [] : [summary(OTHER_ID)];
        return json(200, { items, next_cursor: null });
      },
    });
    await screen.findByRole("link", { name: opener(SESSION_ID) });
    expect(
      [...relationSelect().options].map((option) => option.textContent),
    ).toEqual([
      "볼 수 있는 모든 것",
      "내가 시작한 것",
      "공유받음",
      "담당 에이전트",
    ]);

    await pickRelation(user, "공유받음");
    await screen.findByRole("link", { name: opener(OTHER_ID) });
    expect(relationSelect().value).toBe("shared");
    expect(history.location.search).toContain("relation=shared");
    expect(
      api.calls.some(
        (call) =>
          call.path === "/v1/sessions" &&
          call.search === "?relation=shared&limit=50",
      ),
    ).toBe(true);

    await user.click(screen.getByRole("tab", { name: "확인 필요" }));
    await waitFor(() =>
      expect(
        api.calls.some(
          (call) =>
            call.path === "/v1/sessions" &&
            call.search === "?state=needs_look&relation=shared&limit=50",
        ),
      ).toBe(true),
    );
    expect(history.location.search).toContain("relation=shared");
    expect(history.location.search).toContain("status=needs_look");
    // None among the shared ones: a filter emptied the list.
    expect(await screen.findByText("조건에 맞는 세션이 없습니다")).toBeTruthy();
  });

  test("the status tabs carry the counts the API reads for the same relation and search", async () => {
    renderAt("/sessions?relation=started", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionList([summary(SESSION_ID)]),
      "GET /v1/sessions/counts": (request) =>
        new URL(request.url).searchParams.get("relation") === "started"
          ? json(
              200,
              sessionCounts({
                needs_approval: 1,
                needs_input: 2,
                queued: 1,
                running: 2,
                ending: 1,
                idle: 3,
                cut_off: 1,
                stopped: 4,
                ended: 5,
              }),
            )
          : apiError(400, "INVALID_REQUEST", "wrong relation"),
    });
    const tabs = await screen.findByRole("tablist", { name: "상태로 보기" });
    // Five counted tabs do not fit a phone: one line that scrolls sideways.
    // The chosen tab's bar overhangs the row, so no scrollbar is drawn for it.
    expect(tabs.className).toContain("overflow-x-auto");
    expect(tabs.className).toContain("[scrollbar-width:none]");
    await waitFor(() =>
      expect(
        within(tabs)
          .getAllByRole("tab")
          .map((tab) => tab.textContent),
      ).toEqual([
        "전체 20",
        "답변 대기 3",
        "진행 중 4",
        "쉬는 중·멈춤 8",
        "확인 필요",
        "종료됨 5",
        "숨긴 대화",
      ]),
    );
    // Every number is the same quiet one: the tab's name says what it counts.
    expect(tabs.querySelectorAll("[data-tone]")).toHaveLength(0);
  });

  test("counts that failed leave the tabs without numbers", async () => {
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionList([summary(SESSION_ID)]),
      "GET /v1/sessions/counts": () =>
        apiError(503, "BACKEND_UNAVAILABLE", "down"),
    });
    await screen.findByRole("link", { name: opener(SESSION_ID) });
    const tabs = screen.getByRole("tablist", { name: "상태로 보기" });
    expect(
      within(tabs)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(NO_COUNTS);
  });

  test("a waiting row says how long its oldest request has waited", async () => {
    const asked = new Date(Date.now() - 12 * 60_000 - 5_000).toISOString();
    const later = new Date(Date.now() - 3 * 60_000).toISOString();
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionList([
        summary(SESSION_ID, { status: "needs_input" }),
      ]),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, {
          // Newest first, so taking the first item would read 3분.
          items: [
            {
              kind: "question",
              request_id: "req-2",
              turn_id: "1",
              attempt_id: "1",
              created_at: later,
              expires_at: LATER,
              questions: [
                {
                  question_id: "q1",
                  prompt: "어느 쪽?",
                  options: [],
                  multi_select: false,
                  allow_free_text: true,
                },
              ],
            },
            {
              kind: "question",
              request_id: "req-1",
              turn_id: "1",
              attempt_id: "1",
              created_at: asked,
              expires_at: LATER,
              questions: [
                {
                  question_id: "q1",
                  prompt: "어느 쪽?",
                  options: [],
                  multi_select: false,
                  allow_free_text: true,
                },
              ],
            },
          ],
          answerable: true,
        } satisfies ListPendingRequestsResponse),
    });
    const table = await screen.findByRole("table", { name: "세션 표" });
    await waitFor(() =>
      expect(table.textContent).toContain("상태: 답변 대기 12분"),
    );
    // The phone's line under the title carries the wait too.
    const title = within(table).getAllByRole("cell")[0] as HTMLElement;
    expect(title.textContent).toStartWith(
      "0f8b6a52답변 대기 12분·에이전트 없음",
    );
  });

  test("a wait of an hour or more reads in hours, as on home", async () => {
    const asked = new Date(Date.now() - 120 * 60_000 - 5_000).toISOString();
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionList([
        summary(SESSION_ID, { status: "needs_input" }),
      ]),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, {
          items: [
            {
              kind: "question",
              request_id: "req-1",
              turn_id: "1",
              attempt_id: "1",
              created_at: asked,
              expires_at: LATER,
              questions: [
                {
                  question_id: "q1",
                  prompt: "어느 쪽?",
                  options: [],
                  multi_select: false,
                  allow_free_text: true,
                },
              ],
            },
          ],
          answerable: true,
        } satisfies ListPendingRequestsResponse),
    });
    const table = await screen.findByRole("table", { name: "세션 표" });
    await waitFor(() =>
      expect(table.textContent).toContain("상태: 답변 대기 2시간"),
    );
  });

  test("says so when there are none", async () => {
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
    });
    expect(await screen.findByText("아직 세션이 없습니다.")).toBeTruthy();
  });

  test("a status tab reads only that status and keeps it in the address", async () => {
    const user = await setupUser();
    const { api, history } = renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": (request) => {
        const state = new URL(request.url).searchParams.get("state");
        if (state === "needs_look") {
          return json(200, {
            items: [summary(OTHER_ID, { status: "failed" })],
            next_cursor: null,
          });
        }
        if (state === null) {
          return json(200, { items: [summary(SESSION_ID)], next_cursor: null });
        }
        return json(200, { items: [], next_cursor: null });
      },
    });

    const tabs = await screen.findByRole("tablist", { name: "상태로 보기" });
    expect(
      within(tabs)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(NO_COUNTS);
    // Underlined tabs, then the search box before the relation select.
    expect(tabs.getAttribute("data-variant")).toBe("line");
    const search = screen.getByRole("searchbox", {
      name: "제목, ID, PR로 찾기",
    });
    expect(
      search.compareDocumentPosition(relationSelect()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^필터/ })).toBeNull();
    expect(
      within(tabs)
        .getByRole("tab", { name: "전체" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    await screen.findByRole("link", { name: opener(SESSION_ID) });

    await user.click(within(tabs).getByRole("tab", { name: "확인 필요" }));
    await screen.findByRole("link", { name: opener(OTHER_ID) });
    expect(screen.queryByRole("link", { name: opener(SESSION_ID) })).toBeNull();
    expect(history.location.search).toContain("status=needs_look");
    expect(
      api.calls.some(
        (call) =>
          call.path === "/v1/sessions" &&
          call.search === "?state=needs_look&limit=50",
      ),
    ).toBe(true);

    await user.click(within(tabs).getByRole("tab", { name: "쉬는 중·멈춤" }));
    expect(await screen.findByText("이 상태의 세션이 없습니다.")).toBeTruthy();

    await user.click(within(tabs).getByRole("tab", { name: "전체" }));
    await screen.findByRole("link", { name: opener(SESSION_ID) });
    expect(history.location.search).not.toContain("status=");
  });

  test("every refresh of the full list reaches the status tab, not just the first", async () => {
    const user = await setupUser();
    const { api, services } = renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": (request) =>
        new URL(request.url).searchParams.get("state") === "needs_look"
          ? json(200, {
              items: [summary(OTHER_ID, { status: "failed" })],
              next_cursor: null,
            })
          : json(200, { items: [summary(SESSION_ID)], next_cursor: null }),
    });
    await screen.findByRole("link", { name: opener(SESSION_ID) });
    // The full list stays cached, unmounted, behind the status tab.
    await user.click(screen.getByRole("tab", { name: "확인 필요" }));
    await screen.findByRole("link", { name: opener(OTHER_ID) });
    const failedReads = () =>
      api.calls.filter((call) => call.search === "?state=needs_look&limit=50")
        .length;
    await waitFor(() => expect(failedReads()).toBe(1));
    // As the session hooks refresh: the full list and the waiting page, each
    // by its exact key. The screen never reads the full list's own key.
    for (const expected of [2, 3]) {
      await act(async () => {
        await services.queryClient.invalidateQueries({
          queryKey: keys.sessions,
          exact: true,
        });
        await services.queryClient.invalidateQueries({
          queryKey: keys.waitingSessions,
          exact: true,
        });
      });
      await waitFor(() => expect(failedReads()).toBe(expected));
    }
  });

  test("an address with a status opens on that tab", async () => {
    renderAt("/sessions?status=idle", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": (request) =>
        new URL(request.url).searchParams.get("state") ===
        "stopped,cut_off,idle"
          ? json(200, {
              items: [summary(OTHER_ID, { status: "idle" })],
              next_cursor: null,
            })
          : json(200, { items: [summary(SESSION_ID)], next_cursor: null }),
    });
    const tab = await screen.findByRole("tab", { name: "쉬는 중·멈춤" });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    await screen.findByRole("link", { name: opener(OTHER_ID) });
  });

  // A session of every state, on a server that filters by it.
  const EVERY_STATE = SESSION_STATE_VALUES.map((state) =>
    summary(crypto.randomUUID(), { state, title: `상태 ${state}` }),
  );
  const everyState = {
    "GET /v1/auth/me": () => json(200, memberMe()),
    "GET /v1/sessions": (request: Request) =>
      json(200, { items: inState(request), next_cursor: null }),
    "GET /v1/sessions/counts": () =>
      json(
        200,
        sessionCounts(
          Object.fromEntries(SESSION_STATE_VALUES.map((state) => [state, 1])),
        ),
      ),
  };
  function inState(request: Request) {
    const states = new URL(request.url).searchParams.get("state")?.split(",");
    return EVERY_STATE.filter(
      ({ state }) => !states || (state && states.includes(state)),
    );
  }

  test("a session of any state is in one tab beside the full list, and each tab counts the rows it lists", async () => {
    const user = await setupUser();
    // Tall enough for every row to stand on one page.
    setViewport({ width: 1024, height: 1400 });
    const seen: string[] = [];
    try {
      renderAt("/sessions", everyState);
      const tabs = await screen.findByRole("tablist", { name: "상태로 보기" });
      // The last is the hidden conversations' own screen.
      for (const tab of within(tabs).getAllByRole("tab").slice(1, -1)) {
        await user.click(tab);
        await waitFor(() => {
          const titles = listedTitles();
          expect(tab.querySelector("[data-slot=item-count]")?.textContent).toBe(
            String(titles.length),
          );
        });
        for (const title of listedTitles()) seen.push(title ?? "");
      }
    } finally {
      setViewport({ width: 1024, height: 768 });
    }
    expect(seen.sort()).toEqual(
      EVERY_STATE.map((one) => one.title ?? "").sort(),
    );
  });

  test.each([
    ["cut_off", "쉬는 중", "상태 cut_off"],
    ["failed", "확인 필요", "상태 needs_look"],
    ["stopped", "전체", "상태 stopped"],
  ])(
    "an old link to the %s tab opens %s, where its sessions are",
    async (status, tab, title) => {
      renderAt(`/sessions?status=${status}`, everyState);
      await screen.findByRole("link", { name: opener(title) });
      expect(
        screen
          .getByRole("tab", { name: new RegExp(`^${tab}`) })
          .getAttribute("aria-selected"),
      ).toBe("true");
    },
  );

  test("picking an agent filters the list and the tab counts alike", async () => {
    const user = await setupUser();
    const picked = "0a000000-0000-4000-8000-0000000000a7";
    const { api, history } = renderAt("/sessions?status=needs_look", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/agents": () =>
        json(200, {
          items: [agentListItem({ id: picked, name: "리뷰 도우미" })],
          next_cursor: null,
        }),
      "GET /v1/sessions": sessionList([summary(SESSION_ID)]),
      "GET /v1/sessions/counts": () => json(200, sessionCounts(1)),
    });
    const select = await screen.findByRole("combobox", { name: "에이전트" });
    await within(select).findByRole("option", { name: "리뷰 도우미" });
    await user.selectOptions(select, picked);
    await waitFor(() =>
      expect(history.location.search).toBe(
        `?status=needs_look&agent_id=${picked}`,
      ),
    );
    await waitFor(() => {
      const last = (path: string) =>
        api.calls.filter((call) => call.path === path).at(-1)?.search;
      expect(last("/v1/sessions")).toBe(
        `?state=needs_look&agent_id=${picked}&limit=50`,
      );
      expect(last("/v1/sessions/counts")).toBe(`?agent_id=${picked}&by=state`);
    });
    await user.selectOptions(select, "all");
    await waitFor(() =>
      expect(history.location.search).toBe("?status=needs_look"),
    );
  });

  test("an agent the viewer cannot see is not named, and can be let go of", async () => {
    const hidden = "0a000000-0000-4000-8000-0000000000a8";
    renderAt(`/sessions?agent_id=${hidden}`, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      "GET /v1/sessions": sessionList([]),
      "GET /v1/sessions/counts": () => json(200, sessionCounts(0)),
    });
    const select = (await screen.findByRole("combobox", {
      name: "에이전트",
    })) as HTMLSelectElement;
    await waitFor(() =>
      expect(select.selectedOptions[0]?.textContent).toBe(
        "볼 수 없는 에이전트",
      ),
    );
    expect(screen.getByRole("button", { name: "필터 지우기" })).toBeTruthy();
  });

  test("an agent's sessions whose requester left keep to it across the other filters, and end with its pick", async () => {
    const user = await setupUser();
    const agent = "0a000000-0000-4000-8000-0000000000a9";
    const { api, history } = renderAt(`/sessions?agent_id=${agent}&left=1`, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/agents": () =>
        json(200, {
          items: [agentListItem({ id: agent, name: "리뷰 도우미" })],
          next_cursor: null,
        }),
      "GET /v1/sessions": sessionList([summary(SESSION_ID)]),
      "GET /v1/sessions/counts": () => json(200, sessionCounts(1)),
    });
    const said = "요청자가 나간 열린 세션만 보는 중입니다.";
    const last = (path: string) =>
      api.calls.filter((call) => call.path === path).at(-1)?.search;
    await screen.findByText(said);
    await user.click(screen.getByRole("tab", { name: /^확인 필요/ }));
    await waitFor(() => {
      expect(last("/v1/sessions")).toBe(
        `?state=needs_look&agent_id=${agent}&requester_departed=true&limit=50`,
      );
      expect(last("/v1/sessions/counts")).toBe(
        `?agent_id=${agent}&requester_departed=true&by=state`,
      );
    });
    expect(history.location.search).toBe(
      `?status=needs_look&agent_id=${agent}&left=1`,
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "에이전트" }),
      "all",
    );
    await waitFor(() =>
      expect(history.location.search).toBe("?status=needs_look"),
    );
    await waitFor(() => expect(screen.queryByText(said)).toBeNull());
  });

  test("a row whose idle session a lost lease cut off says so, and only while idle", async () => {
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionList([
        summary(OTHER_ID, { status: "idle", last_turn_cut_off: true }),
        // Running again on its next input: the flag no longer shows.
        summary(SESSION_ID, { status: "running", last_turn_cut_off: true }),
      ]),
    });
    const cutOff = await screen.findByRole("link", { name: opener(OTHER_ID) });
    const row = (link: HTMLElement) =>
      link.closest<HTMLElement>("[data-slot=session-admin-row]");
    expect(row(cutOff)?.textContent).toContain("상태: 끊김");
    const running = screen.getByRole("link", { name: opener(SESSION_ID) });
    expect(row(running)?.textContent).not.toContain("끊김");
    expect(row(running)?.textContent).toContain("진행 중");
  });

  test("an unknown status in the address opens every session", async () => {
    renderAt("/sessions?status=bogus", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionList([summary(SESSION_ID)]),
    });
    const tab = await screen.findByRole("tab", { name: "전체" });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    await screen.findByRole("link", { name: opener(SESSION_ID) });
  });

  test("offers no new session button, which the web cannot start yet", async () => {
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
    });
    await screen.findByText("아직 세션이 없습니다.");
    expect(screen.queryByRole("button", { name: "새 세션" })).toBeNull();
    expect(
      screen.queryByText(
        "웹에서는 아직 세션을 시작할 수 없습니다. API로 시작하세요.",
      ),
    ).toBeNull();
  });

  test("the counts are read once per relation and search, not per tab", async () => {
    const user = await setupUser();
    const { api } = renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionList([summary(SESSION_ID)]),
    });
    await screen.findByRole("link", { name: opener(SESSION_ID) });
    const counts = () =>
      api.calls.filter((call) => call.path === "/v1/sessions/counts");
    await waitFor(() => expect(counts()).toHaveLength(1));
    for (const tab of ["확인 필요", "쉬는 중·멈춤", "종료됨", "전체"]) {
      await user.click(screen.getByRole("tab", { name: tab }));
    }
    await screen.findByRole("link", { name: opener(SESSION_ID) });
    expect(counts()).toHaveLength(1);
    // The other relations are not read ahead: only the one picked is.
    await pickRelation(user, "공유받음");
    await waitFor(() => expect(counts()).toHaveLength(2));
    expect(counts().map((call) => call.search)).toEqual([
      "?by=state",
      "?relation=shared&by=state",
    ]);
  });

  test("a relation picked reads the tab counts and the search for that relation", async () => {
    const user = await setupUser();
    const { api, history } = renderAt("/sessions?status=needs_look", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionList([summary(SESSION_ID)]),
      "GET /v1/sessions/counts": (request) =>
        json(
          200,
          sessionCounts({
            running: 1,
            needs_look: new URL(request.url).searchParams.get("relation")
              ? 4
              : 9,
          }),
        ),
    });
    await screen.findByRole("link", { name: opener(SESSION_ID) });
    await user.type(
      screen.getByRole("searchbox", { name: "제목, ID, PR로 찾기" }),
      "deploy",
    );
    await pickRelation(user, "내가 시작한 것");
    await waitFor(() =>
      expect(
        api.calls.some(
          (call) =>
            call.path === "/v1/sessions/counts" &&
            call.search.startsWith("?relation=started&q=deploy&"),
        ),
      ).toBe(true),
    );
    // The status tab and the search stay while the relation changes.
    expect(history.location.search).toBe("?status=needs_look&relation=started");
    expect(
      (await screen.findByRole("tab", { name: /^확인 필요/ })).getAttribute(
        "aria-selected",
      ),
    ).toBe("true");
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /^확인 필요/ }).textContent).toBe(
        "확인 필요 4",
      ),
    );
    await pickRelation(user, "볼 수 있는 모든 것");
    await waitFor(() =>
      expect(history.location.search).toBe("?status=needs_look"),
    );
  });

  test("no summary line sits over the list: the status tabs carry the counts", async () => {
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/sessions": sessionList([summary(SESSION_ID)]),
      "GET /v1/sessions/counts": () => json(200, sessionCounts(9)),
    });
    const tabs = await screen.findByRole("tablist", { name: "상태로 보기" });
    await waitFor(() =>
      expect(within(tabs).getAllByRole("tab")[0]?.textContent).toBe("전체 9"),
    );
    expect(screen.queryByRole("list", { name: "세션 요약" })).toBeNull();
    expect(document.body.textContent).not.toContain("예상 비용");
  });

  test("withSessionsFilter keeps the other filter, clears with null and drops the page", () => {
    expect(
      withSessionsFilter(
        { status: "needs_look", relation: "shared" },
        {
          relation: null,
        },
      ),
    ).toEqual({ status: "needs_look" });
    expect(
      withSessionsFilter({ relation: "started" }, { status: "running" }),
    ).toEqual({
      status: "running",
      relation: "started",
    });
    const paged = { status: "idle", from: 21 } as SessionsSearch;
    expect(withSessionsFilter(paged, {})).toEqual({ status: "idle" });
  });

  test("a member reaches it from beside the title of their own sessions", async () => {
    renderAt(
      "/my-sessions",
      {
        "GET /v1/auth/me": () => json(200, memberMe()),
        "GET /v1/assigned-agents": () =>
          json(200, { items: [], next_cursor: null }),
      },
      "en",
    );
    const link = await within(await screen.findByRole("main")).findByRole(
      "link",
      { name: "All sessions" },
    );
    expect(link.getAttribute("href")).toBe("/sessions");
  });
});

describe("session detail", () => {
  test("a preview session says so beside its status", async () => {
    renderAt(`/sessions/${SESSION_ID}`, detailWith({ preview: true }));
    const heading = await screen.findByRole("heading", { level: 1 });
    await waitFor(() =>
      expect(
        heading.querySelector('[data-slot="badge"]')?.textContent ??
          heading.parentElement?.querySelector('[data-slot="badge"]')
            ?.textContent,
      ).toBe("미리보기"),
    );
  });

  for (const [checkpoint_pending_reason, admission_state, words] of [
    [
      "workspace_too_large",
      "active",
      "작업 공간이 저장 지점의 크기 상한을 넘어 저장하지 못했습니다. 계속 저장하지 못하면 작업을 멈추고, 저장하지 못한 변경은 사라집니다. 큰 파일을 지우거나 작업 공간 밖으로 옮기면 풀립니다. 커밋은 256 MiB까지만 저장되므로, 큰 파일을 커밋했다면 그 커밋도 되돌려야 합니다.",
    ],
    [
      "publish_failed",
      "active",
      "작업 공간의 저장 지점을 남기지 못했습니다. 계속 저장하지 못하면 작업을 멈추고, 저장하지 못한 변경은 사라집니다. 저장하지 못한 까닭은 확인하지 못했습니다. 계속 이러면 Werft를 운영하는 분에게 알려 주세요.",
    ],
    // Paused, the worker is gone: nothing is held.
    ["workspace_too_large", "paused", null],
  ] as const) {
    test(`a ${admission_state} session with checkpoint_pending_reason ${checkpoint_pending_reason} ${words === null ? "says nothing of a held slot" : "says it keeps its slot"}`, async () => {
      renderAt(
        `/sessions/${SESSION_ID}`,
        detailWith({
          admission_state,
          durability: { ...detail.durability, checkpoint_pending_reason },
        }),
      );
      await screen.findByRole("heading", { level: 1 });
      if (words === null) {
        await waitFor(() =>
          expect(
            document.querySelector('[data-slot="session-checkpoint-held"]'),
          ).toBeNull(),
        );
      } else {
        expect(await screen.findByText(words)).toBeTruthy();
      }
    });
  }

  const heldFor = async (checkpoint_pending_cause: unknown, locale?: "en") => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      detailWith({
        durability: {
          ...detail.durability,
          checkpoint_pending_reason: "publish_failed",
          checkpoint_pending_cause: checkpoint_pending_cause as never,
        },
      }),
      ...(locale === undefined ? [] : [locale]),
    );
    const held = await waitFor(() => {
      const found = document.querySelector(
        '[data-slot="session-checkpoint-held"]',
      );
      if (found === null) throw new Error("no notice");
      return found.textContent ?? "";
    });
    cleanup();
    return held;
  };

  test.each([
    [
      { kind: "submodule_changed", path: "vendor/lib" },
      "submodule vendor/lib 안에 커밋하지 않은 변경이 있습니다. 그 변경을 submodule의 원격 저장소에 올리거나 되돌려 달라고 에이전트에게 말하세요.",
    ],
    [
      { kind: "submodule_unpushed", path: "vendor/lib" },
      "submodule vendor/lib에 원격에 없는 커밋이나 stash가 있습니다.",
    ],
    [
      { kind: "submodule_remote_silent", path: null },
      "submodule 하나의 원격이 답하지 않아서, 안의 커밋이 원격에도 있는지 확인하지 못했습니다.",
    ],
    [
      { kind: "a_later_kind", path: "a.txt" },
      "저장하지 못한 까닭은 확인하지 못했습니다.",
    ],
  ])("a session whose saves fail for %p says so", async (cause, words) => {
    const held = await heldFor(cause);
    expect(held).toStartWith("작업 공간의 저장 지점을 남기지 못했습니다.");
    expect(held).toContain(words);
  });

  test("each cause has words of its own", async () => {
    const said = new Set<string>();
    for (const kind of SAVE_BLOCK_KINDS) {
      const held = await heldFor({ kind, path: "vendor/lib" }, "en");
      expect(held).not.toMatch(/[{}]|session\./);
      said.add(held);
    }
    expect(said.size).toBe(SAVE_BLOCK_KINDS.length);
  });

  test("the held-checkpoint notice stands once, in the checkpoints section above its heading", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailWith({
        durability: {
          ...detail.durability,
          checkpoint_pending_reason: "publish_failed",
        },
      }),
      [`GET /v1/sessions/${SESSION_ID}/checkpoints?limit=10`]: () =>
        json(200, {
          session_id: SESSION_ID,
          current_revision: 1,
          items: [
            {
              revision: 1,
              parent_revision: null,
              turn_id: "1",
              attempt_id: "a1",
              committed_at: "2026-12-19T02:00:00.000Z",
              model: null,
              current: true,
              retired: false,
              collected: false,
              changes: null,
            },
          ],
          next_cursor: null,
        }),
    });
    await screen.findByRole("heading", { level: 1 });
    const section = await waitFor(() => {
      const found = document.querySelector('[data-slot="session-checkpoints"]');
      expect(found).not.toBeNull();
      return found as Element;
    });
    const notices = document.querySelectorAll(
      '[data-slot="session-checkpoint-held"]',
    );
    expect(notices.length).toBe(1);
    const notice = notices[0] as Element;
    expect(section.contains(notice)).toBe(true);
    const heading = section.querySelector("h2") as Element;
    expect(
      notice.compareDocumentPosition(heading) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("a budget account's refusal says whose limit it is", async () => {
    const refused = {
      ...detail,
      attention: {
        code: "BUDGET_EXCEEDED",
        reason: "The requester's monthly budget account refused a model call",
        budget_owner: "user",
      },
    };
    const account =
      "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일(UTC)에 풀리며, 그 전에는 워크스페이스 오너가 한도를 올리면 풀립니다.";
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, refused),
      [`GET /v1/sessions/${SESSION_ID}/usage`]: () =>
        json(200, { ...usage, budget_exceeded: false }),
    });
    expect(await screen.findByText(account)).toBeTruthy();
    expect(
      screen.queryByText("한도에 도달해 새 턴을 시작하지 않습니다."),
    ).toBeNull();
  });

  for (const [budget_owner, locale, words] of [
    [
      "agent",
      "ko",
      "에이전트의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일(UTC)에 풀리며, 그 전에는 워크스페이스 오너가 한도를 올리면 풀립니다.",
    ],
    [
      "agent",
      "en",
      "The agent's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace owner raises the limit.",
    ],
    [
      "agent",
      "ja",
      "エージェントの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースオーナーに上限を上げてもらってください。",
    ],
    [
      "team",
      "ko",
      "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일(UTC)에 풀리며, 그 전에는 워크스페이스 오너가 한도를 올리면 풀립니다.",
    ],
    [
      "team",
      "en",
      "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace owner raises the limit.",
    ],
    [
      "team",
      "ja",
      "エージェントのチームの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースオーナーに上限を上げてもらってください。",
    ],
    [
      "user",
      "en",
      "The requester's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace owner raises the limit.",
    ],
    [
      "user",
      "ja",
      "依頼した人の今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースオーナーに上限を上げてもらってください。",
    ],
  ] as const) {
    test(`a ${budget_owner} budget account's refusal names that account (${locale})`, async () => {
      const refused = {
        ...detail,
        attention: {
          code: "BUDGET_EXCEEDED",
          reason: "refused",
          budget_owner,
        },
      };
      renderAt(
        `/sessions/${SESSION_ID}`,
        {
          ...detailRoutes,
          [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, refused),
          [`GET /v1/sessions/${SESSION_ID}/usage`]: () =>
            json(200, { ...usage, budget_exceeded: false }),
        },
        locale,
      );
      expect(await screen.findByText(words)).toBeTruthy();
    });
  }

  // The console only warns of a response its contract does not know, so a
  // newer api's owner reaches the screen as it is.
  for (const budget_owner of ["workspace", "toString"]) {
    test(`a budget owner this web does not know (${budget_owner}) keeps the session on screen`, async () => {
      const refused = {
        ...detail,
        attention: {
          code: "BUDGET_EXCEEDED",
          reason: "refused",
          budget_owner,
        },
      };
      renderAt(
        `/sessions/${SESSION_ID}`,
        {
          ...detailRoutes,
          [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, refused),
          [`GET /v1/sessions/${SESSION_ID}/usage`]: () =>
            json(200, { ...usage, budget_exceeded: false }),
        },
        "ko",
        "warn",
      );
      const heading = await screen.findByRole("heading", { level: 1 });
      expect(heading.textContent).not.toBe("");
      expect(screen.queryByText(/이번 달 예산 한도에 닿아/)).toBeNull();
    });
  }

  test("a budget account's refusal names the budget time zone its month lifts in, in each language; UTC keeps the UTC words", async () => {
    const refusedIn = (budget_time_zone: string, budget_owner = "team") => ({
      ...detail,
      attention: {
        code: "BUDGET_EXCEEDED",
        reason: "The agent team's monthly budget account refused a model call",
        budget_owner,
        budget_time_zone,
      },
    });
    const routesIn = (zone: string, owner?: string) => ({
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () =>
        json(200, refusedIn(zone, owner)),
      [`GET /v1/sessions/${SESSION_ID}/usage`]: () =>
        json(200, { ...usage, budget_exceeded: false }),
    });
    for (const [locale, words] of [
      [
        "ko",
        "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일(Asia/Seoul)에 풀리며, 그 전에는 워크스페이스 오너가 한도를 올리면 풀립니다.",
      ],
      [
        "en",
        "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (Asia/Seoul), or sooner when a workspace owner raises the limit.",
      ],
      [
        "ja",
        "エージェントのチームの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（Asia/Seoul）に解除されます。それより前に使うには、ワークスペースオーナーに上限を上げてもらってください。",
      ],
    ] as const) {
      renderAt(`/sessions/${SESSION_ID}`, routesIn("Asia/Seoul"), locale);
      expect(await screen.findByText(words), locale).toBeTruthy();
      cleanup();
    }
    renderAt(`/sessions/${SESSION_ID}`, routesIn("UTC"));
    expect(
      await screen.findByText(
        "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일(UTC)에 풀리며, 그 전에는 워크스페이스 오너가 한도를 올리면 풀립니다.",
      ),
    ).toBeTruthy();
    cleanup();
    renderAt(`/sessions/${SESSION_ID}`, routesIn("Asia/Seoul", "agent"));
    expect(
      await screen.findByText(
        "에이전트의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일(Asia/Seoul)에 풀리며, 그 전에는 워크스페이스 오너가 한도를 올리면 풀립니다.",
      ),
    ).toBeTruthy();
  });

  test("a budget account's refusal kept with the day it lifts on names that day, in each language, UTC too", async () => {
    const routes = {
      ...detailWith({
        attention: {
          code: "BUDGET_EXCEEDED",
          reason: "The requester's monthly budget account refused a model call",
          budget_owner: "user",
          budget_time_zone: "UTC",
          budget_lifts_on: "2027-02-01",
        },
      }),
      [`GET /v1/sessions/${SESSION_ID}/usage`]: () =>
        json(200, { ...usage, budget_exceeded: false }),
    };
    for (const [locale, words] of [
      [
        "ko",
        "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 2027-02-01(UTC)에 풀리며, 그 전에는 워크스페이스 오너가 한도를 올리면 풀립니다.",
      ],
      [
        "en",
        "The requester's monthly budget limit was reached, so the model could not be called. It lifts on 2027-02-01 (UTC), or sooner when a workspace owner raises the limit.",
      ],
      [
        "ja",
        "依頼した人の今月の予算上限に達したため、モデルを呼び出せませんでした。2027-02-01（UTC）に解除されます。それより前に使うには、ワークスペースオーナーに上限を上げてもらってください。",
      ],
    ] as const) {
      renderAt(`/sessions/${SESSION_ID}`, routes, locale);
      expect(await screen.findByText(words), locale).toBeTruthy();
      cleanup();
    }
  });

  test("an agent's own budget account refusal kept with the day it lifts on names that day and its zone, in each language", async () => {
    const routes = {
      ...detailWith({
        attention: {
          code: "BUDGET_EXCEEDED",
          reason: "The agent's monthly budget account refused a model call",
          budget_owner: "agent",
          budget_time_zone: "Asia/Seoul",
          budget_lifts_on: "2027-02-01",
        },
      }),
      [`GET /v1/sessions/${SESSION_ID}/usage`]: () =>
        json(200, { ...usage, budget_exceeded: false }),
    };
    for (const [locale, words] of [
      [
        "ko",
        "에이전트의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 2027-02-01(Asia/Seoul)에 풀리며, 그 전에는 워크스페이스 오너가 한도를 올리면 풀립니다.",
      ],
      [
        "en",
        "The agent's monthly budget limit was reached, so the model could not be called. It lifts on 2027-02-01 (Asia/Seoul), or sooner when a workspace owner raises the limit.",
      ],
      [
        "ja",
        "エージェントの今月の予算上限に達したため、モデルを呼び出せませんでした。2027-02-01（Asia/Seoul）に解除されます。それより前に使うには、ワークスペースオーナーに上限を上げてもらってください。",
      ],
    ] as const) {
      renderAt(`/sessions/${SESSION_ID}`, routes, locale);
      expect(await screen.findByText(words), locale).toBeTruthy();
      cleanup();
    }
  });

  test("a refusal only the call's reserve made tells the amounts it was given, with a link to the agent's budget; with none it tells a member whom to ask", async () => {
    const memberWords = (when = "다음 달 1일(UTC)") =>
      `이 에이전트의 이번 달 예산이 조금 남아 있지만 한 번 부르기에는 모자라 모델을 부르지 않았습니다. ${when}에 풀리고, 그 전에는 워크스페이스 오너가 월 예산을 올리면 풀립니다.`;
    const AMOUNTS = {
      budget_short: true,
      budget_reserve_cost_usd: "2.867200",
      budget_left_usd: "0.994000",
    };
    for (const [viewer, amounts, words, link] of [
      [
        me(),
        AMOUNTS,
        "이번 달 예산에서 쓴 금액과 진행 중인 호출이 잡아 둔 금액을 빼면 $0.99 남았습니다. 이번 호출의 최대 예상 비용($2.87)이 그보다 커서 모델을 부르지 않았습니다. 이 에이전트의 월 예산을 올리면 이어서 쓸 수 있습니다.",
        "예산 바꾸기",
      ],
      // The agent's own manager reads the budget and may not set it.
      [
        memberMe(),
        AMOUNTS,
        "이번 달 예산에서 쓴 금액과 진행 중인 호출이 잡아 둔 금액을 빼면 $0.99 남았습니다. 이번 호출의 최대 예상 비용($2.87)이 그보다 커서 모델을 부르지 않았습니다. 워크스페이스 오너에게 월 예산을 올려 달라고 하세요.",
        "예산 보기",
      ],
      [memberMe(), { budget_short: true }, memberWords(), null],
      [
        memberMe(),
        { budget_short: true, budget_time_zone: "Asia/Seoul" },
        memberWords("다음 달 1일(Asia/Seoul)"),
        null,
      ],
      [
        memberMe(),
        {
          budget_short: true,
          budget_time_zone: "UTC",
          budget_lifts_on: "2027-02-01",
        },
        memberWords("2027-02-01(UTC)"),
        null,
      ],
      // An older refusal, or an older API: the cost alone.
      [
        memberMe(),
        { budget_reserve_cost_usd: "2.867200" },
        memberWords(),
        "예산 보기",
      ],
      // Held by other work: the budget needs no change, so no link to it.
      [
        me(),
        { ...AMOUNTS, budget_held: true },
        "이 에이전트가 하고 있는 다른 일이 이번 달 남은 예산을 잡아 두고 있어 모델을 부르지 못했습니다. 그 일이 끝난 뒤 다시 시도하세요.",
        null,
      ],
    ] as const) {
      const refused = {
        ...detail,
        agent: { id: OTHER_ID, name: "코드 리뷰" },
        attention: {
          code: "BUDGET_EXCEEDED",
          reason: "The agent's monthly budget account refused a model call",
          budget_owner: "agent",
          ...amounts,
        },
      };
      renderAt(`/sessions/${SESSION_ID}`, {
        ...detailRoutes,
        "GET /v1/auth/me": () => json(200, viewer),
        [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, refused),
        [`GET /v1/sessions/${SESSION_ID}/usage`]: () =>
          json(200, { ...usage, budget_exceeded: false }),
      });
      const box = (await screen.findByText(words, { exact: false })).closest(
        "output",
      );
      expect(box?.textContent).toBe(link ? `${words} ${link}` : words);
      expect(box?.querySelector("a")?.getAttribute("href") ?? null).toBe(
        link ? `/agents/${OTHER_ID}?tab=budget` : null,
      );
      expect(screen.queryByText(/이번 달 예산 한도/) === null).toBe(true);
      cleanup();
    }
  });

  test("a session past its own limit says that alone, with no link to the agent's budget, though a call was refused for too little of it", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () =>
        json(200, {
          ...detail,
          agent: { id: OTHER_ID, name: "코드 리뷰" },
          attention: {
            code: "BUDGET_EXCEEDED",
            reason: "The agent's monthly budget account refused a model call",
            budget_owner: "agent",
            budget_short: true,
            budget_reserve_cost_usd: "2.867200",
          },
        }),
      [`GET /v1/sessions/${SESSION_ID}/usage`]: () =>
        json(200, { ...usage, budget_exceeded: true }),
    });
    const words = "한도에 도달해 새 턴을 시작하지 않습니다.";
    const box = (await screen.findByText(words, { exact: false })).closest(
      "output",
    );
    expect(box?.textContent).toBe(words);
  });

  for (const [session_limit, words] of [
    [
      "unknown_price_tokens",
      "비용을 셀 수 없어 모델을 부르지 않았습니다. 요청한 모델에 이 호출에 맞는 단가가 없거나, 이 세션의 앞선 호출 중 비용을 셀 수 없는 호출이 있었기 때문입니다(앞선 호출 때문이면 이 세션에서는 모델을 더 부르지 않습니다). 단가를 아는 모델로 새 세션을 시작하세요. 과금하지 않는 자체 호스팅 모델이면 워크스페이스 오너가 워크스페이스 설정 > 기본 > AI 모델에서 사설망 주소로 연결을 추가해 쓸 수 있습니다. 사설망 연결에서 단가표에 없는 모델은 0원으로 셉니다.",
    ],
    [
      "spend",
      "이번 호출의 예상 사용량을 더하면 이 세션의 비용 또는 토큰 한도를 넘어 모델을 부르지 못했습니다. 오너가 세션 규칙의 '세션당 최대 비용'이나 '세션당 최대 토큰'을 올리면 풀립니다.",
    ],
  ] as const) {
    test(`a call the session's ${session_limit} refusal stopped at its open says why, and what lifts it`, async () => {
      const refused = {
        ...detail,
        attention: {
          code: "BUDGET_EXCEEDED",
          reason: "refused at its open",
          session_limit,
        },
      };
      renderAt(`/sessions/${SESSION_ID}`, {
        ...detailRoutes,
        [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, refused),
        [`GET /v1/sessions/${SESSION_ID}/usage`]: () =>
          json(200, { ...usage, budget_exceeded: false }),
      });
      expect(await screen.findByText(words)).toBeTruthy();
      expect(screen.queryByText(/이번 달 예산 한도/)).toBeNull();
    });
  }

  test("a session over its own limit keeps its words over an account's refusal", async () => {
    const refused = {
      ...detail,
      attention: {
        code: "BUDGET_EXCEEDED",
        reason: "The requester's monthly budget account refused a model call",
        budget_owner: "user",
      },
    };
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, refused),
    });
    expect(
      await screen.findByText("한도에 도달해 새 턴을 시작하지 않습니다."),
    ).toBeTruthy();
    expect(screen.queryByText(/이번 달 예산 한도/)).toBeNull();
  });

  test("a session that is not a preview has no preview mark", async () => {
    renderAt(`/sessions/${SESSION_ID}`, detailRoutes);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByText("미리보기")).toBeNull();
  });

  test("a tab whose stream was put to rest says so quietly, and catches up once it is seen", async () => {
    let visibility: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    const tab = (next: DocumentVisibilityState) => {
      visibility = next;
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
    };
    try {
      renderAt(`/sessions/${SESSION_ID}`, detailRoutes);
      await waitFor(() => expect(stream.requests).toHaveLength(1));
      await act(async () => stream.open());
      act(() =>
        stream.emit("ev_1", "assistant", {
          type: "assistant",
          text: "Before the rest",
        }),
      );
      expect(await screen.findByText("Before the rest")).toBeTruthy();

      tab("hidden");
      act(() => stream.rest());
      const mark = await screen.findByText("실시간 쉬는 중");
      expect(mark.getAttribute("role")).toBe("status");
      const note = document.getElementById(
        mark.getAttribute("aria-describedby") ?? "",
      );
      expect(note?.textContent).toBe(
        "열린 탭이 많아, 한동안 새 소식이 없던 이 탭의 실시간 연결을 쉬고 있습니다. 이어 받기를 누르거나 이 탭에 입력하면 다시 이어집니다.",
      );
      // Nothing raised: the conversation stays as it was.
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("button", { name: "다시 연결" })).toBeNull();
      expect(screen.queryByText("이벤트 연결이 끊겼습니다.")).toBeNull();
      expect(screen.getByText("Before the rest")).toBeTruthy();
      // Hidden still, whatever the page says meanwhile: only coming into
      // view wakes a hidden tab.
      tab("hidden");
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await letPass(50);
      expect(stream.requests).toHaveLength(1);

      tab("visible");
      expect(await screen.findByText("이어 받는 중")).toBeTruthy();
      expect(screen.queryByText("실시간 쉬는 중")).toBeNull();
      await waitFor(() => expect(stream.requests).toHaveLength(2));
      expect(stream.requests[1]?.headers.get("last-event-id")).toBe("ev_1");
      await act(async () => stream.open());
      act(() =>
        stream.emit("ev_2", "assistant", {
          type: "assistant",
          text: "While it rested",
        }),
      );
      expect(await screen.findByText("While it rested")).toBeTruthy();
      await waitFor(() =>
        expect(screen.queryByText("이어 받는 중")).toBeNull(),
      );
      expect(screen.getAllByText("Before the rest")).toHaveLength(1);
    } finally {
      visibility = "visible";
    }
  });

  describe("a tab in view whose stream was put to rest", () => {
    // Rested while in view, as when the person's tabs sit in other windows.
    async function restedInView() {
      const view = renderAt(`/sessions/${SESSION_ID}`, detailRoutes);
      await waitFor(() => expect(stream.requests).toHaveLength(1));
      await act(async () => stream.open());
      act(() =>
        stream.emit("ev_1", "assistant", {
          type: "assistant",
          text: "Before the rest",
        }),
      );
      expect(await screen.findByText("Before the rest")).toBeTruthy();
      act(() => stream.rest());
      await screen.findByText("실시간 쉬는 중");
      return view;
    }
    const caughtUp = async () => {
      await waitFor(() => expect(stream.requests).toHaveLength(2));
      expect(stream.requests[1]?.headers.get("last-event-id")).toBe("ev_1");
      await act(async () => stream.open());
      await waitFor(() =>
        expect(screen.queryByText("이어 받는 중")).toBeNull(),
      );
      expect(screen.queryByText("실시간 쉬는 중")).toBeNull();
    };

    test("stays resting by itself, and the button catches it up", async () => {
      await restedInView();
      await letPass(50);
      expect(stream.requests).toHaveLength(1);
      const user = await setupUser();
      await user.click(screen.getByRole("button", { name: "이어 받기" }));
      await caughtUp();
      expect(screen.queryByRole("button", { name: "이어 받기" })).toBeNull();
    });

    test("its window gaining focus catches it up", async () => {
      await restedInView();
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await caughtUp();
    });

    test("typing in it catches it up", async () => {
      await restedInView();
      fireEvent.input(screen.getByRole("textbox", { name: "다음 지시" }), {
        target: { value: "n" },
      });
      await caughtUp();
    });

    test("sending from it catches it up", async () => {
      await restedInView();
      const field = screen.getByRole("textbox", { name: "다음 지시" });
      const form = field.closest("form");
      if (!form) throw new Error("the composer has no form");
      fireEvent.submit(form);
      await caughtUp();
    });
  });

  test("a failed turn is one centred line, said once", async () => {
    renderAt(`/sessions/${SESSION_ID}`, detailRoutes);
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    act(() =>
      stream.emit("ev_9", "error", {
        message: "스테이징 클러스터에 닿지 못했습니다",
        code: "X",
      }),
    );
    const line = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        "[data-slot=session-turn-failed]",
      );
      if (!found) throw new Error("no failed line yet");
      return found;
    });
    expect(line.textContent).toMatch(
      /^턴이 실패했습니다 · 스테이징 클러스터에 닿지 못했습니다 · \d\d:\d\d$/,
    );
    expect(line.className).toContain("text-center");
    expect(
      line.querySelector("[data-slot=status-dot]")?.getAttribute("data-status"),
    ).toBe("failed");
    // Not as the agent's words too, nor anywhere else on the page.
    expect(line.closest("[data-slot='chat-message']")).toBeNull();
    expect(
      document.body.textContent?.split("스테이징 클러스터에 닿지 못했습니다"),
    ).toHaveLength(2);
  });

  test("a finished session ends with a centred finished line", async () => {
    const ended = "2026-12-15T14:20:00.000Z";
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailWith({
        status: "stopped",
        admission_state: "closed",
        attention: null,
        last_event_at: ended,
      }),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
    });
    const line = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        "[data-slot=session-finished]",
      );
      if (!found) throw new Error("no finished line yet");
      return found;
    });
    expect(line.textContent).toMatch(/^세션 종료 · .+$/);
    expect(line.className).toContain("text-center");
    expect(line.querySelector("time")?.getAttribute("dateTime")).toBe(ended);
    // The last line of the conversation.
    const list = screen.getByRole("list", { name: "이벤트" });
    expect(list.lastElementChild?.contains(line)).toBe(true);
    // The head says one word, not stopped and closed.
    const head = screen.getByRole("heading", { level: 1 }).closest("header");
    expect(head?.textContent).toContain("상태: 종료됨");
    expect(head?.textContent).not.toContain("멈춤");
  });

  test("an open session has no finished line", async () => {
    renderAt(`/sessions/${SESSION_ID}`, detailRoutes);
    await screen.findAllByText("답변 대기");
    expect(document.querySelector("[data-slot=session-finished]")).toBeNull();
  });

  test("the details tab shows the short id and copies the whole one", async () => {
    const user = await setupUser();
    renderAt(`/sessions/${SESSION_ID}?tab=info`, detailRoutes);
    const info = await sessionInfo();
    expect(info.textContent).not.toContain(SESSION_ID);
    await user.click(
      within(info).getByRole("button", { name: "세션 ID 복사" }),
    );
    await within(info).findByText("세션 ID를 복사했습니다.");
    expect(await navigator.clipboard.readText()).toBe(SESSION_ID);
  });

  test("shows status, cost, pending requests and streamed events", async () => {
    renderAt(`/sessions/${SESSION_ID}`, detailRoutes);

    expect((await screen.findAllByText("답변 대기")).length).toBeGreaterThan(0);
    // Why no new turn starts sits above the composer it holds back.
    expect(
      await screen.findByText("한도에 도달해 새 턴을 시작하지 않습니다."),
    ).toBeTruthy();
    const progress = await sessionProgress();
    // The amount alone, named for a screen reader; the tokens are the
    // details tab's.
    await waitFor(() => expect(progress.textContent).toContain("비용: <$0.01"));
    expect(progress.textContent).not.toContain("토큰");
    expect((await sessionInfo()).textContent).toContain("비용<$0.01");
    expect((await sessionInfo()).textContent).toContain("토큰1,234");
    expect(
      await screen.findByRole("article", { name: "Bash 도구 사용" }),
    ).toBeTruthy();

    await waitFor(() => expect(stream.requests).toHaveLength(1));
    expect(stream.requests[0]?.headers.get("last-event-id")).toBeNull();
    expect(stream.requests[0]?.headers.get("x-requested-with")).toBe(
      "werft-web",
    );

    await act(async () => stream.open());
    act(() => {
      stream.emit("ev_1", "status", { phase: "running" });
      stream.emit("ev_2", "assistant", {
        type: "assistant",
        text: "Listing files",
      });
      stream.emit("ev_3", "tool_use", {
        type: "assistant",
        tool_call: { id: "tu_0", name: "Bash", input: {} },
      });
      // A resumed stream replays from Last-Event-ID; a frame seen once is
      // not drawn twice.
      stream.emit("ev_2", "assistant", {
        type: "assistant",
        text: "Listing files",
      });
    });
    expect(await screen.findByText("Listing files")).toBeTruthy();
    expect(screen.getAllByText("Listing files")).toHaveLength(1);
    // The agent's reply is its message; the call is one folded line.
    const reply = screen
      .getByText("Listing files")
      .closest("[data-slot='chat-message']");
    expect(reply?.getAttribute("data-side")).toBe("other");
    // The run of calls folds to one plain line; the list holds the names.
    const calls = screen
      .getByText("도구 호출 1")
      .closest("[data-slot='chat-tool-group']");
    expect(calls?.textContent).toContain("Bash");
    expect(screen.queryByText("tool_use")).toBeNull();
    // The list itself is not live.
    const list = screen.getByRole("list", { name: "이벤트" });
    expect(list.getAttribute("aria-live")).toBeNull();

    // Engine bookkeeping is not part of the conversation.
    act(() =>
      stream.emit("ev_5", "system", {
        type: "system",
        engine_event: { name: "command_lifecycle", category: "internal" },
      }),
    );
    expect(screen.queryByText("command_lifecycle")).toBeNull();

    // The session reporting an error is an event, not a lost connection.
    act(() =>
      stream.emit("ev_4", "error", { message: "engine crashed", code: "X" }),
    );
    expect(await screen.findByText(/engine crashed/)).toBeTruthy();
    expect(screen.queryByText("이벤트에 연결하는 중…")).toBeNull();

    // A dropped connection resumes after the last event drawn, and what
    // arrives after it is drawn too.
    // A single drop says nothing: the stream is back before it would matter.
    act(() => stream.drop());
    await waitFor(() => expect(stream.requests).toHaveLength(2));
    expect(stream.requests.at(-1)?.headers.get("last-event-id")).toBe("ev_4");
    expect(screen.queryByText("이벤트에 연결하는 중…")).toBeNull();
    await act(async () => stream.open());
    act(() =>
      stream.emit("ev_6", "assistant", {
        type: "assistant",
        text: "Back again",
      }),
    );
    expect(await screen.findByText("Back again")).toBeTruthy();

    // Attempts that keep failing are announced from the third on, and the
    // notice goes once the stream opens again.
    act(() => stream.undecided());
    expect(
      await screen.findByText("이벤트 연결이 끊겼습니다. 다시 연결하는 중…"),
    ).toBeTruthy();
    expect(stream.requests.length).toBeGreaterThanOrEqual(6);
    const before = stream.requests.length;
    act(() => stream.recover());
    await waitFor(() => expect(stream.requests.length).toBeGreaterThan(before));
    await act(async () => stream.open());
    await waitFor(() =>
      expect(
        screen.queryByText("이벤트 연결이 끊겼습니다. 다시 연결하는 중…"),
      ).toBeNull(),
    );
    expect(stream.requests.at(-1)?.headers.get("last-event-id")).toBe("ev_6");

    // A refusal ends it; reconnecting by hand resumes after the last event
    // shown and keeps what is on screen.
    act(() => stream.fail());
    expect(await screen.findByText("이벤트 연결이 끊겼습니다.")).toBeTruthy();
    act(() => stream.recover());
    const ended = stream.requests.length;
    act(() => screen.getByRole("button", { name: "다시 연결" }).click());
    await waitFor(() => expect(stream.requests.length).toBe(ended + 1));
    expect(stream.requests.at(-1)?.headers.get("last-event-id")).toBe("ev_6");
    await act(async () => stream.open());
    act(() => {
      stream.emit("ev_6", "assistant", {
        type: "assistant",
        text: "Back again",
      });
      stream.emit("ev_7", "assistant", {
        type: "assistant",
        text: "Once more",
      });
    });
    expect(await screen.findByText("Once more")).toBeTruthy();
    expect(screen.getAllByText("Back again")).toHaveLength(1);
    expect(screen.queryByText("이벤트 연결이 끊겼습니다.")).toBeNull();
    expect(screen.queryByRole("button", { name: "다시 연결" })).toBeNull();
  });

  test("draws background work stopped while idle as one line where it happened", async () => {
    renderAt(`/sessions/${SESSION_ID}`, detailRoutes);
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    act(() => {
      stream.emit("ev_b1", "assistant", {
        type: "assistant",
        text: "Started it",
      });
      stream.emit("ev_b2", "system", {
        type: "system",
        subtype: "background_tasks_stopped",
        commands: ["bash", "sleep"],
        after_turn: true,
      });
      stream.emit("ev_b3", "assistant", {
        type: "assistant",
        text: "It stopped",
      });
      // A resumed stream replays the frame; the line stays one.
      stream.emit("ev_b2", "system", {
        type: "system",
        subtype: "background_tasks_stopped",
        commands: ["bash", "sleep"],
        after_turn: true,
      });
    });
    const words =
      "쉬는 동안 배경 작업을 멈췄습니다: bash, sleep. 다시 필요하면 띄워 달라고 요청해 주세요.";
    const line = await screen.findByText(words, { exact: false });
    expect(screen.getAllByText(words, { exact: false })).toHaveLength(1);
    // One plain line: no bubble and nothing to unfold.
    expect(line.closest("[data-slot='chat-message']")).toBeNull();
    expect(line.closest("li")?.querySelector("details, button")).toBeNull();
    const rows = [
      ...screen
        .getByRole("list", { name: "이벤트" })
        .querySelectorAll(":scope > li"),
    ].map((row) => row.textContent ?? "");
    const at = (text: string) => rows.findIndex((row) => row.includes(text));
    expect(at("Started it")).toBeGreaterThanOrEqual(0);
    expect(at("Started it")).toBeLessThan(at(words));
    expect(at(words)).toBeLessThan(at("It stopped"));
  });

  test("draws a reminder's three lines where they happened, and nothing for a value it does not know", async () => {
    // 10:20 in Seoul.
    const due = "2026-11-23T01:20:00.000Z";
    renderAt(`/sessions/${SESSION_ID}`, detailRoutes);
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    act(() => {
      stream.emit("ev_w1", "system", {
        type: "system",
        subtype: "wakeup_set",
        at: due,
      });
      stream.emit("ev_w2", "system", {
        type: "system",
        subtype: "wakeup_fired",
        at: due,
      });
      stream.emit("ev_w3", "assistant", {
        type: "assistant",
        text: "PR #482 아직 리뷰 전이에요",
      });
      for (const reason of ["later", "toString"]) {
        stream.emit(`ev_w_${reason}`, "system", {
          type: "system",
          subtype: "wakeup_dropped",
          reason,
          at: due,
        });
      }
      stream.emit("ev_w4", "system", {
        type: "system",
        subtype: "later",
        at: due,
      });
      stream.emit("ev_w5", "system", {
        type: "system",
        subtype: "wakeup_dropped",
        reason: "idle_exit",
        at: due,
      });
    });
    const answer = await screen.findByText("PR #482 아직 리뷰 전이에요");
    const rows = [
      ...screen
        .getByRole("list", { name: "이벤트" })
        .querySelectorAll(":scope > li"),
    ].map((row) => row.textContent ?? "");
    expect(rows).toEqual([
      "10월 11일",
      "다음 리마인드 10:20",
      expect.stringMatching(
        /에이전트\d\d:\d\d리마인드PR #482 아직 리뷰 전이에요$/,
      ),
      "리마인드 멈춤 · 작업이 쉬어 10:20의 다시 확인을 하지 못했습니다. 이어서 보려면 메시지를 보내 주세요.",
    ]);
    // The woken answer's cost is in the session's and the next turn's.
    expect(
      answer.closest("[data-slot='chat-message']")?.textContent,
    ).not.toMatch(/\$|USD|비용/);
    // Until the console can turn reminders off, no line offers to.
    expect(screen.queryByRole("button", { name: /리마인드 끄기/ })).toBeNull();
  });

  test("says which model a session moved from and to when its agent's settings changed, and only that they changed when the event names no models", async () => {
    renderAt(`/sessions/${SESSION_ID}`, detailRoutes);
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    act(() => {
      stream.emit("ev_r0", "assistant", {
        type: "assistant",
        text: "Done on the old settings",
      });
      stream.emit("ev_r1", "system", {
        type: "system",
        subtype: "agent_settings_changed",
        from: "sha256:earlier",
        to: "sha256:active",
        from_model: "claude-sonnet-5",
        to_model: "claude-opus-5",
      });
      stream.emit("ev_r2", "system", {
        type: "system",
        subtype: "agent_settings_changed",
        from: "sha256:active",
        to: "sha256:later",
      });
    });
    await screen.findByText("Done on the old settings");
    const changed =
      "에이전트의 설정이 바뀌었습니다. 이 턴부터 새 설정으로 실행됩니다.";
    // Each line is its words, a dot, then its time.
    const lines = [
      ...screen
        .getByRole("list", { name: "이벤트" })
        .querySelectorAll("[data-slot=chat-notice]"),
    ].map((row) => (row.textContent ?? "").replace(/ · \d\d:\d\d$/, ""));
    expect(lines).toEqual([
      `${changed} 모델: claude-sonnet-5 → claude-opus-5`,
      changed,
    ]);
  });

  describe("a read that failed under the chat", () => {
    const PENDING_ROUTE = `GET /v1/sessions/${SESSION_ID}/pending-requests`;
    const failingPending = () => {
      const read = { down: true, count: 0 };
      const route = () => {
        read.count += 1;
        return read.down
          ? apiError(503, "BACKEND_UNAVAILABLE", "down")
          : json(200, pending);
      };
      return { read, route };
    };
    // Compared with null: bun serialises a DOM node a failing matcher holds.
    const hasRetry = () =>
      screen.queryByRole("button", { name: "다시 시도" }) !== null;

    test("is read again when the event stream reconnects, and its card goes", async () => {
      const { read, route } = failingPending();
      renderAt(`/sessions/${SESSION_ID}`, {
        ...detailRoutes,
        [PENDING_ROUTE]: route,
      });
      await screen.findByRole("button", { name: "다시 시도" });
      await waitFor(() => expect(stream.requests).toHaveLength(1));
      const before = read.count;
      await act(async () => stream.open());
      await waitFor(() => expect(read.count).toBe(before + 1));

      // The server answers again; the stream drops and opens again.
      read.down = false;
      act(() => stream.drop());
      await waitFor(() => expect(stream.requests).toHaveLength(2));
      await act(async () => stream.open());
      await screen.findByText("Bash 도구 사용");
      expect(hasRetry()).toBe(false);
      expect(read.count).toBe(before + 2);
    });

    test("keeps its card while it keeps failing, read once per reconnect", async () => {
      const { read, route } = failingPending();
      renderAt(`/sessions/${SESSION_ID}`, {
        ...detailRoutes,
        [PENDING_ROUTE]: route,
      });
      await screen.findByRole("button", { name: "다시 시도" });
      await waitFor(() => expect(stream.requests).toHaveLength(1));
      const before = read.count;
      await act(async () => stream.open());
      await waitFor(() => expect(read.count).toBe(before + 1));

      act(() => stream.drop());
      await waitFor(() => expect(stream.requests).toHaveLength(2));
      await act(async () => stream.open());
      await waitFor(() => expect(read.count).toBe(before + 2));
      // Nothing asks again on its own past the one read per reconnect.
      await letPass(50);
      expect(read.count).toBe(before + 2);
      expect(hasRetry()).toBe(true);
    });

    test("is read again when the session's status changes", async () => {
      const { read, route } = failingPending();
      let status = "needs_input";
      const { services } = renderAt(`/sessions/${SESSION_ID}`, {
        ...detailRoutes,
        [`GET /v1/sessions/${SESSION_ID}`]: () =>
          json(200, { ...detail, status }),
        [PENDING_ROUTE]: route,
      });
      await screen.findByRole("button", { name: "다시 시도" });

      read.down = false;
      status = "idle";
      const before = read.count;
      // Only the detail is read: no event says what else went stale.
      await act(() =>
        services.queryClient.refetchQueries({
          queryKey: keys.session(SESSION_ID),
          exact: true,
        }),
      );
      await screen.findByText("Bash 도구 사용");
      expect(hasRetry()).toBe(false);
      expect(read.count).toBe(before + 1);
    });
  });

  test("a tool call runs until its result arrives, then holds it in the same row", async () => {
    renderAt(`/sessions/${SESSION_ID}`, detailRoutes);
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    act(() =>
      stream.emit("ev_call", "tool_use", {
        type: "assistant",
        tool_call: { id: "tu_1", name: "Bash", input: { command: "make" } },
      }),
    );
    // Folded to one line; that it still runs is said once, under the talk.
    const group = (await screen.findByText("도구 호출 1")).closest(
      "[data-slot='chat-tool-group']",
    ) as HTMLDetailsElement;
    expect(group.querySelector("summary")?.textContent).toBe("도구 호출 1");
    // The arrow stands right after the words.
    expect(
      group.querySelector("summary")?.children[1]?.tagName.toLowerCase(),
    ).toBe("svg");
    expect(group.open).toBe(false);
    const user = await setupUser();
    await user.click(within(group).getByText("도구 호출 1"));
    expect(group.open).toBe(true);
    // Each call opens on its own to what it did.
    const row = group.querySelector(
      "[data-slot='chat-tool-item']",
    ) as HTMLElement;
    await user.click(row.querySelector("summary") as HTMLElement);
    expect(row.querySelector("[data-slot=command-text]")?.textContent).toBe(
      "make",
    );
    act(() =>
      stream.emit("ev_result", "tool_result", {
        tool_result: { tool_call_id: "tu_1", is_error: false, text: "built" },
      }),
    );
    expect(await within(row).findByText("built")).toBeTruthy();
    expect(row.textContent).not.toContain("실행 중");
    // The result joins its call's row instead of drawing one of its own.
    expect(
      document.querySelectorAll("[data-slot='chat-tool-item']"),
    ).toHaveLength(1);
  });

  /** Emits the calls (and any results), opens the group and gives its lines. */
  const openTools = async (
    calls: { id: string; name: string; input: unknown }[],
    results: { id: string; error: boolean }[] = [],
  ) => {
    renderAt(`/sessions/${SESSION_ID}`, detailRoutes);
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    for (const call of calls) {
      act(() =>
        stream.emit(`ev_${call.id}`, "tool_use", {
          type: "assistant",
          tool_call: call,
        }),
      );
    }
    for (const result of results) {
      act(() =>
        stream.emit(`ev_r_${result.id}`, "tool_result", {
          tool_result: {
            tool_call_id: result.id,
            is_error: result.error,
            text: "out",
          },
        }),
      );
    }
    const group = (
      await screen.findByText(`도구 호출 ${calls.length}`)
    ).closest("[data-slot='chat-tool-group']") as HTMLDetailsElement;
    const user = await setupUser();
    await user.click(within(group).getByText(`도구 호출 ${calls.length}`));
    const lines = [
      ...group.querySelectorAll<HTMLElement>("[data-slot='chat-tool-item']"),
    ];
    return { group, lines };
  };

  test("the unfolded tool calls are one framed box of tool and target lines", async () => {
    const { group, lines } = await openTools([
      { id: "tu_1", name: "Read", input: { file_path: "payments/retry.ts" } },
      {
        id: "tu_2",
        name: "Grep",
        input: { pattern: "retry", path: "payments/" },
      },
      { id: "tu_3", name: "Bash", input: { command: "bun test\n  payments" } },
    ]);
    const box = group.querySelector("ol") as HTMLElement;
    expect(box.classList.contains("border")).toBe(true);
    // The line's words; a status may follow them.
    expect(
      lines.map((line) =>
        [...line.querySelectorAll("summary > span")]
          .map((part) => part.textContent)
          .filter((part) => part !== ""),
      ),
    ).toEqual([
      ["Read", "payments/retry.ts"],
      ["Grep", "retry payments/"],
      ["Bash", "bun test payments"],
    ]);
    // No time on a line: the box reads as a list of what was done.
    expect(box.querySelector("time")).toBeNull();
  });

  test("an MCP tool reads as server and tool, not its raw name", async () => {
    const { lines } = await openTools([
      { id: "tu_1", name: "mcp__helpdesk__list_tickets", input: {} },
    ]);
    expect(lines[0]?.querySelector("summary > span")?.textContent).toBe(
      "helpdesk · list_tickets",
    );
  });

  test("a failed call marks its own line", async () => {
    const { lines } = await openTools(
      [
        { id: "tu_1", name: "Read", input: { file_path: "a.ts" } },
        { id: "tu_2", name: "Bash", input: { command: "make" } },
      ],
      [
        { id: "tu_1", error: false },
        { id: "tu_2", error: true },
      ],
    );
    const [ok, failed] = lines.map(
      (line) => line.querySelector("summary") as HTMLElement,
    );
    const red = (line: HTMLElement | undefined) =>
      line?.querySelector("span.text-destructive")?.textContent ?? null;
    expect(red(ok)).toBeNull();
    expect(red(failed)).toBe("Bash");
    // Said once, in words at its line's end; no badge row of its own.
    expect(failed?.textContent).toBe("Bashmake실패");
    expect(lines[1]?.querySelector("[data-slot=badge]")).toBeNull();
  });

  test.each([
    ["ko", "이 세션에 메시지", "도구 호출 1", "도구 호출 2"],
    ["en", "Message this session", "Tool calls 1", "Tool calls 2"],
    [
      "ja",
      "このセッションにメッセージ",
      "ツール呼び出し 1",
      "ツール呼び出し 2",
    ],
  ] as const)(
    "%s: the composer names the session and the tool call line ends with its count",
    async (locale, placeholder, one, two) => {
      renderAt(`/sessions/${SESSION_ID}`, detailRoutes, locale);
      await waitFor(() => expect(stream.requests).toHaveLength(1));
      await act(async () => stream.open());
      act(() =>
        stream.emit("ev_call", "tool_use", {
          type: "assistant",
          tool_call: { id: "tu_1", name: "Bash", input: {} },
        }),
      );
      expect(await screen.findByText(one)).toBeTruthy();
      expect(
        document
          .querySelector("[data-slot=composer] textarea")
          ?.getAttribute("placeholder"),
      ).toBe(placeholder);
      act(() =>
        stream.emit("ev_call_2", "tool_use", {
          type: "assistant",
          tool_call: { id: "tu_2", name: "Read", input: {} },
        }),
      );
      expect(await screen.findByText(two)).toBeTruthy();
    },
  );

  test("each instruction is the person's message on the right, read again as turns start", async () => {
    const turn = (
      turn_id: string,
      message: string,
      channel: string | null = null,
      creator: string | null = null,
    ) => ({
      turn_id,
      session_id: SESSION_ID,
      status: "completed",
      message,
      channel,
      created_by: creator && { user_id: USER_ID, display_name: creator },
      slack_permalink: channel === "slack" ? SLACK_PERMALINK : null,
      terminal_reason: null,
      checkpoint_revision: null,
      created_at: AT,
      started_at: AT,
      ended_at: AT,
    });
    let turns = [turn("1", "첫 지시", "slack", "김민아")];
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, { items: turns, next_cursor: null }),
    });
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    act(() => {
      stream.emit("ev_a1", "assistant", {
        type: "assistant",
        text: "첫 답",
      });
    });
    // The step list names each instruction too; these are the chat's.
    const asked = async (text: string) =>
      (
        await within(screen.getByRole("list", { name: "이벤트" })).findByText(
          text,
        )
      ).closest("[data-slot='chat-message']");
    const first = await asked("첫 지시");
    expect(first?.getAttribute("data-side")).toBe("self");
    expect(first?.textContent).toContain("김민아");
    // Beside its time, the way to the Slack message itself.
    const fromSlack = within(first as HTMLElement).getByRole("link", {
      name: /^Slack에서 보기/,
    });
    expect(fromSlack.getAttribute("href")).toBe(SLACK_PERMALINK);
    expect(fromSlack.getAttribute("target")).toBe("_blank");
    // The instruction comes before the reply it asked for.
    const reply = await asked("첫 답");
    expect(
      (first as Node).compareDocumentPosition(reply as Node) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // An absolute box (the link's new-tab text) placed from outside the
    // scrolling chat escapes its clip and stretches the page below the app
    // shell, so each one is positioned from within it.
    const list = screen.getByRole("list", { name: "이벤트" });
    const scroller = list.closest(".overflow-y-auto") as HTMLElement;
    const boxes = scroller.querySelectorAll(".sr-only, .absolute");
    expect(boxes.length).toBeGreaterThan(0);
    // Exact tokens: a breakpoint variant such as md:relative leaves 390px open.
    const positioned = (el: Element) =>
      ["relative", "absolute", "sticky", "fixed"].some((token) =>
        el.classList.contains(token),
      );
    for (const box of boxes) {
      let holder = box.parentElement;
      while (holder !== null && !positioned(holder))
        holder = holder.parentElement;
      expect(holder !== null && scroller.contains(holder)).toBe(true);
    }

    turns = [
      turn("1", "첫 지시", "slack", "김민아"),
      turn("2", "두 번째 지시", "api"),
    ];
    act(() => {
      stream.emit("ev_s2", "status", { phase: "running" }, "2");
      stream.emit(
        "ev_a2",
        "assistant",
        {
          type: "assistant",
          text: "두 번째 답",
        },
        "2",
      );
    });
    // An API key no person created has no name to show.
    const second = await asked("두 번째 지시");
    expect(second?.textContent).toContain("지시");
    expect(second?.querySelector("a")).toBeNull();
  });

  test("every person's instruction is on the right under their name, the signed-in one's or not; the agent's words are on the left", async () => {
    const turn = (turn_id: string, message: string, user_id: string) => ({
      turn_id,
      session_id: SESSION_ID,
      status: "completed",
      message,
      channel: "slack",
      created_by: {
        user_id,
        display_name: user_id === USER_ID ? "박하린" : "김도현",
      },
      slack_permalink: null,
      terminal_reason: null,
      checkpoint_revision: null,
      created_at: AT,
      started_at: AT,
      ended_at: AT,
    });
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, {
          items: [
            turn("1", "남의 지시", OTHER_ID),
            turn("2", "내 지시", USER_ID),
          ],
          next_cursor: null,
        }),
    });
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    act(() => {
      stream.emit("ev_a1", "assistant", { type: "assistant", text: "답" }, "1");
    });
    const bubble = async (text: string) =>
      (
        await within(screen.getByRole("list", { name: "이벤트" })).findByText(
          text,
        )
      ).closest("[data-slot='chat-message']");
    // Each names its sender, the reader's own too. Where the session came
    // from is the head's to say, not every message's.
    for (const [text, name, side] of [
      ["남의 지시", "김도현", "other"],
      ["내 지시", "박하린", "self"],
    ] as const) {
      const said = await bubble(text);
      expect(said?.getAttribute("data-side")).toBe(side);
      expect(said?.textContent).toContain(name);
      // The reader knows their own: only another's face and name are seen.
      expect(said?.querySelectorAll("[data-slot=avatar]")).toHaveLength(
        text === "남의 지시" ? 1 : 0,
      );
    }
    expect((await bubble("답"))?.getAttribute("data-side")).toBe("other");
  });

  test("an empty message draws no bubble", async () => {
    renderAt(`/sessions/${SESSION_ID}`, detailRoutes);
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    act(() => {
      stream.emit("ev_empty", "assistant", { type: "assistant" });
      stream.emit("ev_said", "assistant", { type: "assistant", text: "hi" });
    });
    expect(await screen.findByText("hi")).toBeTruthy();
    expect(
      document.querySelectorAll("[data-slot='chat-message']"),
    ).toHaveLength(1);
  });

  test("leaving the screen closes the stream", async () => {
    const { history } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
    });
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    act(() => history.push("/my-sessions"));
    await screen.findByRole("heading", { level: 1, name: "내 세션" });
    expect(stream.closed).toBe(true);
  });

  test("moving to another session shows its stream connecting, not the old one closed", async () => {
    const next = new FakeEventStream();
    const { history } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${OTHER_ID}`]: () =>
        json(200, { ...detail, id: OTHER_ID }),
      [`GET /v1/sessions/${OTHER_ID}/usage`]: () =>
        json(200, { ...usage, session_id: OTHER_ID }),
      [`GET /v1/sessions/${OTHER_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${OTHER_ID}/events`]: (request: Request) =>
        next.route(request),
    });
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    await waitFor(() =>
      expect(screen.queryByText("이벤트에 연결하는 중…")).toBeNull(),
    );

    act(() => history.push(`/sessions/${OTHER_ID}`));
    await waitFor(() => expect(next.requests).toHaveLength(1));
    await act(async () => next.open());
    // Back to a session whose detail is cached: the new stream starts in the
    // same render that stops the old one, and the old one's close lands
    // while the new one is still connecting.
    act(() => history.push(`/sessions/${SESSION_ID}`));
    await waitFor(() => expect(stream.requests).toHaveLength(2));
    expect(next.closed).toBe(true);
    await letPass(20);
    expect(screen.getByText("이벤트에 연결하는 중…")).toBeTruthy();
    expect(screen.queryByText("이벤트 연결이 끊겼습니다.")).toBeNull();
    expect(screen.queryByRole("button", { name: "다시 연결" })).toBeNull();
  });

  test("a share taken back while open drops the detail and the stream", async () => {
    let visible = true;
    const { services } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () =>
        visible
          ? json(200, detail)
          : apiError(404, "NOT_FOUND", "Resource not found"),
    });
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    await screen.findByText("Bash 도구 사용");

    visible = false;
    await act(() =>
      services.queryClient.refetchQueries({
        queryKey: keys.session(SESSION_ID),
        exact: true,
      }),
    );
    expect(
      await screen.findByText(
        "이 세션을 찾을 수 없습니다. 삭제되었거나 볼 권한이 없는 세션입니다.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Bash 도구 사용")).toBeNull();
    expect(stream.closed).toBe(true);
  });

  test("a stream refused for a lost login sends the reader to log in", async () => {
    const { history } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [EVENTS_ROUTE]: () =>
        apiError(401, "UNAUTHORIZED", "Authentication required"),
    });
    await waitFor(() => expect(history.location.pathname).toBe("/login"));
  });

  describe("the agent in the head's meta line", () => {
    const withAgent = (
      agentRoute: (request: Request) => Response | Promise<Response>,
    ) => ({
      ...detailWith({
        agent: {
          id: AGENT_ID,
          name: "Release helper",
          settings_label: null,
          settings_is_active: true,
        },
      }),
      [`GET /v1/agents/${AGENT_ID}`]: agentRoute,
    });
    const headerOf = sessionMeta;

    test("opens the agent's page, reachable from the keyboard", async () => {
      // The agents API's own answer, which the client checks against its schema.
      renderAt(
        `/sessions/${SESSION_ID}`,
        withAgent(agentServer().routes[`GET /v1/agents/${AGENT_ID}`]),
      );
      const header = await headerOf();
      const link = await within(header).findByRole("link", {
        name: "Release helper",
      });
      expect(link.getAttribute("href")).toBe(`/agents/${AGENT_ID}`);
      expect(link.getAttribute("aria-current")).toBeNull();
      link.focus();
      expect(document.activeElement).toBe(link);
      // Nothing else on the screen repeats the agent.
      expect(
        screen.getAllByRole("link", { name: "Release helper" }),
      ).toHaveLength(1);
    });

    // Plain text is what a read still in flight shows too, so wait for the
    // refusal to have been given and taken in before looking.
    const refused = async (response: () => Response) => {
      let asked = 0;
      renderAt(
        `/sessions/${SESSION_ID}`,
        withAgent(() => {
          asked += 1;
          return response();
        }),
      );
      const header = await headerOf();
      await waitFor(() => expect(asked).toBe(1));
      await letPass(50);
      expect(header.textContent).toContain("Release helper");
      expect(
        within(header).queryByRole("link", { name: "Release helper" }),
      ).toBeNull();
    };

    test("a deleted agent stays plain text", () =>
      refused(() => apiError(404, "NOT_FOUND", "no such agent")));

    test("an agent the viewer may not read stays plain text", () =>
      refused(() => apiError(403, "FORBIDDEN", "may not read")));
  });

  test("cost reads with two decimals in the head's progress line", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/usage`]: () =>
        json(200, { ...usage, cost: { ...usage.cost, amount_usd: "1.5" } }),
    });
    const progress = await sessionProgress();
    await waitFor(() => expect(progress.textContent).toContain("$1.50"));
  });

  test("with nothing spent the progress line has no figure, and the details still say $0.00", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/usage`]: () =>
        json(200, { ...usage, cost: { ...usage.cost, amount_usd: "0" } }),
    });
    const progress = await sessionProgress();
    const info = await sessionInfo();
    await waitFor(() => expect(info.textContent).toContain("$0.00"));
    expect(progress.textContent).not.toContain("$");
  });

  // The amount is the priced calls' alone: calls of unknown price have none.
  const withUnknownPrice = (amount_usd: string) => ({
    ...detailRoutes,
    [`GET /v1/sessions/${SESSION_ID}/usage`]: () =>
      json(200, {
        ...usage,
        cost: { ...usage.cost, amount_usd },
        unknown_price: { ...usage.unknown_price, call_count: 3 },
      }),
  });
  const UNKNOWN_PRICE_NOTE =
    "단가 미상 호출은 금액을 알 수 없어 비용과 비용 한도에 들어가지 않습니다";

  test("calls of unknown price are named beside the amount of the priced ones; the details say why they are not in it", async () => {
    renderAt(`/sessions/${SESSION_ID}`, withUnknownPrice("1.5"));
    const progress = await sessionProgress();
    await waitFor(() =>
      expect(progress.textContent).toContain("$1.50 + 단가 미상 3건"),
    );
    // The line keeps to the figure; the why is the details tab's.
    expect(progress.textContent).not.toContain(UNKNOWN_PRICE_NOTE);
    const info = await sessionInfo();
    expect(info.textContent).toContain(
      `$1.50 + 단가 미상 3건${UNKNOWN_PRICE_NOTE}`,
    );
  });

  test("a session with only calls of unknown price shows its cost as unknown, never as $0.00", async () => {
    renderAt(`/sessions/${SESSION_ID}`, withUnknownPrice("0"));
    const progress = await sessionProgress();
    await waitFor(() =>
      expect(progress.textContent).toContain("금액 미상 (단가 미상 3건)"),
    );
    expect(progress.textContent).not.toContain("$0.00");
    const info = await sessionInfo();
    expect(info.textContent).not.toContain("$0.00");
    expect(info.textContent).toContain(UNKNOWN_PRICE_NOTE);
  });

  test("a turn that ended without a cost report is not called running", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/usage`]: () =>
        json(200, {
          ...usage,
          cost: { ...usage.cost, open_turn_count: 0, unreported_turn_count: 1 },
        }),
    });
    const info = await sessionInfo();
    await waitFor(() =>
      expect(info.textContent).toMatch(/비용을 보고하지 않고 끝난 턴이 있어/),
    );
    expect(info.textContent).not.toMatch(/진행 중인 턴이 있어/);
    expect((await sessionProgress()).textContent).not.toMatch(
      /비용을 보고하지 않고/,
    );
  });

  test("calls counted from an estimate are named beside the cost, and none are not", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/usage`]: () =>
        json(200, {
          ...usage,
          cost: { ...usage.cost, estimated_call_count: 2 },
        }),
    });
    await sessionInfo();
    expect(
      await screen.findByText(
        "추정 2건: 응답이 사용량을 알리지 않아 추정으로 센 호출입니다",
      ),
    ).toBeTruthy();
  });

  test.each([
    [1, "Estimated: 1 call whose answer did not say what it used"],
    [2, "Estimated: 2 calls whose answer did not say what they used"],
  ])(
    "en: %p calls counted from an estimate read as one call or calls",
    async (count, text) => {
      renderAt(
        `/sessions/${SESSION_ID}`,
        {
          ...detailRoutes,
          [`GET /v1/sessions/${SESSION_ID}/usage`]: () =>
            json(200, {
              ...usage,
              cost: { ...usage.cost, estimated_call_count: count },
            }),
        },
        "en",
      );
      await sessionInfo();
      expect(await screen.findByText(text)).toBeTruthy();
    },
  );

  test("a session with no call counted from an estimate shows no estimate note", async () => {
    renderAt(`/sessions/${SESSION_ID}`, detailRoutes);
    const info = await sessionInfo();
    // The cost has been read, so the note's absence says something.
    await waitFor(() =>
      expect(info.textContent).toContain("진행 중인 턴이 있어"),
    );
    expect(screen.queryByText(/추정으로 센 호출/)).toBeNull();
  });

  test("someone else's private session reads as not found and asks nothing more", async () => {
    const { api } = renderAt(`/sessions/${OTHER_ID}`, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      [`GET /v1/sessions/${OTHER_ID}`]: () =>
        apiError(404, "NOT_FOUND", "Resource not found"),
    });
    expect(
      await screen.findByText(
        "이 세션을 찾을 수 없습니다. 삭제되었거나 볼 권한이 없는 세션입니다.",
      ),
    ).toBeTruthy();
    // The sidebar's count of the person's own sessions is no read of this one.
    expect(
      api.calls.filter((call) =>
        call.path.startsWith(`/v1/sessions/${OTHER_ID}`),
      ),
    ).toHaveLength(1);
    expect(stream.requests).toHaveLength(0);
  });
});

describe("a turn its worker's lost lease cut off", () => {
  const lost = {
    turn_id: "1",
    session_id: SESSION_ID,
    status: "failed",
    message: "열 단계를 돌려 줘",
    channel: "web",
    created_by: { user_id: OTHER_ID, display_name: "김하나" },
    slack_permalink: null,
    terminal_reason: "worker_ownership_lost",
    checkpoint_revision: null,
    created_at: AT,
    started_at: AT,
    ended_at: AT,
  };
  const resting = {
    ...detail,
    status: "idle",
    current_turn_id: null,
    pending_request_count: 0,
    attention: null,
  } as SessionDetail;
  const cutSession: SessionDetail = { ...resting, last_turn_cut_off: true };
  const CUT =
    "작업이 중간에 끊겼습니다. 서버 연결이 잠시 끊겼습니다. 마지막 저장 지점 뒤에 한 일은 확인이 필요합니다.";
  /** The same under a title that has said it was cut off. */
  const CUT_WHY = CUT.replace("작업이 중간에 끊겼습니다. ", "");
  const GONE = "하던 턴이 끊겼습니다.";
  const GONE_NOTE = "마지막 저장 뒤에 한 일은 남아 있을 수 있습니다.";
  const CONTINUE = { name: "이어서 하기" };
  const continuePath = `/v1/sessions/${SESSION_ID}/turns/1/continue`;

  function render(
    turns: () => unknown[],
    continued?: () => Response,
    session: SessionDetail = resting,
  ) {
    return renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, session),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, { items: turns(), next_cursor: null }),
      ...(continued ? { [`POST ${continuePath}`]: continued } : {}),
    });
  }
  const head = async () => {
    await screen.findByRole("heading", { level: 1 });
    return pageHead();
  };

  /** The card over the message box, whose one answer goes on with the work. */
  const card = async (name = CONTINUE.name) =>
    (await screen.findByRole("button", { name })).closest(
      "[data-slot='request-notice']",
    ) as HTMLElement;

  test("reads 끊김 in the head and says why over the message box, with the way on", async () => {
    render(() => [lost], undefined, cutSession);
    const asks = await card();
    expect(within(asks).getByText(GONE)).toBeTruthy();
    expect(within(asks).getByText(CUT_WHY)).toBeTruthy();
    // Said to a screen reader as it comes, and once: not in the chat too.
    expect(
      screen
        .getAllByText(GONE)
        .map((said) => said.tagName)
        .sort(),
    ).toEqual(["OUTPUT", "P"]);
    expect(document.querySelector("[data-slot=session-cut]") === null).toBe(
      true,
    );
    // Everybody in the session sees it.
    expect(asks.textContent).not.toContain("나에게만 표시");
    await waitFor(async () =>
      expect((await head()).textContent).toContain("상태: 끊김"),
    );
    expect((await head()).textContent).not.toContain("쉬는 중");
    // What may remain is said only of a worker that went away.
    expect(screen.queryByText(GONE_NOTE)).toBeNull();
  });

  test("a turn whose worker went away says so with no cause, with the way on and what may remain beside it", async () => {
    render(
      () => [{ ...lost, terminal_reason: "worker_gone" }],
      undefined,
      cutSession,
    );
    const asks = await card();
    expect(within(asks).getByText(GONE)).toBeTruthy();
    expect(within(asks).getByText(GONE_NOTE)).toBeTruthy();
    // Not the lost lease's words: no connection dropped.
    expect(asks.textContent).not.toContain("서버 연결이");
    await waitFor(async () =>
      expect((await head()).textContent).toContain("상태: 끊김"),
    );
  });

  test("a turn cut off once it had answered says that its work was not saved, and what its button does, while it has one", async () => {
    const said = "답은 나왔지만 작업 기록을 저장하지 못했습니다.";
    const files =
      "이 답에서 말한 파일이나 바뀐 파일은 남지 않았을 수 있습니다.";
    const again = "다시 하면 이 요청을 처음부터 다시 합니다.";
    for (const terminal_reason of ["worker_gone", "storage_unavailable"]) {
      const cut = { ...lost, terminal_reason, answer_not_saved: true };
      render(() => [cut], undefined, cutSession);
      const asks = await card("처음부터 다시 하기");
      expect(screen.queryByRole("button", CONTINUE)).toBeNull();
      screen.getByText("이 단계 처음부터 다시 하기");
      expect(within(asks).getByText(said)).toBeTruthy();
      expect(within(asks).getByText(`${files} ${again}`)).toBeTruthy();
      expect(asks.textContent).not.toContain(GONE);
      expect(asks.textContent?.split(said)).toHaveLength(2);
      // The step's line says the same by its own button.
      expect(screen.queryAllByText(`${files} ${again}`)).toHaveLength(2);
      await waitFor(async () =>
        expect((await head()).textContent).toContain("상태: 끊김"),
      );
      cleanup();

      render(() => [
        cut,
        { ...lost, turn_id: "2", status: "completed", terminal_reason: null },
      ]);
      expect((await screen.findAllByText(files)).length).toBeGreaterThan(0);
      expect(document.body.textContent).not.toContain(again);
      cleanup();
    }
  });

  test("a turn that may have done something outside says beside its button that this is checked first, and no more once there is no button", async () => {
    const outside =
      "이어서 하면, push나 댓글처럼 바깥에 이미 한 일이 있는지 먼저 확인하라고 에이전트에게 알립니다.";
    const cut = {
      ...lost,
      terminal_reason: "worker_gone",
      may_have_reached_outside: true,
    };
    render(() => [cut]);
    // The card and the step's line each say it by their own button.
    const said = () => screen.queryAllByText(`${GONE_NOTE} ${outside}`);
    await waitFor(() => expect(said()).toHaveLength(2));
    for (const note of said()) {
      const by =
        note.closest("[data-slot='request-notice']") ?? note.parentElement;
      expect(
        within(by as HTMLElement).getByRole("button", {
          name: /이어서 하기$/,
          // The steps are in a tab that is not open.
          hidden: true,
        }),
      ).toBeTruthy();
    }
    cleanup();

    render(() => [
      cut,
      { ...lost, turn_id: "2", status: "completed", terminal_reason: null },
    ]);
    expect((await screen.findAllByText(GONE_NOTE)).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain(outside);
  });

  test("a press queues one turn, and the button goes with the turn it went on from", async () => {
    const user = await setupUser();
    let turns: unknown[] = [lost];
    const { api } = render(
      () => turns,
      () => {
        turns = [
          lost,
          { ...lost, turn_id: "2", status: "queued", terminal_reason: null },
        ];
        return json(202, {
          turn_id: "2",
          receipt_id: RECEIPT_ID,
          receipt_status: "accepted",
        });
      },
    );
    const button = await screen.findByRole("button", CONTINUE);
    await user.click(button);
    await user.click(button);
    await waitFor(() =>
      expect(screen.queryByRole("button", CONTINUE)).toBeNull(),
    );
    const posts = api.calls.filter((call) => call.method === "POST");
    expect(posts.map((call) => call.path)).toEqual([continuePath]);
    // What happened stays where it happened; the head rests again.
    expect(screen.getByText(CUT)).toBeTruthy();
    await waitFor(async () =>
      expect((await head()).textContent).not.toContain("상태: 끊김"),
    );
  });

  test("a turn held after repeated shutdowns reads 상태: 끊김 in the head, with no button", async () => {
    render(
      () => [
        { ...lost, status: "interrupted", terminal_reason: "worker_drained" },
      ],
      undefined,
      cutSession,
    );
    await waitFor(async () =>
      expect((await head()).textContent).toContain("상태: 끊김"),
    );
    expect(screen.queryByRole("button", CONTINUE)).toBeNull();
  });

  test("a message after the lost turn goes on in its place: no button", async () => {
    render(() => [
      lost,
      {
        ...lost,
        turn_id: "2",
        status: "completed",
        message: "다시 해 줘",
        terminal_reason: "completed",
      },
    ]);
    expect(await screen.findByText(CUT)).toBeTruthy();
    expect(screen.queryByRole("button", CONTINUE)).toBeNull();
    expect((await head()).textContent).not.toContain("상태: 끊김");
  });

  test("input cancelled behind the lost turn before it ran leaves the button", async () => {
    render(() => [
      lost,
      {
        ...lost,
        turn_id: "2",
        status: "cancelled",
        message: "기다리던 입력",
        terminal_reason: "terminated",
        started_at: null,
      },
    ]);
    expect(within(await card()).getByText(CUT_WHY)).toBeTruthy();
  });

  const cutOff = (standing: string, came_to?: string) => ({
    ...lost,
    notices: [{ name: "cut_off", standing, came_to }],
  });

  test.each([
    [undefined, "이어서 하고 있습니다"],
    ["finished", "이어서 했습니다"],
    ["broke_off", "이어서 하다가 멈췄습니다"],
  ])(
    "a turn carried on elsewhere asks for nothing here, and says in the chat how that stands (%s)",
    async (cameTo, said) => {
      render(() => [cutOff("went_on", cameTo)]);
      const line = (await screen.findByText(CUT)).closest(
        "[data-slot='session-cut']",
      ) as HTMLElement;
      expect(line.textContent).toMatch(new RegExp(` · \\d\\d:\\d\\d${said}$`));
      expect(screen.queryAllByRole("button", CONTINUE)).toHaveLength(0);
    },
  );

  test("a cut-off turn nothing goes on from any more keeps its line, and says no more", async () => {
    render(() => [cutOff("over")]);
    const line = (await screen.findByText(CUT)).closest(
      "[data-slot='session-cut']",
    ) as HTMLElement;
    expect(line.textContent).toMatch(/ · \d\d:\d\d$/);
    expect(screen.queryAllByRole("button", CONTINUE)).toHaveLength(0);
  });

  test("one still asked for shows its card", async () => {
    render(() => [cutOff("up")]);
    expect(within(await card()).getByText(GONE)).toBeTruthy();
  });

  describe("an account of the reader's own the work needs", () => {
    const asks = (name: string, server: string) => ({
      name,
      standing: "up",
      server,
      only_you: true,
    });
    const refused = (turn_id: string, notices: unknown[]) => ({
      ...lost,
      turn_id,
      status: "completed",
      terminal_reason: "completed",
      notices,
    });
    const cards = () =>
      [
        ...document.querySelectorAll<HTMLElement>("[data-slot=request-notice]"),
      ].map((one) => one.textContent);

    test("is asked for once a server over the message box, for the reader alone", async () => {
      render(() => [
        refused("1", [asks("reconnect_account", "tracker")]),
        refused("2", [
          asks("reconnect_account", "tracker"),
          asks("connect_account", "wiki"),
        ]),
      ]);
      await waitFor(() =>
        expect(cards()).toEqual([
          "나에게만 표시tracker 연결이 필요합니다다시 연결한 뒤 한 번 더 부탁해 주세요.내 계정 열기",
          "나에게만 표시wiki 연결이 필요합니다연결한 뒤 다시 부탁해 주세요.내 계정 열기",
        ]),
      );
      const links = screen.getAllByRole("link", { name: "내 계정 열기" });
      expect(links.map((link) => link.getAttribute("href"))).toEqual(
        links.map(() => "/account#linked-accounts"),
      );
    });

    test("says nothing of who sees it in a session the reader has to themselves", async () => {
      renderAt(`/sessions/${SESSION_ID}`, {
        ...detailRoutes,
        [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, resting),
        [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
          json(200, { answerable: true, items: [] }),
        [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
          json(200, {
            items: [refused("1", [asks("connect_account", "wiki")])],
            next_cursor: null,
          }),
        [`GET /v1/sessions/${SESSION_ID}/share`]: () =>
          json(200, {
            session_id: SESSION_ID,
            scope: "private",
            user_ids: [],
            team_ids: [],
            revision: 1,
            updated_by: null,
            updated_at: null,
            audience_limited: false,
          }),
      });
      await waitFor(() =>
        expect(cards()).toEqual([
          "wiki 연결이 필요합니다연결한 뒤 다시 부탁해 주세요.내 계정 열기",
        ]),
      );
    });
  });

  test("a session already running again, though its turns lag behind, has no button", async () => {
    render(() => [lost], undefined, {
      ...resting,
      status: "running",
      current_turn_id: "2",
    } as SessionDetail);
    expect(await screen.findByText(CUT)).toBeTruthy();
    expect(screen.queryByRole("button", CONTINUE)).toBeNull();
    expect((await head()).textContent).not.toContain("상태: 끊김");
  });

  test("a credential that may not send to sessions has no button to press", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      "GET /v1/auth/me": () => json(200, me(["sessions:read"])),
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, resting),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, { items: [lost], next_cursor: null }),
    });
    expect(await screen.findByText(CUT)).toBeTruthy();
    expect(screen.queryByRole("button", CONTINUE)).toBeNull();
  });

  test("a refused press says why under the button", async () => {
    const user = await setupUser();
    render(
      () => [lost],
      () => apiError(403, "FORBIDDEN", "Forbidden"),
    );
    await user.click(await screen.findByRole("button", CONTINUE));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", CONTINUE)).toBeTruthy();
  });

  test("the words it goes on from, and whose they are, stand above the button", async () => {
    render(() => [lost]);
    const button = await screen.findByRole("button", CONTINUE);
    const words = screen
      .getAllByText(lost.message)
      .map((line) => line.closest("[data-slot='chat-message']"))
      .find((message) => message !== null) as HTMLElement;
    expect(words.textContent).toContain("김하나");
    expect(
      words.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("words that name no one have no button to press", async () => {
    render(() => [{ ...lost, created_by: null }]);
    expect(await screen.findByText(CUT)).toBeTruthy();
    expect(screen.queryByRole("button", CONTINUE)).toBeNull();
  });

  const noticeCard = async () =>
    (await screen.findByText(GONE, { selector: "p" })).closest(
      "[data-slot='request-notice']",
    ) as HTMLElement;

  test("a turn a member's routine opened is gone on from like a person's", async () => {
    render(() => [
      {
        ...lost,
        created_by: null,
        routine: { id: OTHER_ID, name: "아침 요약" },
        continue_refused: null,
      },
    ]);
    expect(within(await card()).getByText(CUT_WHY)).toBeTruthy();
  });

  test.each([
    ["writer_unnamed", "누가 쓴 글인지 알 수 없어 이어서 할 수 없습니다."],
    ["source_edited", "원래 글이 바뀌어 이어서 할 수 없습니다."],
    ["source_deleted", "원래 글이 삭제되어 이어서 할 수 없습니다."],
    ["context_restarted", "이 세션은 새로 시작해서"],
    ["agent_budget_zero", "에이전트의 월 예산이 없어"],
    ["agent_deleted", "에이전트가 삭제되어"],
    ["emergency_stopped", "긴급 정지 중이라"],
    ["requester_inactive", "비활성화"],
    ["checkpoint_unavailable", "저장"],
    ["one_of_a_newer_server", "이어서 할 수 없습니다."],
  ])(
    "a turn nobody can go on from for %s says why in the button's place",
    async (why, words) => {
      render(() => [{ ...lost, continue_refused: why }]);
      const said = await noticeCard();
      expect(said.textContent).toContain(words);
      expect(within(said).queryAllByRole("button")).toHaveLength(0);
      expect(screen.queryAllByRole("button", CONTINUE)).toHaveLength(0);
    },
  );

  test.each([
    ["en", "The original message was deleted, so it can't be continued."],
    ["ja", "元のメッセージが削除されたため、続きから進めることはできません。"],
  ] as const)(
    "%s: the reason is in the reader's language",
    async (locale, words) => {
      renderAt(
        `/sessions/${SESSION_ID}`,
        {
          ...detailRoutes,
          [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, resting),
          [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
            json(200, { answerable: true, items: [] }),
          [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
            json(200, {
              items: [{ ...lost, continue_refused: "source_deleted" }],
              next_cursor: null,
            }),
        },
        locale,
      );
      expect(await screen.findByText(words, { exact: false })).toBeTruthy();
    },
  );

  test("whoever may not use the agent is told so in the button's place", async () => {
    render(() => [{ ...lost, continue_refused: null }], undefined, {
      ...resting,
      agent: null,
      agent_hidden: true,
    } as SessionDetail);
    expect((await noticeCard()).textContent).toContain(
      "이 에이전트를 쓸 수 있는 사람만 이어서 할 수 있습니다.",
    );
    expect(screen.queryAllByRole("button", CONTINUE)).toHaveLength(0);
  });

  test("work another agent gave is not offered to be gone on from", async () => {
    render(() => [{ ...lost, continue_refused: "handed_work" }]);
    expect(await screen.findByText(CUT)).toBeTruthy();
    expect(screen.queryAllByRole("button", CONTINUE)).toHaveLength(0);
  });

  test.each([
    ["source_edited", "원래 글이 바뀌어 이어서 할 수 없습니다."],
    ["writer_unnamed", "누가 쓴 글인지 알 수 없어 이어서 할 수 없습니다."],
  ])(
    "a press refused for %s says so in its own words",
    async (reason, words) => {
      const user = await setupUser();
      render(
        () => [lost],
        () =>
          apiError(409, "REQUEST_STALE", "stale", false, {
            reason_code: reason,
          }),
      );
      await user.click(await screen.findByRole("button", CONTINUE));
      expect((await screen.findByRole("alert")).textContent).toContain(words);
    },
  );

  test("a turn server shutdowns held says by the input that a reply goes on from there", async () => {
    render(() => [
      { ...lost, status: "interrupted", terminal_reason: "worker_drained" },
    ]);

    // Seen, not only read out with the field.
    const line = await screen.findByText("답하면 하던 곳에서 이어 갑니다.");
    expect(line.tagName).toBe("OUTPUT");
    expect(line.className).not.toContain("sr-only");
  });

  test("a drained turn the next one carries on says nothing of a reply", async () => {
    render(() => [
      { ...lost, status: "interrupted", terminal_reason: "worker_drained" },
      { ...lost, turn_id: "2", status: "queued", terminal_reason: null },
    ]);

    expect(
      await screen.findByText(/지금 턴이 끝나면 다음 턴으로 이어집니다/),
    ).toBeTruthy();
    expect(screen.queryByText(/답하면 하던 곳에서/) === null).toBe(true);
  });
});

describe("a session waiting on a recovery decision", () => {
  const unknown = {
    turn_id: "2",
    session_id: SESSION_ID,
    status: "outcome_unknown",
    message: "배포 스크립트를 돌려 줘",
    channel: "web",
    created_by: null,
    slack_permalink: null,
    terminal_reason: null,
    checkpoint_revision: null,
    created_at: AT,
    started_at: AT,
    ended_at: null,
  };
  const ran = {
    ...unknown,
    turn_id: "1",
    status: "completed",
    terminal_reason: "completed",
    ended_at: AT,
  };
  const waiting = {
    ...detail,
    status: "failed",
    admission_state: "recovery_required",
    revision: 5,
    current_turn_id: null,
    pending_request_count: 0,
    attention: null,
  } as SessionDetail;
  const gap = {
    ...waiting,
    attention: {
      code: "CONTEXT_GAP",
      last_ran_turn_id: "1",
      checkpointed_turn_id: null,
    },
  } as SessionDetail;
  const ABANDON = { name: "그 일은 두고 이어 가기" };
  const ABANDON_HINT = "마지막 저장 지점 뒤에 한 일은 확인이 필요합니다.";
  const FRESH_HINT = "이전 대화 문맥이 빠집니다.";
  // The ⋯ menu's own command has the same name and no such hint.
  const FRESH = { name: "새로 시작", description: FRESH_HINT };
  const SENT = "요청을 보냈습니다. 바뀐 상태는 대화 끝에 보입니다.";
  const decisionPath = `/v1/sessions/${SESSION_ID}/recovery-decisions`;
  const resumePath = `/v1/sessions/${SESSION_ID}/resume`;
  const accepted = () =>
    json(202, { receipt_id: RECEIPT_ID, receipt_status: "succeeded" });

  function render(options: {
    session: () => SessionDetail;
    turns?: unknown[];
    decided?: (request: Request) => Response;
    resumed?: (request: Request) => Response;
    scopes?: Parameters<typeof me>[0];
    turnsDown?: boolean;
  }) {
    return renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      ...(options.scopes
        ? { "GET /v1/auth/me": () => json(200, me(options.scopes)) }
        : {}),
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, options.session()),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        options.turnsDown
          ? apiError(503, "BACKEND_UNAVAILABLE", "down")
          : json(200, {
              items: options.turns ?? [ran, unknown],
              next_cursor: null,
            }),
      ...(options.decided ? { [`POST ${decisionPath}`]: options.decided } : {}),
      ...(options.resumed ? { [`POST ${resumePath}`]: options.resumed } : {}),
    });
  }
  test("a turn whose outcome is unknown offers to give it up, and says what that leaves to check", async () => {
    render({ session: () => waiting });
    const button = await screen.findByRole("button", ABANDON);
    expect(screen.getByText(ABANDON_HINT)).toBeTruthy();
    expect(button.getAttribute("aria-describedby")).toBe(
      screen.getByText(ABANDON_HINT).id,
    );
    expect(screen.queryByRole("button", FRESH)).toBeNull();
    // Ending it stays the menu's.
    expect(await sessionCommand("세션 종료")).toBeTruthy();
  });

  test("a viewer who may not control the session is offered no recovery decision", async () => {
    const { api } = render({
      session: () => ({ ...waiting, controllable: false }),
    });
    await sessionMenu();
    // The turns the decision is drawn from are in.
    await waitFor(() =>
      expect(api.calls.some((call) => call.path.endsWith("/turns"))).toBe(true),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(screen.queryAllByRole("button", ABANDON)).toHaveLength(0);
  });

  test("terminating a session waiting on recovery closes it, and the recovery screen's buttons go", async () => {
    const user = await setupUser();
    let state = gap;
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, state),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, { items: [ran], next_cursor: null }),
      [`POST /v1/sessions/${SESSION_ID}/terminate`]: () => {
        state = {
          ...gap,
          status: "stopped",
          admission_state: "closed",
          revision: 6,
          attention: null,
        } as SessionDetail;
        return json(202, {
          ...TERMINATE_ACCEPTED,
          receipt_status: "succeeded",
        });
      },
    });
    expect(await screen.findByRole("button", FRESH)).toBeTruthy();
    await user.click(await sessionCommand("세션 종료"));
    const dialog = await screen.findByRole("alertdialog", {
      name: "이 세션을 종료할까요?",
    });
    // It says the end is for good, and what to use instead.
    expect(dialog.textContent).toContain(
      "종료하면 다시 이어 갈 수 없습니다. 나중에 이어 가려면 일시 정지를 쓰세요.",
    );
    await user.click(within(dialog).getByRole("button", { name: "세션 종료" }));
    // Nothing is left to do to it: the menu goes with its last command.
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "세션 메뉴" })).toBeNull(),
    );
    expect(screen.queryByRole("button", FRESH)).toBeNull();
    expect(screen.queryByRole("button", ABANDON)).toBeNull();
    expect(
      posts(api).map((call) => ({ path: call.path, body: call.body })),
    ).toEqual([
      {
        path: `/v1/sessions/${SESSION_ID}/terminate`,
        body: {
          expected_revision: 5,
          expected_admission_state: "recovery_required",
        },
      },
    ]);
  });

  test("a terminate dialog left open while another session takes the screen does not end that session", async () => {
    const user = await setupUser();
    const other = {
      ...gap,
      id: OTHER_ID,
      revision: 9,
      title: "세션 B",
    } as SessionDetail;
    const { api, history } = renderAt(`/sessions/${OTHER_ID}?tab=info`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, gap),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, { items: [ran], next_cursor: null }),
      [`GET /v1/sessions/${OTHER_ID}`]: () => json(200, other),
      [`GET /v1/sessions/${OTHER_ID}/usage`]: () => json(200, usage),
      [`GET /v1/sessions/${OTHER_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${OTHER_ID}/turns`]: () =>
        json(200, { items: [ran], next_cursor: null }),
      [`GET /v1/sessions/${OTHER_ID}/events`]: (request: Request) =>
        stream.route(request),
      [`POST /v1/sessions/${OTHER_ID}/terminate`]: () =>
        json(202, { ...TERMINATE_ACCEPTED, receipt_status: "succeeded" }),
    });
    // The other session is read first, so going back finds it cached.
    await screen.findByRole("button", { name: "세션 메뉴" });
    act(() => history.push(`/sessions/${SESSION_ID}?tab=info`));
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${SESSION_ID}`),
    );
    expect(await screen.findByRole("button", FRESH)).toBeTruthy();
    await user.click(await sessionCommand("세션 종료"));
    await screen.findByRole("alertdialog", { name: "이 세션을 종료할까요?" });
    act(() => history.back());
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${OTHER_ID}`),
    );
    await screen.findByRole("heading", { name: /세션 B/ });
    const left = screen.queryByRole("alertdialog");
    if (left)
      await user.click(within(left).getByRole("button", { name: "세션 종료" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(posts(api)).toEqual([]);
  });

  test("a terminate still running when the screen goes to another session and back keeps its button held and shows its answer", async () => {
    const user = await setupUser();
    const other = {
      ...waiting,
      id: OTHER_ID,
      revision: 9,
      title: "세션 B",
    } as SessionDetail;
    let release!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const { api, history } = renderAt(`/sessions/${OTHER_ID}?tab=info`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, gap),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, { items: [ran], next_cursor: null }),
      [`POST /v1/sessions/${SESSION_ID}/terminate`]: () => held,
      [`GET /v1/sessions/${OTHER_ID}`]: () => json(200, other),
      [`GET /v1/sessions/${OTHER_ID}/usage`]: () => json(200, usage),
      [`GET /v1/sessions/${OTHER_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${OTHER_ID}/turns`]: () =>
        json(200, { items: [ran], next_cursor: null }),
      [`GET /v1/sessions/${OTHER_ID}/events`]: (request: Request) =>
        stream.route(request),
    });
    await screen.findByRole("button", { name: "세션 메뉴" });
    act(() => history.push(`/sessions/${SESSION_ID}?tab=info`));
    // The other session has no such button, so it is this one's.
    expect(await screen.findByRole("button", FRESH)).toBeTruthy();
    await user.click(await sessionCommand("세션 종료"));
    const dialog = await screen.findByRole("alertdialog", {
      name: "이 세션을 종료할까요?",
    });
    await user.click(within(dialog).getByRole("button", { name: "세션 종료" }));
    await waitFor(() => expect(posts(api)).toHaveLength(1));
    act(() => history.back());
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${OTHER_ID}`),
    );
    await screen.findByRole("heading", { name: /세션 B/ });
    act(() => history.forward());
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${SESSION_ID}`),
    );
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: /세션 B/ })).toBeNull(),
    );
    // Back on the session it was sent for, the press is still in flight.
    expect(
      (await screen.findByRole("button", { name: "세션 메뉴" })).getAttribute(
        "aria-disabled",
      ),
    ).toBe("true");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await act(async () =>
      release(apiError(409, "REVISION_CONFLICT", "admission moved")),
    );
    expect(
      await screen.findByText(
        "그새 세션 상태가 바뀌었습니다. 바뀐 상태를 보고 다시 시도하세요.",
      ),
    ).toBeTruthy();
    expect(posts(api)).toHaveLength(1);
  });

  test("a context no checkpoint covers offers to go on without it, and says it is left out", async () => {
    render({ session: () => gap, turns: [ran] });
    expect(await screen.findByRole("button", FRESH)).toBeTruthy();
    expect(screen.getByText(FRESH_HINT)).toBeTruthy();
    expect(screen.queryByRole("button", ABANDON)).toBeNull();
  });

  test("over an unknown turn, a context gap offers abandon alone: the server would refuse start_fresh", async () => {
    render({ session: () => gap });
    expect(await screen.findByRole("button", ABANDON)).toBeTruthy();
    expect(screen.queryByRole("button", FRESH)).toBeNull();
  });

  const restoreGivenUp = {
    ...waiting,
    attention: {
      code: "RESTORE_FAILED",
      reason: "incompatible_checkpoint",
      failures: 1,
      retry_at: null,
    },
  } as SessionDetail;
  const RETRY = { name: "다시 열기" };
  // Compared here, not by a matcher: handed a node of this harness's page,
  // bun's matcher can pass over a button that is there, or run out of memory.
  const offered = (button: { name: string }) =>
    screen.queryByRole("button", button) !== null;
  const RETRY_HINT =
    "열 수 있는 가장 최근 저장에서 이어 갑니다. 원인을 고친 뒤에 누르세요.";

  test("a restore given up on offers its retry and a fresh start, and the retry is one decision", async () => {
    const user = await setupUser();
    let session = restoreGivenUp;
    const { api } = render({
      session: () => session,
      turns: [ran],
      decided: () => {
        session = {
          ...restoreGivenUp,
          admission_state: "active",
          status: "idle",
          revision: 6,
          attention: null,
        } as SessionDetail;
        return accepted();
      },
    });
    const retry = await screen.findByRole("button", RETRY);
    expect(retry.getAttribute("aria-describedby")).toBe(
      screen.getByText(RETRY_HINT).id,
    );
    expect(screen.getByRole("button", FRESH)).toBeTruthy();
    expect(offered(ABANDON)).toBe(false);
    // One box says what happened, why, and what each press does.
    const box = screen.getByRole("group", {
      name: "저장한 작업 공간을 열지 못했습니다",
    });
    for (const words of [
      "지금 설치된 작업 이미지가 이 저장본을 열 수 없습니다.",
      "다시 열기",
      RETRY_HINT,
      "새로 시작",
      FRESH_HINT,
    ]) {
      expect(box.textContent).toContain(words);
    }
    expect(
      document.querySelector(
        "[data-slot=talk-state] ~ [data-slot=session-blocked]",
      ) === null,
    ).toBe(true);
    expect(document.body.textContent).toContain(
      "위에서 하나를 고르면 메시지를 보낼 수 있습니다.",
    );
    // Closing stays the session's own command.
    expect(await sessionCommand("세션 종료")).toBeTruthy();
    await user.keyboard("{Escape}");
    await user.click(retry);
    await waitFor(() => expect(offered(RETRY)).toBe(false));
    expect(posts(api).map((call) => [call.path, call.body])).toEqual([
      [
        decisionPath,
        {
          decision: "retry_restore",
          expected_revision: 5,
          reason: "Decided from the web console",
        },
      ],
    ]);
    expect(await screen.findByText(SENT)).toBeTruthy();
  });

  test.each([
    [{}, /^저장소에 접근할 수 없습니다\./],
    [{ repository_id: "docs" }, /저장소 docs에 접근할 수 없습니다\./],
  ])(
    "a restore a repository refused says so, not that it just failed (%o)",
    async (named, said) => {
      render({
        session: () =>
          ({
            ...restoreGivenUp,
            attention: {
              ...restoreGivenUp.attention,
              reason: "remote_base_refused",
              ...named,
            },
          }) as SessionDetail,
        turns: [ran],
      });
      expect((await screen.findAllByText(said)).length).toBeGreaterThan(0);
    },
  );

  test("a restore given up on offers no retry to whoever lacks sessions:recover", async () => {
    render({
      session: () => restoreGivenUp,
      turns: [ran],
      scopes: ["sessions:read", "sessions:write", "sessions:control"],
    });
    expect(await screen.findByRole("button", FRESH)).toBeTruthy();
    expect(offered(RETRY)).toBe(false);
  });

  test("a restore given up on offers no fresh start the server says it would refuse", async () => {
    render({
      session: () =>
        ({ ...restoreGivenUp, start_fresh_available: false }) as SessionDetail,
      turns: [ran],
    });
    expect(await screen.findByRole("button", RETRY)).toBeTruthy();
    expect(offered(FRESH)).toBe(false);
  });

  const undecidable: [string, SessionDetail, unknown[]][] = [
    [
      "a restore that still tries again by itself",
      {
        ...restoreGivenUp,
        admission_state: "active",
        status: "idle",
        attention: {
          code: "RESTORE_FAILED",
          reason: "execution_gone",
          failures: 1,
          retry_at: "2026-11-01T00:01:00Z",
        },
      } as SessionDetail,
      [ran],
    ],
    [
      "a stopped session with a context gap",
      {
        ...gap,
        admission_state: "stopped",
        status: "stopped",
      } as SessionDetail,
      [ran],
    ],
    [
      "an active session whose turns still read unknown",
      {
        ...waiting,
        admission_state: "active",
        status: "idle",
      } as SessionDetail,
      [ran, unknown],
    ],
  ];
  for (const [name, session, turns] of undecidable) {
    test(`no decision is offered for ${name}`, async () => {
      render({ session: () => session, turns });
      await screen.findByRole("heading", { level: 1 });
      expect((await screen.findAllByText(ran.message)).length).toBeGreaterThan(
        0,
      );
      expect(offered(ABANDON)).toBe(false);
      expect(offered(RETRY)).toBe(false);
      expect(offered(FRESH)).toBe(false);
    });
  }

  test("a context gap offers nothing while its turns cannot be read: one of them may be unknown", async () => {
    const { api } = render({ session: () => gap, turnsDown: true });
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() =>
      expect(
        api.calls.some((call) =>
          call.path.endsWith(`/sessions/${SESSION_ID}/turns`),
        ),
      ).toBe(true),
    );
    expect(screen.queryByRole("button", FRESH)).toBeNull();
    expect(screen.queryByRole("button", ABANDON)).toBeNull();
  });

  test("a decision on one session leaves another on the same revision its buttons", async () => {
    const user = await setupUser();
    const other = { ...gap, id: OTHER_ID } as SessionDetail;
    const { history } = renderAt(`/sessions/${OTHER_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, gap),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, { items: [ran], next_cursor: null }),
      [`POST ${decisionPath}`]: accepted,
      [`GET /v1/sessions/${OTHER_ID}`]: () => json(200, other),
      [`GET /v1/sessions/${OTHER_ID}/usage`]: () =>
        json(200, { ...usage, session_id: OTHER_ID }),
      [`GET /v1/sessions/${OTHER_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${OTHER_ID}/events`]: () =>
        new Promise<Response>(() => {}),
      [`GET /v1/sessions/${OTHER_ID}/turns`]: () =>
        json(200, {
          items: [{ ...ran, session_id: OTHER_ID }],
          next_cursor: null,
        }),
    });
    // The other session is read first, so its turns are already held.
    await screen.findByRole("button", FRESH);
    act(() => history.push(`/sessions/${SESSION_ID}`));
    await screen.findByRole("heading", {
      name: new RegExp(`^${SESSION_ID.slice(0, 8)}`),
    });
    await user.click(await screen.findByRole("button", FRESH));
    await waitFor(() => expect(screen.queryByRole("button", FRESH)).toBeNull());
    act(() => history.push(`/sessions/${OTHER_ID}`));
    await screen.findByRole("heading", {
      name: new RegExp(`^${OTHER_ID.slice(0, 8)}`),
    });
    expect(await screen.findByRole("button", FRESH)).toBeTruthy();
  });

  test("a session with nothing to decide leaves the keyboard where the page put it", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, { items: [ran], next_cursor: null }),
    });
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() =>
      expect(screen.getAllByText(ran.message).length).toBeGreaterThan(0),
    );
    expect(document.activeElement?.tagName).toBe("BODY");
  });

  test("a credential that may not send to sessions has no decision to press", async () => {
    render({ session: () => gap, turns: [ran], scopes: ["sessions:read"] });
    await screen.findByRole("heading", { level: 1 });
    // The turn shows in the chat and in the header's step list.
    await waitFor(() =>
      expect(screen.getAllByText(ran.message).length).toBeGreaterThan(0),
    );
    expect(screen.queryByRole("button", FRESH)).toBeNull();
    expect(screen.queryByRole("button", ABANDON)).toBeNull();
  });

  test("abandon, then resume on the revision the abandon made; the buttons go with the recovery", async () => {
    const user = await setupUser();
    let session = waiting;
    const { api } = render({
      session: () => session,
      decided: () => {
        session = {
          ...waiting,
          admission_state: "stopped",
          status: "stopped",
          revision: 6,
        } as SessionDetail;
        return accepted();
      },
      resumed: () => {
        session = {
          ...waiting,
          admission_state: "active",
          status: "idle",
          revision: 7,
        } as SessionDetail;
        return receiptAccepted();
      },
    });
    await user.click(await screen.findByRole("button", ABANDON));
    await waitFor(() =>
      expect(screen.queryByRole("button", ABANDON)).toBeNull(),
    );
    expect(posts(api).map((call) => [call.path, call.body])).toEqual([
      [
        decisionPath,
        {
          decision: "abandon",
          expected_revision: 5,
          target_turn_id: "2",
          reason: "Decided from the web console",
        },
      ],
      [resumePath, { expected_revision: 6 }],
    ]);
    // Two commands, two keys.
    const keys = new Set(
      api.calls
        .filter((call) => call.method === "POST")
        .map((call) => call.headers.get("idempotency-key")),
    );
    expect(keys.size).toBe(2);
    expect(await screen.findByText(SENT)).toBeTruthy();
  });

  test("an abandon that took effect with its resume refused shows the stopped session and why", async () => {
    const user = await setupUser();
    let session = waiting;
    render({
      session: () => session,
      decided: () => {
        session = {
          ...waiting,
          admission_state: "stopped",
          status: "stopped",
          revision: 6,
        } as SessionDetail;
        return accepted();
      },
      resumed: () =>
        apiError(409, "CHECKPOINT_UNAVAILABLE", "No committed checkpoint"),
    });
    await user.click(await screen.findByRole("button", ABANDON));
    expect(
      await screen.findByText(
        "이어갈 저장 지점이 없거나 저장이 멈춰 처리하지 못했습니다 — 세션 상세의 안내를 확인하세요.",
      ),
    ).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole("button", ABANDON)).toBeNull(),
    );
    // The head reads the stopped session and takes a resume again.
    await waitFor(() => expect(pageHead().textContent).toContain("멈춤"));
    expect(screen.getByRole("button", { name: "다시 시작" })).toBeTruthy();
  });

  test("a session someone else moved after the abandon is not resumed", async () => {
    const user = await setupUser();
    let session = waiting;
    const { api } = render({
      session: () => session,
      decided: () => {
        // The abandon made revision 6; a terminate landed before the read.
        session = {
          ...waiting,
          admission_state: "stopped",
          status: "stopped",
          revision: 7,
        } as SessionDetail;
        return accepted();
      },
      resumed: () => accepted(),
    });
    await user.click(await screen.findByRole("button", ABANDON));
    expect(
      await screen.findByText(
        "그새 세션 상태가 바뀌었습니다. 바뀐 상태를 보고 다시 시도하세요.",
      ),
    ).toBeTruthy();
    expect(posts(api).map((call) => call.path)).toEqual([decisionPath]);
  });

  test("start_fresh is one decision, and the session goes on", async () => {
    const user = await setupUser();
    let session = gap;
    const { api } = render({
      session: () => session,
      turns: [ran],
      decided: () => {
        session = {
          ...gap,
          admission_state: "active",
          status: "idle",
          revision: 6,
          attention: null,
        } as SessionDetail;
        return accepted();
      },
    });
    await user.click(await screen.findByRole("button", FRESH));
    await waitFor(() => expect(screen.queryByRole("button", FRESH)).toBeNull());
    expect(posts(api).map((call) => [call.path, call.body])).toEqual([
      [
        decisionPath,
        {
          decision: "start_fresh",
          expected_revision: 5,
          reason: "Decided from the web console",
        },
      ],
    ]);
    expect(await screen.findByText(SENT)).toBeTruthy();
  });

  test("start_fresh whose rerun a caller limit refused says it was taken and the turn did not go on", async () => {
    const user = await setupUser();
    let session = gap;
    render({
      session: () => session,
      turns: [ran],
      decided: () => {
        session = {
          ...gap,
          admission_state: "active",
          status: "idle",
          revision: 6,
          attention: null,
        } as SessionDetail;
        return json(202, {
          receipt_id: RECEIPT_ID,
          receipt_status: "succeeded",
          refused: { reason_code: "caller_limited", dimension: "tool" },
        });
      },
    });
    await user.click(await screen.findByRole("button", FRESH));
    expect(
      await screen.findByText(
        "요청은 받았지만 멈춰 있던 턴은 이어지지 않았습니다. 이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 세션이 쓰는 도구를 쓸 수 없습니다",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(SENT)).toBeNull();
  });

  test("an abandon whose resume a caller limit held back says so", async () => {
    const user = await setupUser();
    let session = waiting;
    render({
      session: () => session,
      decided: () => {
        session = {
          ...waiting,
          admission_state: "stopped",
          status: "stopped",
          revision: 6,
        } as SessionDetail;
        return accepted();
      },
      resumed: () => {
        session = {
          ...waiting,
          admission_state: "active",
          status: "idle",
          revision: 7,
        } as SessionDetail;
        return json(202, {
          receipt_id: RECEIPT_ID,
          receipt_status: "accepted",
          refused: { reason_code: "caller_limited", dimension: "mcp_server" },
        });
      },
    });
    await user.click(await screen.findByRole("button", ABANDON));
    expect(
      await screen.findByText(
        "요청은 받았지만 멈춰 있던 턴은 이어지지 않았습니다. 이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 세션의 MCP 서버를 쓸 수 없습니다",
      ),
    ).toBeTruthy();
  });

  test("a double press makes one decision", async () => {
    const user = await setupUser();
    let session = gap;
    const { api } = render({
      session: () => session,
      turns: [ran],
      decided: () => {
        session = {
          ...gap,
          admission_state: "active",
          status: "idle",
          revision: 6,
          attention: null,
        } as SessionDetail;
        return accepted();
      },
    });
    const button = await screen.findByRole("button", FRESH);
    await user.dblClick(button);
    await user.click(button);
    await waitFor(() => expect(screen.queryByRole("button", FRESH)).toBeNull());
    expect(posts(api).map((call) => call.path)).toEqual([decisionPath]);
  });

  test("a refused decision says why and leaves the choice", async () => {
    const user = await setupUser();
    render({
      session: () => waiting,
      decided: () => apiError(403, "FORBIDDEN", "Forbidden"),
    });
    await user.click(await screen.findByRole("button", ABANDON));
    expect((await screen.findByRole("alert")).textContent).not.toBe("");
    expect(screen.getByRole("button", ABANDON)).toBeTruthy();
  });
});

describe("session runtime", () => {
  // A card whose answer is on its way stays in the page, hidden.
  const shownText = (text: string) => {
    const node = screen.queryByText(text);
    return node !== null && node.closest("[hidden]") === null;
  };
  /** The answers a request offers, by name; none where the reader may not. */
  const answers = (within: ParentNode = document) =>
    [...within.querySelectorAll("button")]
      .map((button) => button.getAttribute("aria-label") ?? "")
      .filter((name) => /^(허용|거절): /.test(name));

  test("allows a permission request from the keyboard; the answered request leaves", async () => {
    const user = await setupUser();
    let open = [{ ...pending.items[0], expires_at: LATER }];
    const { api } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: open }),
      [`POST /v1/sessions/${SESSION_ID}/answers`]: () => {
        open = [];
        return receiptAccepted();
      },
    });
    const allow = await screen.findByRole("button", { name: /^허용: / });
    allow.focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText("답을 보냈습니다.")).toBeTruthy();
    const post = api.calls.find((call) => call.method === "POST");
    expect(post?.path).toBe(`/v1/sessions/${SESSION_ID}/answers`);
    expect(post?.body).toEqual({
      request_id: "req_1",
      kind: "permission",
      action: "allow",
    });
    expect(post?.headers.get("idempotency-key")).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() =>
      expect(
        screen.queryByRole("article", { name: "Bash 도구 사용" }),
      ).toBeNull(),
    );
    expect(screen.getByText("답을 보냈습니다.").tagName).toBe("OUTPUT");
    // The notice stays in the chat where the card was, not in the info card.
    expect(screen.getByText("답을 보냈습니다.").closest("aside")).toBeNull();
    // The answered row took focus with it; the box under it is where the
    // reader goes on.
    await waitFor(() =>
      expect(
        document.activeElement ===
          screen.getByRole("textbox", { name: "다음 지시" }),
      ).toBe(true),
    );
  });

  test("an approval refused for whose it is says so, and the card stays", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, {
          answerable: true,
          items: [{ ...pending.items[0], expires_at: LATER }],
        }),
      [`POST /v1/sessions/${SESSION_ID}/answers`]: () =>
        apiError(403, "FORBIDDEN", "Forbidden", false, {
          reason_code: "member_approval_only",
        }),
    });
    fireEvent.click(await screen.findByRole("button", { name: /^허용: / }));
    expect(
      await screen.findByText(
        "이 승인은 멤버만 할 수 있습니다. 멤버에게 부탁하세요.",
        { exact: false },
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("article", { name: "Bash 도구 사용" }),
    ).toBeTruthy();
  });

  test("an answer taken whose parked turn a caller limit held back says both, after the card leaves", async () => {
    let open = [{ ...pending.items[0], expires_at: LATER }];
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: open }),
      [`POST /v1/sessions/${SESSION_ID}/answers`]: () => {
        open = [];
        return json(202, {
          receipt_id: RECEIPT_ID,
          receipt_status: "accepted",
          resumed: false,
          waiting_for: 0,
          refused: { reason_code: "caller_limited", dimension: "tool" },
        });
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: /^허용: / }));
    const said =
      "답을 보냈지만 멈춰 있던 턴은 이어지지 않았습니다. 이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 세션이 쓰는 도구를 쓸 수 없습니다";
    await waitFor(() =>
      expect(
        screen.queryByRole("article", { name: "Bash 도구 사용" }) === null,
      ).toBe(true),
    );
    expect((await screen.findByText(said)).tagName).toBe("OUTPUT");
    expect(screen.queryByText("답을 보냈습니다.")).toBeNull();
  });

  async function answerTheOnlyRequest(
    next: () => {
      readonly session: SessionDetail;
      readonly items: ListPendingRequestsResponse["items"];
    },
  ) {
    const user = await setupUser();
    let session: SessionDetail = detail;
    let open: ListPendingRequestsResponse["items"] = [
      { ...pending.items[0], expires_at: LATER },
    ] as ListPendingRequestsResponse["items"];
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      // May answer but not write: with no message box to go on to, the
      // keyboard lands on the notice.
      "GET /v1/auth/me": () =>
        json(200, me(["sessions:read", "sessions:approve"], "member")),
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, session),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: open }),
      [`POST /v1/sessions/${SESSION_ID}/answers`]: () => {
        open = [];
        session = { ...detail, status: "running" };
        return receiptAccepted();
      },
    });
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    const allow = await screen.findByRole("button", { name: /^허용: / });
    allow.focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("답을 보냈습니다."),
    );
    // Still running on the answer: the notice holds.
    act(() => stream.emit("ev_1", "status", { phase: "running" }));
    await waitFor(() => expect(pageHead().textContent).toContain("진행 중"));
    expect(screen.getByText("답을 보냈습니다.")).toBeTruthy();
    ({ session, items: open } = next());
    act(() => stream.emit("ev_2", "status", { phase: "idle" }));
    // The stream batches its refetches; let the reads land.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 500)));
    await waitFor(() =>
      expect(screen.queryByText("답을 보냈습니다.")).toBeNull(),
    );
  }

  test("the sent notice leaves once the run it started ends, handing the keyboard to the list's title", async () => {
    await answerTheOnlyRequest(() => ({
      session: { ...detail, status: "idle", current_turn_id: null },
      items: [],
    }));
    expect(document.activeElement === document.body).toBe(false);
    expect(document.activeElement?.textContent).toBe("답변 대기 요청");
    const title = document.activeElement as HTMLElement;
    // A window losing focus: the keyboard is still on the title.
    act(() => {
      title.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(title.isConnected).toBe(true);
    // Once the keyboard moves on, an empty list has no title left.
    act(() => title.blur());
    expect(waitingTitleShown()).toEqual(NO_TITLE);
  });

  // Booleans: a failing matcher that is handed a DOM node serialises the page.
  const waitingTitleShown = () => ({
    heading: screen.queryByRole("heading", { name: "답변 대기 요청" }) !== null,
    region: screen.queryByRole("region", { name: "답변 대기 요청" }) !== null,
    text: screen.queryByText("답변 대기 요청") !== null,
  });
  const NO_TITLE = { heading: false, region: false, text: false };

  test("the waiting requests' title leaves with the last of them", async () => {
    let open: ListPendingRequestsResponse["items"] = [
      { ...pending.items[0], expires_at: LATER },
    ] as ListPendingRequestsResponse["items"];
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: open }),
    });
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    await screen.findByRole("article", { name: "Bash 도구 사용" });
    expect(waitingTitleShown()).toEqual({
      heading: true,
      region: true,
      text: true,
    });
    // Expired or answered elsewhere: the server lists it no more.
    open = [];
    act(() => stream.emit("ev_1", "status", { phase: "idle" }));
    // The stream batches its refetches; let the reads land.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 500)));
    expect(
      screen.queryByRole("article", { name: "Bash 도구 사용" }) === null,
    ).toBe(true);
    expect(waitingTitleShown()).toEqual(NO_TITLE);
  });

  test("the sent notice leaves when a new request arrives, which takes the keyboard", async () => {
    const second = {
      ...pending.items[0],
      request_id: "req_2",
      tool: "Write",
      expires_at: LATER,
    } as ListPendingRequestsResponse["items"][number];
    await answerTheOnlyRequest(() => ({
      session: { ...detail, status: "needs_input" },
      items: [second],
    }));
    await waitFor(() =>
      expect(document.activeElement?.closest("article")?.textContent).toContain(
        "Write 도구 사용",
      ),
    );
  });

  test("after an answer the keyboard moves on to the next request", async () => {
    const user = await setupUser();
    const second = {
      ...pending.items[0],
      request_id: "req_2",
      tool: "Write",
      expires_at: LATER,
    };
    let open = [{ ...pending.items[0], expires_at: LATER }, second];
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: open }),
      [`POST /v1/sessions/${SESSION_ID}/answers`]: () => {
        open = [second];
        return receiptAccepted();
      },
    });
    const [allow] = await screen.findAllByRole("button", { name: /^허용: / });
    allow?.focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.queryByText("Bash 도구 사용")).toBeNull(),
    );
    await waitFor(() =>
      expect(document.activeElement?.closest("article")?.textContent).toContain(
        "Write 도구 사용",
      ),
    );
  });

  test("a card an event takes before its answer's receipt stays until the receipt, then focus moves on", async () => {
    const user = await setupUser();
    const second = {
      ...pending.items[0],
      request_id: "req_2",
      tool: "Write",
      expires_at: LATER,
    };
    let open = [{ ...pending.items[0], expires_at: LATER }, second];
    let release!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let posted = false;
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: open }),
      [`POST /v1/sessions/${SESSION_ID}/answers`]: () => {
        posted = true;
        return held;
      },
    });
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    const [allow] = await screen.findAllByRole("button", { name: /^허용: / });
    allow?.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(posted).toBe(true));
    open = [second];
    act(() => stream.emit("ev_1", "status", { phase: "running" }));
    // waitFor's polling starves the refetch while the answer is held, so the
    // test waits on the clock instead.
    await letPass(500);
    expect(shownText("Bash 도구 사용")).toBe(true);
    expect(document.activeElement === allow).toBe(true);
    await act(async () => release(receiptAccepted()));
    await waitFor(() => expect(shownText("Bash 도구 사용")).toBe(false));
    expect(document.activeElement?.closest("article")?.textContent).toContain(
      "Write 도구 사용",
    );
  });

  test("an answer refused after an event took its card still says why", async () => {
    const user = await setupUser();
    let open = [{ ...pending.items[0], expires_at: LATER }];
    let release!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let posted = false;
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: open }),
      [`POST /v1/sessions/${SESSION_ID}/answers`]: () => {
        posted = true;
        return held;
      },
    });
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    const allow = await screen.findByRole("button", { name: /^허용: / });
    allow.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(posted).toBe(true));
    open = [];
    act(() => stream.emit("ev_1", "status", { phase: "running" }));
    // As above, the clock instead of waitFor while the answer is held.
    await letPass(500);
    expect(shownText("Bash 도구 사용")).toBe(true);
    await act(async () =>
      release(apiError(409, "REQUEST_EXPIRED", "request expired")),
    );
    expect(
      await screen.findByText("이미 답했거나 만료되었거나 닫힌 요청입니다."),
    ).toBeTruthy();
  });

  test("a denial goes at one press, and an expired request says why it was refused", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, {
          answerable: true,
          items: [{ ...pending.items[0], expires_at: LATER }],
        }),
      [`POST /v1/sessions/${SESSION_ID}/answers`]: () =>
        apiError(409, "REQUEST_EXPIRED", "request expired"),
    });
    fireEvent.click(await screen.findByRole("button", { name: /^거절: / }));
    expect(
      await screen.findByText("이미 답했거나 만료되었거나 닫힌 요청입니다."),
    ).toBeTruthy();
    expect(api.calls.find((call) => call.method === "POST")?.body).toEqual({
      request_id: "req_1",
      kind: "permission",
      action: "deny",
    });
  });

  test("answers a question with the picked option", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, {
          answerable: true,
          items: [
            {
              kind: "question",
              request_id: "req_q",
              turn_id: "1",
              attempt_id: "att_1",
              created_at: AT,
              expires_at: LATER,
              questions: [
                {
                  question_id: "q1",
                  prompt: "Which branch?",
                  options: [
                    { option_id: "main", label: "main" },
                    { option_id: "dev", label: "dev" },
                  ],
                  multi_select: false,
                  allow_free_text: false,
                },
              ],
            },
          ],
        }),
      [`POST /v1/sessions/${SESSION_ID}/answers`]: receiptAccepted,
    });
    fireEvent.click(await screen.findByRole("button", { name: "dev" }));
    await waitFor(() =>
      expect(api.calls.find((call) => call.method === "POST")?.body).toEqual({
        request_id: "req_q",
        kind: "question",
        answers: [{ question_id: "q1", selected_option_ids: ["dev"] }],
      }),
    );
  });

  test("interrupts the running turn and shows the stop the stream reports", async () => {
    const user = await setupUser();
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailRoutes,
      [`POST /v1/sessions/${SESSION_ID}/interrupt`]: receiptAccepted,
    });
    (await screen.findByRole("button", STOP)).focus();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByText(
        "요청을 보냈습니다. 바뀐 상태는 대화 끝에 보입니다.",
      ),
    ).toBeTruthy();
    const post = api.calls.find((call) => call.method === "POST");
    expect(post?.path).toBe(`/v1/sessions/${SESSION_ID}/interrupt`);
    expect(post?.body).toEqual({ target_turn_id: "1" });

    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    act(() => stream.emit("ev_1", "status", { phase: "interrupting" }));
    await waitFor(() =>
      expect(
        screen
          .getByRole("list", { name: "이벤트" })
          .parentElement?.querySelector("output.sr-only")?.textContent,
      ).toBe("멈추는 중"),
    );
  });

  test("whoever may not control the session is told that the stop is of the running work alone", async () => {
    const user = await setupUser();
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () =>
        json(200, { ...detail, controllable: false }),
      [`POST /v1/sessions/${SESSION_ID}/interrupt`]: receiptAccepted,
    });
    await user.click(await screen.findByRole("button", STOP));
    expect(
      await screen.findByText(
        "요청을 보냈습니다. 하던 작업만 멈춥니다. 다른 사람의 글이나 다른 일이 오면 다시 움직일 수 있습니다. 이어서 하려면 메시지를 보내세요.",
      ),
    ).toBeTruthy();
  });

  test("the composer's button stops the work while the field is empty, and sends once something is typed", async () => {
    const user = await setupUser();
    const { api } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`POST /v1/sessions/${SESSION_ID}/messages`]: () =>
        json(202, {
          turn_id: "2",
          receipt_id: RECEIPT_ID,
          receipt_status: "accepted",
        }),
    });
    await screen.findByRole("button", STOP);
    expect(screen.queryByRole("button", { name: "보내기" })).toBeNull();
    const field = screen.getByRole("textbox", { name: "다음 지시" });
    // Enter in an empty field stops nothing.
    await user.type(field, "{Enter}");
    expect(posts(api)).toEqual([]);
    await user.type(field, "잠깐");
    expect(screen.queryByRole("button", STOP)).toBeNull();
    await user.click(screen.getByRole("button", { name: "보내기" }));
    await screen.findByRole("button", STOP);
    expect(posts(api).map((call) => call.path)).toEqual([
      `/v1/sessions/${SESSION_ID}/messages`,
    ]);
  });

  test("a refused stop says why under the field and can be pressed again", async () => {
    const user = await setupUser();
    const { api } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`POST /v1/sessions/${SESSION_ID}/interrupt`]: () =>
        apiError(409, "TURN_NOT_STARTED", "not started"),
    });
    await user.click(await screen.findByRole("button", STOP));
    await screen.findByText("이 턴은 아직 시작 전이라 멈출 것이 없습니다.");
    await user.click(screen.getByRole("button", STOP));
    await waitFor(() => expect(posts(api)).toHaveLength(2));
  });

  test("whoever may control but not write can stop the work", async () => {
    const user = await setupUser();
    const { api } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      "GET /v1/auth/me": () =>
        json(200, me(["sessions:read", "sessions:control"], "member")),
      [`POST /v1/sessions/${SESSION_ID}/interrupt`]: receiptAccepted,
    });
    await user.click(await screen.findByRole("button", STOP));
    await waitFor(() => expect(posts(api)).toHaveLength(1));
  });

  test("when the stopped work ends, the keyboard goes on in the field", async () => {
    const user = await setupUser();
    let state = { ...detail };
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, state),
      [`POST /v1/sessions/${SESSION_ID}/interrupt`]: () => {
        state = { ...detail, status: "idle", current_turn_id: null };
        return receiptAccepted();
      },
    });
    (await screen.findByRole("button", STOP)).focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("button", { name: "보내기" });
    expect(document.activeElement?.tagName).toBe("TEXTAREA");
  });

  test("work left running behind an ended turn is told and stopped, and is said to have stopped only once it has", async () => {
    const user = await setupUser();
    const idle = { ...detail, status: "idle", current_turn_id: null };
    let state: object = {
      ...idle,
      background_work: { turn_id: "1", stopping: false },
    };
    const { api, services } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, state),
      [`POST /v1/sessions/${SESSION_ID}/interrupt`]: () => {
        state = { ...idle, background_work: { turn_id: "1", stopping: true } };
        return receiptAccepted();
      },
    });
    const stop = await screen.findByRole("button", STOP);
    screen.getByText("배경 작업을 하고 있습니다.");
    await user.click(stop);
    await screen.findByText("배경 작업을 멈추는 중입니다.");
    await user.click(screen.getByRole("button", STOP));
    expect(posts(api).map(({ body }) => body)).toEqual([
      { target_turn_id: "1" },
    ]);

    state = { ...idle, background_work: null };
    await act(() => services.queryClient.refetchQueries());
    await screen.findByRole("button", { name: "보내기" });
    expect(screen.queryByText(/배경 작업을/)).toBeNull();
  });

  test("a screen reader hears the state the screen shows, not the last event's own words", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () =>
        json(200, {
          ...detail,
          status: "idle",
          state: "background",
          current_turn_id: null,
          background_work: { turn_id: "1", stopping: false },
        }),
    });
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    act(() => stream.emit("ev_1", "status", { phase: "idle" }));
    const heard = () =>
      screen
        .getByRole("list", { name: "이벤트" })
        .parentElement?.querySelector("output.sr-only")?.textContent;
    await waitFor(() => expect(heard()).toBe("배경 작업 중"));
  });

  test("a server that does not say what runs in the background offers no stop of it", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () =>
        json(200, {
          ...detail,
          status: "idle",
          current_turn_id: null,
          durability: {
            ...detail.durability,
            checkpoint_pending_reason: "background_writer",
          },
        }),
    });
    await screen.findByRole("button", { name: "보내기" });
    expect(screen.queryByRole("button", STOP)).toBeNull();
  });

  test("after a pause the keyboard lands on resume", async () => {
    const user = await setupUser();
    let state = { ...detail };
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, state),
      [`POST /v1/sessions/${SESSION_ID}/pause`]: () => {
        state = {
          ...detail,
          admission_state: "paused",
          status: "idle",
          current_turn_id: null,
        };
        return receiptAccepted();
      },
    });
    const pause = await screen.findByRole("button", { name: "일시 정지" });
    pause.focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "일시 정지" })).toBeNull(),
    );
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("다시 시작"),
    );
    // The notice points at the status that actually changed.
    expect(
      screen.getByText("요청을 보냈습니다. 바뀐 상태는 대화 끝에 보입니다."),
    ).toBeTruthy();
    expect(pageHead().textContent).toContain("상태: 멈춤");
  });

  test.each([
    ["given up", []],
    ["held on a lapsed request", [{ ...pending.items[0], expired: true }]],
  ])("a wait %s reads as at rest, not as a person's stop", async (_, items) => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () =>
        json(200, {
          ...detail,
          admission_state: "paused",
          pause_reason: "awaiting_input",
          status: "idle",
          current_turn_id: null,
        }),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { ...pending, items }),
    });
    await waitFor(() =>
      expect(pageHead().textContent).toContain("상태: 쉬는 중"),
    );
  });

  test("after resume the keyboard waits out resuming on the outcome and lands on pause, never on terminate", async () => {
    const user = await setupUser();
    let state = {
      ...detail,
      admission_state: "paused",
      status: "idle",
      current_turn_id: null,
    };
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, state),
      [`POST /v1/sessions/${SESSION_ID}/resume`]: () => {
        state = { ...state, admission_state: "resuming" };
        return receiptAccepted();
      },
    });
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    const resume = await screen.findByRole("button", { name: "다시 시작" });
    resume.focus();
    await user.keyboard("{Enter}");
    // While resuming terminate is the only button; Enter there would open
    // its dialog.
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "다시 시작" })).toBeNull(),
    );
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe(
        "요청을 보냈습니다. 바뀐 상태는 대화 끝에 보입니다.",
      ),
    );
    state = { ...detail, current_turn_id: null };
    act(() => stream.emit("ev_1", "status", { phase: "idle" }));
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("일시 정지"),
    );
  });

  test("a resume taken whose parked turn a caller limit held back says both", async () => {
    const user = await setupUser();
    let state = {
      ...detail,
      admission_state: "paused",
      status: "idle",
      current_turn_id: null,
    };
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, state),
      [`POST /v1/sessions/${SESSION_ID}/resume`]: () => {
        state = { ...state, admission_state: "resuming" };
        return json(202, {
          receipt_id: RECEIPT_ID,
          receipt_status: "accepted",
          refused: { reason_code: "caller_limited", dimension: "repository" },
        });
      },
    });
    await user.click(await screen.findByRole("button", { name: "다시 시작" }));
    expect(
      await screen.findByText(
        "요청은 받았지만 멈춰 있던 턴은 이어지지 않았습니다. 이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 저장소로는 시작할 수 없습니다",
      ),
    ).toBeTruthy();
  });

  test("a viewer who may not control the session can stop its turn, and is told who may do the rest", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () =>
        json(200, { ...detail, controllable: false }),
    });
    for (const button of [
      await screen.findByRole("button", { name: "일시 정지" }),
      await sessionCommand("새로 시작"),
      await sessionCommand("세션 종료"),
    ]) {
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(
        document.getElementById(button.getAttribute("aria-describedby") ?? "")
          ?.textContent,
      ).toBe(
        "세션을 시작한 사람이나 이 에이전트의 담당 팀과 관리자가 할 수 있습니다.",
      );
    }
    await (await setupUser()).keyboard("{Escape}");
    const stop = await screen.findByRole("button", STOP);
    expect(stop.getAttribute("aria-disabled")).toBeNull();
  });

  test("whoever started a session they may now only view still stops it, and is told why they may do nothing else", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () =>
        json(200, { ...detail, controllable: true, view_only: true }),
    });
    for (const button of [
      await screen.findByRole("button", { name: "일시 정지" }),
      await sessionCommand("세션 종료"),
    ]) {
      expect(button.getAttribute("aria-disabled")).toBeNull();
    }
    const restart = await sessionCommand("새로 시작");
    expect(restart.getAttribute("aria-disabled")).toBe("true");
    expect(
      document.getElementById(restart.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe(
      "지금 볼 수 없는 기억 폴더를 읽은 세션이라 이 세션을 바꿀 수 없습니다.",
    );
    await (await setupUser()).keyboard("{Escape}");
    // Its turn is running: the message box is off, and stops it.
    expect(screen.getByRole("button", STOP)).toBeTruthy();
    const box = document.querySelector("[data-slot=composer]");
    expect(box?.querySelector("textarea")?.disabled).toBe(true);
    expect(box?.textContent).toContain(
      "지금 볼 수 없는 기억 폴더를 읽은 세션이라 읽기만 할 수 있습니다.",
    );
  });

  test("one it is shared with to view has nothing on the screen to send, stop or end it with, and is told so", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () =>
        json(200, { ...detail, controllable: false, view_only: true }),
    });
    await waitFor(() =>
      expect(
        document.querySelector("[data-slot=carry-on]")?.textContent,
      ).toContain("공유받은 세션이라 읽기만 할 수 있습니다."),
    );
    expect(document.querySelectorAll("[data-slot=composer]")).toHaveLength(0);
    expect(screen.queryAllByRole("button", STOP)).toHaveLength(0);
    expect(screen.queryAllByRole("button", { name: "일시 정지" })).toHaveLength(
      0,
    );
    const menu = screen.queryByRole("button", { name: "세션 메뉴" });
    if (menu) await (await setupUser()).click(menu);
    expect(
      screen
        .queryAllByRole("menuitem")
        .map((item) => item.textContent)
        .filter((text) => /종료|새로 시작|제목/.test(text ?? "")),
    ).toEqual([]);
  });

  test("a running command keeps its button focused and takes no second press", async () => {
    const user = await setupUser();
    let posts = 0;
    let release!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailRoutes,
      [`POST /v1/sessions/${SESSION_ID}/pause`]: () => {
        posts += 1;
        return held;
      },
    });
    const pause = await screen.findByRole("button", { name: "일시 정지" });
    pause.focus();
    await user.keyboard("{Enter}");
    // The clock instead of waitFor while the command is held, as above.
    await letPass(300);
    expect(pause.getAttribute("aria-disabled")).toBe("true");
    expect(pause.hasAttribute("disabled")).toBe(false);
    expect(document.activeElement).toBe(pause);
    await user.keyboard("{Enter}");
    await letPass(300);
    expect(posts).toBe(1);
    await act(async () => release(receiptAccepted()));
  });

  test("a refused command does not take the keyboard back on a later change", async () => {
    const user = await setupUser();
    let state = { ...detail };
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, state),
      [`POST /v1/sessions/${SESSION_ID}/pause`]: () =>
        apiError(409, "PAUSE_COMMITTING", "pause committing"),
    });
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    const pause = await screen.findByRole("button", { name: "일시 정지" });
    pause.focus();
    await user.keyboard("{Enter}");
    await letPass(300);
    // The reader moves on; the turn ending later changes the controls.
    (document.activeElement as HTMLElement | null)?.blur();
    state = { ...detail, current_turn_id: null };
    act(() => stream.emit("ev_1", "status", { phase: "idle" }));
    await letPass(500);
    expect(screen.queryByRole("button", STOP)).toBeNull();
    expect(document.activeElement?.tagName).toBe("BODY");
  });

  test.each([
    [
      "ko",
      "세션 종료",
      "이 세션을 종료할까요?",
      "에이전트가 하던 일을 멈추고 세션을 닫습니다. 기록은 남습니다. 이미 밖에서 한 일(커밋·푸시 등)은 되돌리지 않습니다.",
    ],
    [
      "en",
      "End session",
      "End this session?",
      "Stops the agent and closes the session. The record stays. Nothing it already did outside (commits, pushes) is undone.",
    ],
    [
      "ja",
      "セッションを終了",
      "このセッションを終了しますか？",
      "エージェントの作業を止めてセッションを閉じます。記録は残ります。すでに外部で行った操作（コミット・プッシュなど）は元に戻りません。",
    ],
  ] as const)(
    "the end dialog says end the session and that the record stays: %s",
    async (locale, end, title, body) => {
      const user = await setupUser();
      renderAt(`/sessions/${SESSION_ID}?tab=info`, detailRoutes, locale);
      await user.click(await sessionCommand(end));
      const dialog = await screen.findByRole("alertdialog", { name: title });
      expect(dialog.textContent).toContain(body);
      expect(within(dialog).getByRole("button", { name: end })).toBeTruthy();
    },
  );

  test("terminating asks first and sends the session's revision", async () => {
    const user = await setupUser();
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailRoutes,
      [`POST /v1/sessions/${SESSION_ID}/terminate`]: () =>
        json(202, TERMINATE_ACCEPTED),
    });
    await user.click(await sessionCommand("세션 종료"));
    // It stops a running session, so it is announced as an alert.
    const dialog = await screen.findByRole("alertdialog", {
      name: "이 세션을 종료할까요?",
    });
    expect(api.calls.some((call) => call.method === "POST")).toBe(false);
    await user.click(within(dialog).getByRole("button", { name: "세션 종료" }));
    await waitFor(() =>
      expect(api.calls.find((call) => call.method === "POST")?.body).toEqual({
        expected_revision: 3,
        expected_admission_state: "active",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  test("starting over sends no body, and reports it done where its line in the chat can't be read", async () => {
    const user = await setupUser();
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailRoutes,
      [`POST /v1/sessions/${SESSION_ID}/restart`]: () =>
        json(200, {
          interrupted: true,
          cancelled_turn_count: 1,
          closed: false,
        }),
    });
    await user.click(await sessionCommand("새로 시작"));
    await waitFor(() =>
      expect(
        api.calls
          .filter((call) => call.method === "POST")
          .map((call) => [call.path, call.body]),
      ).toEqual([[`/v1/sessions/${SESSION_ID}/restart`, null]]),
    );
    expect(
      await screen.findByText(
        "새로 시작했습니다. 앞 대화는 이어받지 않고, 저장한 작업 파일은 그대로입니다. 할 일을 다시 보내 주세요.",
      ),
    ).toBeTruthy();
  });

  test("a terminate dialog opened on a running session sends the admission it showed, even after the session moved to recovery", async () => {
    const user = await setupUser();
    let state = { ...detail };
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, state),
      [`POST /v1/sessions/${SESSION_ID}/terminate`]: () =>
        apiError(409, "REVISION_CONFLICT", "admission moved"),
    });
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    await user.click(await sessionCommand("세션 종료"));
    const dialog = await screen.findByRole("alertdialog", {
      name: "이 세션을 종료할까요?",
    });
    const reads = () =>
      api.calls.filter(
        (call) =>
          call.method === "GET" && call.path === `/v1/sessions/${SESSION_ID}`,
      ).length;
    const before = reads();
    state = {
      ...detail,
      status: "failed",
      admission_state: "recovery_required",
      current_turn_id: null,
    } as SessionDetail;
    act(() => stream.emit("ev_1", "status", { phase: "failed" }));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    // Confirm only once the screen shows the new admission.
    expect((await screen.findAllByText("확인 필요")).length).toBeGreaterThan(0);
    // The dialog keeps the promise it made when it opened.
    expect(dialog.textContent).toContain("기록은 남습니다");
    await user.click(within(dialog).getByRole("button", { name: "세션 종료" }));
    await waitFor(() =>
      expect(
        api.calls
          .filter((call) => call.method === "POST")
          .map((call) => call.body),
      ).toEqual([{ expected_revision: 3, expected_admission_state: "active" }]),
    );
  });

  test("a terminate whose button left before the receipt hands the keyboard to its outcome", async () => {
    const user = await setupUser();
    let state = { ...detail };
    let release!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let posted = false;
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, state),
      [`POST /v1/sessions/${SESSION_ID}/terminate`]: () => {
        posted = true;
        return held;
      },
    });
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    (await sessionCommand("세션 종료")).focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("alertdialog", {
      name: "이 세션을 종료할까요?",
    });
    within(dialog).getByRole("button", { name: "세션 종료" }).focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(posted).toBe(true));
    state = { ...detail, admission_state: "stopping", current_turn_id: null };
    act(() => stream.emit("ev_1", "status", { phase: "running" }));
    // The clock instead of waitFor while the command is held, as above.
    await letPass(500);
    // The dialog's opener left with the menu's last command.
    expect(
      screen.queryByRole("button", { name: "세션 메뉴", hidden: true }),
    ).toBeNull();
    await act(async () => release(json(202, TERMINATE_ACCEPTED)));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe(
        "요청을 보냈습니다. 바뀐 상태는 대화 끝에 보입니다.",
      ),
    );
  });

  test("a message sent with Ctrl+Enter shows in the chat before any event, its notice only announced", async () => {
    const user = await setupUser();
    const queued = {
      turn_id: "2",
      session_id: SESSION_ID,
      status: "queued",
      message: "next step",
      channel: "web",
      created_by: { user_id: USER_ID, display_name: "Demo Owner" },
      slack_permalink: null,
      terminal_reason: null,
      checkpoint_revision: null,
      created_at: AT,
      started_at: null,
      ended_at: null,
    };
    let turns: (typeof queued)[] = [];
    const { api } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, { items: turns, next_cursor: null }),
      [`POST /v1/sessions/${SESSION_ID}/messages`]: () => {
        turns = [queued];
        return json(202, {
          turn_id: "2",
          receipt_id: RECEIPT_ID,
          receipt_status: "accepted",
        });
      },
    });
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    await screen.findByText("Bash 도구 사용");
    await user.click(await screen.findByRole("textbox", { name: "다음 지시" }));
    await user.keyboard("next step{Control>}{Enter}{/Control}");
    // No worker has started the turn, so no event names it.
    const bubble = (
      await within(screen.getByRole("list", { name: "이벤트" })).findByText(
        "next step",
      )
    ).closest("[data-slot='chat-message']");
    expect(bubble?.getAttribute("data-side")).toBe("self");
    const notice = await screen.findByText("메시지를 보냈습니다.");
    expect(notice.tagName).toBe("OUTPUT");
    expect(notice.classList.contains("sr-only")).toBe(true);
    const post = api.calls.find((call) => call.method === "POST");
    expect(post?.path).toBe(`/v1/sessions/${SESSION_ID}/messages`);
    expect(post?.body).toEqual({ message: "next step", mode: "enqueue" });
    expect(
      (
        screen.getByRole("textbox", {
          name: "다음 지시",
        }) as HTMLTextAreaElement
      ).value,
    ).toBe("");
  });

  /** Sends by mouse and holds the receipt; focus has left the send button. */
  async function sendHeldByMouse(routes: Parameters<typeof renderAt>[1] = {}) {
    const user = await setupUser();
    let release!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      ...routes,
      [`POST /v1/sessions/${SESSION_ID}/messages`]: () => held,
    });
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    await screen.findByText("Bash 도구 사용");
    await user.click(await screen.findByRole("textbox", { name: "다음 지시" }));
    await user.keyboard("next step");
    const send = screen.getByRole("button", { name: "보내기" });
    await user.click(send);
    // The clock instead of waitFor while the command is held, as above.
    await letPass(300);
    expect((send as HTMLButtonElement).disabled).toBe(true);
    // Chrome drops focus from a button that turns disabled. The DOM here
    // neither does that nor blurs a disabled button, but it does fall back
    // to the page when the focused element is removed.
    const stand = send.parentElement?.appendChild(
      document.createElement("input"),
    );
    stand?.focus();
    stand?.remove();
    expect(document.activeElement?.tagName).toBe("BODY");
    const answer = (response: Response) => act(async () => release(response));
    const accept = async () => {
      await answer(
        json(202, {
          turn_id: "2",
          receipt_id: RECEIPT_ID,
          receipt_status: "accepted",
        }),
      );
      expect(await screen.findByText("메시지를 보냈습니다.")).toBeTruthy();
    };
    return { accept, answer };
  }

  test("a message sent by mouse gives the keyboard back to the field", async () => {
    const { accept } = await sendHeldByMouse();
    await accept();
    expect(
      document.activeElement ===
        screen.getByRole("textbox", { name: "다음 지시" }),
    ).toBe(true);
  });

  test("a send in flight is not sent twice, by button or by Enter", async () => {
    const user = await setupUser();
    let posts = 0;
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`POST /v1/sessions/${SESSION_ID}/messages`]: () => {
        posts += 1;
        return new Promise<Response>(() => {});
      },
    });
    await user.click(await screen.findByRole("textbox", { name: "다음 지시" }));
    await user.keyboard("next step");
    await user.click(screen.getByRole("button", { name: "보내기" }));
    await waitFor(() => expect(posts).toBe(1));
    await user.click(screen.getByRole("textbox", { name: "다음 지시" }));
    await user.keyboard("{Enter}");
    const send = screen.getByRole("button", { name: "보내기" });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    await user.click(send);
    await letPass(100);
    expect(posts).toBe(1);
  });

  test("a reader who clicked elsewhere while sending keeps their place", async () => {
    const { accept } = await sendHeldByMouse();
    fireEvent.pointerDown(document.body);
    await accept();
    expect(document.activeElement?.tagName).toBe("BODY");
  });

  /** Sends, then the session pauses before the receipt comes back. */
  async function sendThenPause() {
    let state = { ...detail };
    const held = await sendHeldByMouse({
      [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, state),
    });
    state = { ...detail, admission_state: "paused", current_turn_id: null };
    act(() => stream.emit("ev_1", "status", { phase: "idle" }));
    await waitFor(() =>
      expect(
        (
          screen.getByRole("textbox", {
            name: "다음 지시",
          }) as HTMLTextAreaElement
        ).disabled,
      ).toBe(true),
    );
    return held;
  }

  test("a message accepted after the session paused hands the keyboard to its notice", async () => {
    const { accept } = await sendThenPause();
    await accept();
    const notice = document.activeElement as HTMLElement;
    expect(notice.textContent).toBe("메시지를 보냈습니다.");
    // Focus lands on it, so it is drawn.
    expect(notice.classList.contains("sr-only")).toBe(false);
  });

  test("a message refused after the session paused says why on the notice it focuses", async () => {
    const { answer } = await sendThenPause();
    await answer(apiError(409, "SESSION_PAUSED", "session paused"));
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe(
        "일시 정지된 세션입니다.",
      ),
    );
    // Said once, on the notice, not again under the field.
    expect(screen.getAllByText("일시 정지된 세션입니다.")).toHaveLength(1);
  });

  /** The session paused, by the platform's park or by a person. */
  const pausedRoutes = (pause_reason: "awaiting_input" | null) => ({
    ...detailWith({
      admission_state: "paused",
      pause_reason,
      status: "idle",
      current_turn_id: null,
    }),
  });
  const messageField = async () =>
    (await screen.findByRole("textbox", {
      name: "다음 지시",
    })) as HTMLTextAreaElement;

  test("a session paused to wait for an answer takes a message, and says the answer goes first", async () => {
    renderAt(`/sessions/${SESSION_ID}`, pausedRoutes("awaiting_input"));
    expect((await messageField()).disabled).toBe(false);
    expect(
      screen.getByText(
        /요청에 답하면 그 답을 먼저 반영한 뒤 이 메시지를 처리합니다/,
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText("멈춘 세션입니다. 다시 시작한 뒤 보내세요."),
    ).toBeNull();
  });

  test("a session a person paused takes no message", async () => {
    renderAt(`/sessions/${SESSION_ID}`, pausedRoutes(null));
    expect((await messageField()).disabled).toBe(true);
    expect(
      screen.getByText(
        "세션이 멈춰 있어 메시지를 받지 않습니다. 세션이 다시 이어지면 쓸 수 있습니다.",
      ),
    ).toBeTruthy();
    // It has not ended, so it is not told apart from one that has.
    expect(
      screen.queryByText("멈춘 세션입니다. 다시 시작한 뒤 보내세요."),
    ).toBeNull();
  });

  test.each([
    ["stopping", "ko", "멈추는 중입니다. 멈춘 뒤에 다시 시작해 보내세요."],
    [
      "stopping",
      "en",
      "This session is stopping. Once it has stopped, resume it, then send.",
    ],
    ["stopping", "ja", "停止中です。停止してから再開して送ってください。"],
    ["stopped", "ko", "멈춘 세션입니다. 다시 시작한 뒤 보내세요."],
    ["stopped", "en", "This session is stopped. Resume it, then send."],
    ["stopped", "ja", "停止したセッションです。再開してから送ってください。"],
  ] as const)(
    "a %s session says when a message can go, in %s",
    async (admission_state, locale, text) => {
      renderAt(
        `/sessions/${SESSION_ID}`,
        detailWith({
          admission_state,
          status: admission_state === "stopped" ? "stopped" : "running",
          current_turn_id: null,
        }),
        locale,
      );
      expect(await screen.findByText(text)).toBeTruthy();
    },
  );

  test.each([
    [
      "can be taken back",
      ["resume", "terminate"],
      "ko",
      "멈추는 중입니다. 메시지를 보내려면 다시 시작하세요.",
    ],
    [
      "can be taken back",
      ["resume", "terminate"],
      "en",
      "This session is stopping. To send a message, resume it.",
    ],
    [
      "can be taken back",
      ["resume", "terminate"],
      "ja",
      "停止中です。メッセージを送るには、再開してください。",
    ],
    [
      "can only finish",
      ["terminate"],
      "ko",
      "멈추는 중입니다. 멈춘 뒤에 다시 시작해 보내세요.",
    ],
  ] as const)(
    "the message box of a session whose pause %s says it is stopping: %p, in %s",
    async (_pause, available_actions, locale, text) => {
      renderAt(
        `/sessions/${SESSION_ID}`,
        detailWith({
          admission_state: "pausing",
          status: "running",
          current_turn_id: null,
          available_actions,
        }),
        locale,
      );
      expect(await screen.findByText(text)).toBeTruthy();
    },
  );

  test("a stopped session offers resume and takes no message", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailWith({
        admission_state: "stopped",
        status: "stopped",
        current_turn_id: null,
      }),
    });
    expect(
      await screen.findByRole("button", { name: "다시 시작" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", STOP)).toBeNull();
    expect(
      (
        (await screen.findByRole("textbox", {
          name: "다음 지시",
        })) as HTMLTextAreaElement
      ).disabled,
    ).toBe(true);
    expect(
      screen.getByText("멈춘 세션입니다. 다시 시작한 뒤 보내세요."),
    ).toBeTruthy();
  });

  test("a key without the scopes sees the request without its answers, each other action disabled, and why", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailRoutes,
      "GET /v1/auth/me": () => json(200, me(["sessions:read"], "member")),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, {
          answerable: true,
          items: [{ ...pending.items[0], expires_at: LATER }],
        }),
    });
    await screen.findByRole("article", { name: "Bash 도구 사용" });
    expect(answers()).toEqual([]);
    expect(
      screen.queryByText("나는 이 세션의 요청에 답할 수 있습니다."),
    ).toBeNull();
    const restart = within(await sessionMenu()).getByRole("menuitem", {
      name: "새로 시작",
      description: "워크스페이스의 멤버만 할 수 있습니다.",
    });
    expect(restart.getAttribute("aria-disabled")).toBe("true");
    await (await setupUser()).keyboard("{Escape}");
    // The composer's button is the send it cannot press, not a stop.
    expect(screen.queryByRole("button", STOP)).toBeNull();
    expect(screen.queryByText("할 수 있음")).toBeNull();
    expect(
      screen
        .getByRole("textbox", { name: "다음 지시" })
        .hasAttribute("disabled"),
    ).toBe(true);
    // Over the requests and by the composer.
    expect(
      screen.getAllByText("워크스페이스의 멤버만 할 수 있습니다.").length,
    ).toBeGreaterThanOrEqual(2);
  });

  test("someone who only sees the session through its share sees the request without its answers and why (94S-798)", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, {
          answerable: false,
          items: [{ ...pending.items[0], expires_at: LATER }],
        }),
    });
    await screen.findByRole("article", { name: "Bash 도구 사용" });
    expect(answers()).toEqual([]);
    expect(
      screen.getByText(
        "이 요청을 시킨 사람, 에이전트 관리자, 이 에이전트를 맡은 팀의 팀 멤버, 워크스페이스 오너만 답할 수 있습니다. 비공개 채널에서는 그 채널에 있는 사람만, DM에서는 시킨 사람만 답합니다.",
      ),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("textbox", { name: "다음 지시" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  test("each request is judged on its own: only the one the list marks answerable takes an answer", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, {
          answerable: false,
          items: [
            {
              ...pending.items[0],
              request_id: "req_left",
              expires_at: LATER,
              answerable: true,
            },
            {
              ...pending.items[0],
              request_id: "req_kept",
              expires_at: LATER,
              answerable: false,
            },
          ],
        }),
    });
    const why =
      "이 요청을 시킨 사람, 에이전트 관리자, 이 에이전트를 맡은 팀의 팀 멤버, 워크스페이스 오너만 답할 수 있습니다. 비공개 채널에서는 그 채널에 있는 사람만, DM에서는 시킨 사람만 답합니다.";
    const row = () => screen.findByRole("article", { name: "Bash 도구 사용" });
    expect(answers(await row())).toEqual([
      "거절: Bash 도구 사용",
      "허용: Bash 도구 사용",
    ]);
    expect(screen.queryByText(why)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "다음 요청" }));
    expect(answers(await row())).toEqual([]);
    // Said at the request it holds for, not over the list.
    expect(screen.getAllByText(why)).toHaveLength(1);
  });
});

describe("세션 상세 레이아웃", () => {
  test.each(["error", "loading"] as const)(
    "pending %s keeps the composer under the chat",
    async (state) => {
      renderAt(`/sessions/${SESSION_ID}`, {
        ...detailRoutes,
        [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
          state === "loading"
            ? new Promise<Response>(() => {})
            : json(500, {
                error: { code: "INTERNAL_ERROR", message: "pending failed" },
              }),
      });
      const composer = await screen.findByRole("textbox", {
        name: "다음 지시",
      });
      expect(composer.closest("aside")).toBeNull();
      if (state === "error")
        expect(
          await screen.findByRole("button", { name: "다시 시도" }),
        ).toBeTruthy();
      expect(
        screen.getAllByRole("textbox", { name: "다음 지시" }),
      ).toHaveLength(1);
      // Requests that could not be read are not reported as none.
      expect(document.body.textContent).not.toContain("기다리는 요청 없음");
    },
  );

  test("머리는 제목·상태 점·멈춤과 [⋯] 메뉴, 옆 칸 단추만 두고, 나머지 세션 조작은 그 메뉴에 있다", async () => {
    renderAt(`/sessions/${SESSION_ID}`, detailRoutes);
    const heading = await screen.findByRole("heading", { level: 1 });
    const header = pageHead();
    // The list it is in is the sidebar's, or a phone's way back.
    expect(screen.queryByRole("navigation", { name: "위치" })).toBeNull();
    // No title, so its short id.
    expect(heading.textContent).toBe(SESSION_ID.slice(0, 8));
    // The status is a dot and its words, not a pill.
    const status = header.querySelector("[data-axis]") as HTMLElement;
    expect(status.textContent).toBe("상태: 답변 대기");
    expect(status.querySelector("[data-slot=status-dot]") === null).toBe(false);
    expect(status.classList.contains("werft-status")).toBe(false);
    expect(
      within(header)
        .getAllByRole("button")
        .map(
          (button) => button.getAttribute("aria-label") ?? button.textContent,
        ),
    ).toEqual(["일시 정지", "세션 메뉴", "옆 칸 열기"]);
    // Below the wide layout it is the only way to the panel: hidden only from
    // lg up, where the panel stands beside the chat.
    const opener = within(header).getByRole("button", { name: "옆 칸 열기" });
    expect(opener.hasAttribute("hidden")).toBe(false);
    expect(
      [...opener.classList].filter((name) => name.endsWith("hidden")),
    ).toEqual(["lg:hidden"]);

    // The other commands are in the menu, and nowhere else.
    expect(
      within(await sessionMenu())
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["새로 시작", "세션 종료"]);
    expect(
      [...document.querySelectorAll<HTMLElement>("[data-action]")].map(
        (button) => button.dataset.action,
      ),
    ).toEqual(["pause"]);
    await (await setupUser()).keyboard("{Escape}");
    // The panel beside the chat is named for what it holds.
    expect(
      screen.getByRole("complementary", { name: "세션 정보" }).dataset.slot,
    ).toBe("detail-panel");
    const progress = await sessionProgress();
    await waitFor(() => expect(progress.textContent).toContain("<$0.01"));
  });

  test("상세 탭은 첫 메시지 줄을 두고, 시작은 표와 같은 시각 꼴로 적는다", async () => {
    const turnOf = (turn_id: string, message: string) => ({
      turn_id,
      session_id: SESSION_ID,
      status: "completed",
      message,
      channel: "web",
      created_by: null,
      slack_permalink: null,
      terminal_reason: null,
      checkpoint_revision: null,
      created_at: AT,
      started_at: AT,
      ended_at: AT,
    });
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailWith({ isolation_level: "standard" }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, {
          items: [
            turnOf("1", "웹훅 재시도를 고쳐 주세요"),
            turnOf("2", "다음 지시"),
          ],
          next_cursor: null,
        }),
    });
    const info = await sessionInfo();
    const labels = () =>
      [...info.querySelectorAll("dt")].map((term) => term.textContent);
    await waitFor(() =>
      expect(labels()).toEqual([
        "제목",
        "공개 범위",
        "시작",
        "비용",
        "세션 ID",
        "에이전트",
        "요청자",
        "시작 경로",
        "첫 메시지",
        "격리 수준",
        "토큰",
      ]),
    );
    // Four show at once; the rest is folded under them.
    expect(
      [...info.querySelectorAll("details dt")].map((term) => term.textContent),
    ).toEqual(labels().slice(4));
    const value = (label: string) =>
      [...info.querySelectorAll("dt")].find(
        (term) => term.textContent === label,
      )?.nextElementSibling as HTMLElement;
    expect(value("첫 메시지").textContent).toBe("웹훅 재시도를 고쳐 주세요");
    const started = value("시작").querySelector("time") as HTMLElement;
    expect(started.dataset.slot).toBe("table-time");
    expect(started.getAttribute("datetime")).toBe(detail.created_at);
  });

  test.each([
    [{ name: "결제-운영", is_private: false }, "Slack #결제-운영"],
    [{ name: null, is_private: true }, "Slack"],
    [null, "Slack"],
  ] as const)(
    "a Slack session names its channel %o in the head line and the details, not again over its message",
    async (slack_channel, words) => {
      renderAt(`/sessions/${SESSION_ID}?tab=info`, {
        ...detailWith({ channel: "slack", slack_channel }),
        [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
          json(200, {
            items: [
              {
                turn_id: "1",
                session_id: SESSION_ID,
                status: "completed",
                message: "슬랙 지시",
                channel: "slack",
                slack_channel,
                created_by: { user_id: OTHER_ID, display_name: "김도현" },
                slack_permalink: null,
                terminal_reason: null,
                checkpoint_revision: null,
                created_at: AT,
                started_at: AT,
                ended_at: AT,
              },
            ],
            next_cursor: null,
          }),
      });
      const info = await sessionInfo();
      const from = await waitFor(() => {
        const term = [...info.querySelectorAll("dt")].find(
          (dt) => dt.textContent === "시작 경로",
        );
        if (!term) throw new Error("no source row yet");
        return term.nextElementSibling as HTMLElement;
      });
      expect(from.textContent).toBe(words);
      const meta = document.querySelector(
        "[data-slot='session-meta']",
      ) as HTMLElement;
      expect(meta.textContent).toContain(`${words}에서 시작`);
      const asked = (
        await within(screen.getByRole("list", { name: "이벤트" })).findByText(
          "슬랙 지시",
        )
      ).closest("[data-slot='chat-message']") as HTMLElement;
      expect(asked.textContent).not.toContain("Slack");
    },
  );

  test("the head says who may see the session, not how many do", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailWith({ audience_count: 7 }),
      [`GET /v1/sessions/${SESSION_ID}/share`]: () =>
        json(200, {
          session_id: SESSION_ID,
          scope: "people",
          user_ids: [USER_ID],
          team_ids: [],
          revision: 0,
          updated_by: null,
          updated_at: null,
          audience_limited: false,
        }),
    });
    const meta = await sessionMeta();
    await waitFor(() => expect(meta.textContent).toContain("고른 사람"));
    expect(meta.textContent).not.toContain("7");
  });

  test.each([
    [
      {
        id: "0a000000-0000-4000-8000-0000000000c1",
        name: "주간 문의 요약",
        schedule_text: "every Wednesday at 14:00 (Asia/Tokyo)",
      },
      "루틴 · every Wednesday at 14:00 (Asia/Tokyo)에서 시작",
      "루틴 “주간 문의 요약”이 시작했습니다",
      false,
    ],
    [{ withheld: true }, "루틴에서 시작", "루틴이 시작했습니다", false],
    [{ withheld: true }, "루틴에서 시작", "삭제된 루틴이 시작했습니다", true],
  ] as const)(
    "a routine-opened session names its routine and opens with a centred start line, not the instruction text (%o)",
    async (routine_source, from, started, deleted) => {
      const turn = (turn_id: string, message: string, person: boolean) => ({
        turn_id,
        session_id: SESSION_ID,
        status: "completed",
        message,
        channel: "api",
        created_by: person
          ? { user_id: USER_ID, display_name: "정서윤" }
          : null,
        slack_permalink: null,
        terminal_reason: null,
        checkpoint_revision: null,
        created_at: turn_id === "1" ? AT : LATER,
        started_at: AT,
        ended_at: AT,
      });
      renderAt(`/sessions/${SESSION_ID}`, {
        ...detailWith({
          channel: "api",
          // Named or not, the routine is who asked.
          created_by: { user_id: USER_ID, display_name: "정서윤" },
          routine_source,
          ...(deleted ? { routine_deleted: true } : {}),
        }),
        [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
          json(200, {
            items: [
              turn("1", "Summarize last week's inquiries.", false),
              turn("2", "이번 주도 부탁해요", true),
              // A later message from a key names no person either.
              turn("3", "Also list the refunds.", false),
            ],
            next_cursor: null,
          }),
      });
      await waitFor(() => expect(stream.requests).toHaveLength(1));
      await act(async () => stream.open());
      const list = screen.getByRole("list", { name: "이벤트" });
      const line = await waitFor(() => {
        const found = list.querySelector<HTMLElement>(
          "[data-slot='session-inserted'] > summary",
        );
        if (!found) throw new Error("no routine line");
        return found;
      });
      expect(line.textContent).toMatch(new RegExp(`^${started} · `));
      expect(line.closest("[data-slot='chat-message']")).toBeNull();
      // The routine's own words are no bubble: its line opens to them.
      const words = within(list).getByText("Summarize last week's inquiries.");
      const fold = words.closest("details");
      expect(fold?.contains(line)).toBe(true);
      expect(fold?.open).toBe(false);
      expect(await within(list).findByText("이번 주도 부탁해요")).toBeTruthy();
      expect(
        await within(list).findByText("Also list the refunds."),
      ).toBeTruthy();
      expect(
        list.querySelectorAll("[data-slot='session-inserted']"),
      ).toHaveLength(1);
      const meta = document.querySelector(
        "[data-slot='session-meta']",
      ) as HTMLElement;
      expect(meta.textContent).toContain(
        deleted ? "요청 삭제된 루틴" : "요청 루틴",
      );
      expect(meta.textContent).not.toContain("정서윤");
      expect(meta.textContent).toContain(from);
      expect(meta.textContent).not.toContain("API에서 시작");
      // The details say the same two, and name nobody else.
      const info = document.querySelector("[data-slot='session-info']");
      const said = (label: string) =>
        [...(info?.querySelectorAll("dt") ?? [])].find(
          (name) => name.textContent === label,
        )?.nextElementSibling?.textContent;
      expect(said("요청자")).toBe(deleted ? "삭제된 루틴" : "루틴");
      expect(said("시작 경로")).toBe(from.replace("에서 시작", ""));
      // Centred, and a long name wraps inside the line.
      expect(line.className).toContain("text-center");
      expect(line.className).toContain("[overflow-wrap:anywhere]");
    },
  );

  // One of each kind of schedule: an English word left in is seen here.
  test.each([
    [
      { kind: "once", date: "2026-12-24", time: "01:42" },
      "2026-12-24 01:42 한 번",
    ],
    [{ kind: "daily", time: "09:00" }, "매일 09:00"],
    [{ kind: "weekdays", time: "09:00" }, "평일 09:00"],
    [{ kind: "weekly", days: [3], time: "14:00" }, "매주 수 14:00"],
    [{ kind: "monthly", day: 5, time: "09:00" }, "매월 5일 09:00"],
    [
      { kind: "every_hours", hours: 6, date: "2026-12-24", time: "09:00" },
      "2026-12-24 09:00부터 6시간마다",
    ],
  ] as const)(
    "the head says when a routine runs in the reader's language (%o)",
    async (schedule, words) => {
      renderAt(
        `/sessions/${SESSION_ID}`,
        detailWith({
          channel: "api",
          routine_source: {
            id: "0a000000-0000-4000-8000-0000000000c1",
            name: "주간 문의 요약",
            schedule_text: "Runs on a schedule",
          },
          routine_schedule: { schedule, time_zone: "Asia/Tokyo" },
        }),
      );
      const meta = await waitFor(() => {
        const found = document.querySelector("[data-slot='session-meta']");
        if (!found) throw new Error("no head line");
        return found;
      });
      expect(meta.textContent).toContain(
        `루틴 · ${words} (Asia/Tokyo)에서 시작`,
      );
    },
  );

  const once = { kind: "once", date: "2026-12-24", time: "01:42" };
  const weekly = { kind: "weekly", days: [3], time: "14:00" };
  test.each([
    ["en", once, "Once on 2026-12-24 at 01:42 (Asia/Tokyo)"],
    ["en", weekly, "Every Wed at 14:00 (Asia/Tokyo)"],
    ["ja", once, "2026-12-24 01:42 に1回（Asia/Tokyo）"],
    ["ja", weekly, "毎週 水 14:00（Asia/Tokyo）"],
  ] as const)(
    "the head words a routine's repeating and one-time schedule in %s (%o)",
    async (locale, schedule, words) => {
      renderAt(
        `/sessions/${SESSION_ID}`,
        detailWith({
          channel: "api",
          routine_source: {
            id: crypto.randomUUID(),
            name: "주간 문의 요약",
            schedule_text: "Runs on a schedule",
          },
          routine_schedule: { schedule, time_zone: "Asia/Tokyo" },
        }),
        locale,
      );
      await waitFor(() =>
        expect(
          document.querySelector("[data-slot='session-meta']")?.textContent,
        ).toContain(words),
      );
    },
  );

  test("a routine session whose first message a person wrote shows it as theirs, with no routine line", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailWith({
        routine_source: {
          id: "0a000000-0000-4000-8000-0000000000c1",
          name: "주간 문의 요약",
          schedule_text: "every Wednesday at 14:00 (Asia/Tokyo)",
        },
      }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, {
          items: [
            {
              turn_id: "1",
              session_id: SESSION_ID,
              status: "completed",
              message: "사람이 먼저 쓴 지시",
              channel: "web",
              created_by: { user_id: USER_ID, display_name: "정서윤" },
              slack_permalink: null,
              terminal_reason: null,
              checkpoint_revision: null,
              created_at: AT,
              started_at: AT,
              ended_at: AT,
            },
          ],
          next_cursor: null,
        }),
    });
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    const list = screen.getByRole("list", { name: "이벤트" });
    const said = await within(list).findByText("사람이 먼저 쓴 지시");
    expect(said.closest("[data-slot='chat-message']")).not.toBeNull();
    expect(list.querySelector("[data-slot='session-inserted']")).toBeNull();
  });

  test.each([
    ["결과물", ""],
    ["상세", "?tab=info"],
  ] as const)(
    "%s 탭: 대화 틀만 화면 높이를 쓰고, 768부터는 맨 위 줄 높이를 빼지 않으며 화면 밖으로 넘지 않는다",
    async (_, search) => {
      // The chat is always in the middle, whatever tab the panel holds.
      renderAt(`/sessions/${SESSION_ID}${search}`, detailRoutes);
      const heading = await screen.findByRole("heading", { level: 1 });
      const frame = heading.closest('[data-slot="page-frame"]') as HTMLElement;
      const classes = frame.className.split(" ");
      // Below md the phone's header line is still above the chat, with the tabs
      // and the bar at the foot where the shell has them.
      const narrow =
        "h-[calc(100dvh-var(--werft-layout-mobile-header-height)-var(--werft-shell-notice-h)-var(--werft-shell-tabs-h)-var(--werft-shell-foot))]";
      // From md the frame is the screen under the shell's notice and no
      // more: only the chat scrolls, never the page.
      const wide = "md:h-[calc(100dvh-var(--werft-shell-notice-h))]";
      expect(classes.includes(narrow)).toBe(true);
      expect(classes.includes(wide)).toBe(true);
      // Nothing under the composer, on a phone or wider.
      expect(classes.includes("pb-0")).toBe(true);
      expect(classes.includes("md:pb-0")).toBe(true);
      expect(classes.some((name) => /^md:pb-[^0]/.test(name))).toBe(false);
      const composer = screen.getByRole("textbox", {
        name: "다음 지시",
        hidden: true,
      });
      const held = composer.closest(".sticky");
      expect(held?.classList.contains("bottom-0")).toBe(true);
      expect(held?.classList.contains("pb-4")).toBe(true);
    },
  );

  test("메뉴에서 고른 명령이 거절되면 까닭을 말하고, 초점은 메뉴 단추에 있다", async () => {
    const user = await setupUser();
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`POST /v1/sessions/${SESSION_ID}/restart`]: () =>
        apiError(409, "PAUSE_COMMITTING", "pause committing"),
    });
    await user.click(await sessionCommand("새로 시작"));
    await screen.findByText(
      "일시 정지를 확정하는 중이라 지금은 취소할 수 없습니다. 멈춘 뒤 다시 시작하세요.",
    );
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "세션 메뉴",
    );
  });

  test("머리 한 줄은 에이전트, 요청한 사람, 시작한 곳을 가운뎃점으로 잇고, Slack 링크는 상세 탭에 둔다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      detailWith({
        agent: { id: OTHER_ID, name: "코드 리뷰" },
        created_by: { user_id: THIRD_ID, display_name: "Demo Owner" },
        channel: "slack",
        slack_permalink: SLACK_PERMALINK,
      }),
    );
    const meta = await sessionMeta();
    await waitFor(() =>
      expect(headParts(meta)).toEqual([
        "코드 리뷰",
        "요청 DODemo Owner",
        "Slack에서 시작",
      ]),
    );
    expect(
      [...meta.querySelectorAll(":scope > [aria-hidden='true']")].map(
        (dot) => dot.textContent,
      ),
    ).toEqual(["·", "·"]);
    expect(within(meta).queryByRole("link", { name: /Slack/ })).toBeNull();
    const info = await sessionInfo();
    expect(
      within(info)
        .getByRole("link", { name: /Slack에서 보기/, hidden: true })
        .getAttribute("href"),
    ).toBe(SLACK_PERMALINK);
    // The head names no channel, id or start time: the details tab does.
    expect(meta.textContent).not.toContain("시작 시각");
  });

  test.each([
    [{ agent: null, channel: "api" }, ["에이전트 없음", "API에서 시작"]],
    [{ agent: null, channel: null }, ["에이전트 없음"]],
    [{ agent: null, channel: "web" }, ["에이전트 없음", "웹 콘솔에서 시작"]],
  ])("%p는 머리 한 줄을 %p로 쓴다", async (fields, parts) => {
    renderAt(`/sessions/${SESSION_ID}`, detailWith(fields));
    const meta = await sessionMeta();
    await waitFor(() => expect(headParts(meta)).toEqual(parts));
    expect(within(meta).queryByRole("link", { name: /Slack/ })).toBeNull();
  });

  test("닫힌 세션의 머리에는 조작 묶음도, 할 수 있는 조작이 없다는 문장도 없다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      detailWith({
        status: "stopped",
        admission_state: "closed",
        current_turn_id: null,
      }),
    );
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(pageHead().textContent).toContain("종료됨"));
    const header = pageHead();
    expect(
      within(header).queryByRole("group", { name: "세션 조작" }),
    ).toBeNull();
    expect(document.querySelector("[data-action]")).toBeNull();
    expect(document.body.textContent).not.toContain(
      "지금 할 수 있는 제어가 없습니다.",
    );
  });

  test.each([
    ["hello.txt 만들고 commit", "hello.txt 만들고 commit"],
    [null, SESSION_ID.slice(0, 8)],
  ])("제목 %p는 머리에 %p로 쓴다", async (title, shown) => {
    renderAt(`/sessions/${SESSION_ID}`, detailWith({ title }));
    const heading = await screen.findByRole("heading", { level: 1 });
    expect(heading.textContent).toBe(shown);
  });

  test.each(
    (["ko", "en", "ja"] as const).flatMap((locale) =>
      SESSION_STATE_VALUES.map(
        (state) => [state, locale, SESSION_STATE_WORDS[locale][state]] as const,
      ),
    ),
  )(
    "a session at %s is said in one word in its head and its row (%s: %s)",
    async (state, locale, word) => {
      const at = { state, state_reason: null };
      renderAt(`/sessions/${SESSION_ID}`, detailWith(at), locale);
      await screen.findByRole("heading", { level: 1 });
      const said = (of: Element | null, axis: string) =>
        [...(of?.querySelectorAll(axis) ?? [])].map(
          (one) => one.textContent?.split(": ").at(-1) ?? "",
        );
      expect(said(pageHead(), "[data-axis]")).toEqual([word]);
      cleanup();
      renderAt(
        "/sessions",
        {
          "GET /v1/auth/me": () => json(200, memberMe()),
          "GET /v1/sessions": sessionList([summary(SESSION_ID, at)]),
        },
        locale,
      );
      const row = await waitFor(() => {
        const found = document.querySelector("[data-slot=session-admin-row]");
        if (!found) throw new Error("no row yet");
        return found;
      });
      // The status cell and the phone's line under the title.
      expect(said(row, "[data-slot=status-text]")).toEqual([word, word]);
    },
  );

  test("공유받아 보기만 하는 사람에게는 답할 수 없다고 말한다", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { ...pending, answerable: false }),
    });
    expect(
      await screen.findByText(
        "이 요청을 시킨 사람, 에이전트 관리자, 이 에이전트를 맡은 팀의 팀 멤버, 워크스페이스 오너만 답할 수 있습니다. 비공개 채널에서는 그 채널에 있는 사람만, DM에서는 시킨 사람만 답합니다.",
      ),
    ).toBeTruthy();
  });
  test("기다리는 요청이 없으면 답할 수 없다는 말도 없다", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: false, items: [] }),
    });
    await screen.findByRole("textbox", { name: "다음 지시" });
    await waitFor(() =>
      expect(
        api.calls.some((call) => call.path.endsWith("/pending-requests")),
      ).toBe(true),
    );
    await act(async () => {});
    expect(document.body.textContent).not.toContain("만 답할 수 있습니다");
  });

  test("작성 중인 다음 지시는 요청이 생기고 사라져도 남는다", async () => {
    const user = await setupUser();
    let open: ListPendingRequestsResponse["items"] = [];
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: open }),
      [`POST /v1/sessions/${SESSION_ID}/answers`]: () => {
        open = [];
        return receiptAccepted();
      },
    });
    const draft = () =>
      (
        screen.getByRole("textbox", {
          name: "다음 지시",
        }) as HTMLTextAreaElement
      ).value;
    await user.click(await screen.findByRole("textbox", { name: "다음 지시" }));
    await user.keyboard("next step draft");
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());

    open = pending.items.map((item) => ({ ...item, expires_at: LATER }));
    act(() => stream.emit("ev_1", "status", { phase: "running" }));
    const allow = await screen.findByRole("button", { name: /^허용: / });
    expect(draft()).toBe("next step draft");

    allow.focus();
    await user.keyboard("{Enter}");
    await screen.findByText("답을 보냈습니다.");
    expect(draft()).toBe("next step draft");
  });

  test("다른 세션으로 옮기면 앞 세션의 초안을 가져가지 않는다", async () => {
    const user = await setupUser();
    const { history } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${OTHER_ID}`]: () =>
        json(200, { ...detail, id: OTHER_ID }),
      [`GET /v1/sessions/${OTHER_ID}/usage`]: () =>
        json(200, { ...usage, session_id: OTHER_ID }),
      [`GET /v1/sessions/${OTHER_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${OTHER_ID}/events`]: () =>
        new Promise<Response>(() => {}),
    });
    await screen.findByText("Bash 도구 사용");
    await user.click(screen.getByRole("textbox", { name: "다음 지시" }));
    await user.keyboard("for the first session");
    expect(
      (
        screen.getByRole("textbox", {
          name: "다음 지시",
        }) as HTMLTextAreaElement
      ).value,
    ).toBe("for the first session");
    act(() => history.push(`/sessions/${OTHER_ID}`));
    await screen.findByRole("heading", {
      name: new RegExp(`^${OTHER_ID.slice(0, 8)}`),
    });
    expect(
      (
        (await screen.findByRole("textbox", {
          name: "다음 지시",
        })) as HTMLTextAreaElement
      ).value,
    ).toBe("");
  });

  test("대화와 작성창은 늘 가운데에 있고, 옆 칸은 그 뒤에 읽힌다", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, detailRoutes);
    const composer = await screen.findByRole("textbox", { name: "다음 지시" });
    const chat = screen.getByRole("list", { name: "이벤트" });
    expect(
      chat.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // In no tab: another tab picked leaves the chat where it is.
    expect(composer.closest('[role="tabpanel"]')).toBeNull();
    expect(chat.closest('[role="tabpanel"]')).toBeNull();
    const layout = composer.closest('[data-slot="detail-layout"]');
    const aside = screen.getByRole("complementary", { name: "세션 정보" });
    expect(layout?.contains(aside)).toBe(true);
    expect(
      composer.compareDocumentPosition(aside) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      layout?.closest('[data-slot="page-frame-body"]')?.contains(composer),
    ).toBe(true);
  });
  test.each([
    ["loading", () => new Promise<Response>(() => {})],
    [
      "error",
      () =>
        json(500, {
          error: { code: "INTERNAL_ERROR", message: "detail failed" },
        }),
    ],
  ] as const)(
    "세션을 읽는 중·실패(%s)도 상세 레이아웃의 여백 안에 둔다",
    async (state, read) => {
      renderAt(`/sessions/${SESSION_ID}`, {
        ...detailRoutes,
        [`GET /v1/sessions/${SESSION_ID}`]: read,
      });
      const shown =
        state === "loading"
          ? await screen.findByText("불러오는 중입니다")
          : await screen.findByRole("button", { name: "다시 시도" });
      expect(shown.closest('[data-slot="page-frame-body"]')).toBeTruthy();
      expect(screen.queryByRole("complementary")).toBeNull();
    },
  );

  test("옆 칸은 결과물·활동·상세 탭이고 처음엔 결과물이며, 탭을 바꾸면 주소를 바꿔 쓴다", async () => {
    const user = await setupUser();
    const { history } = renderAt(`/sessions/${SESSION_ID}`, detailRoutes);
    const tabs = await screen.findByRole("tablist", { name: "세션 정보" });
    const selected = () =>
      within(tabs)
        .getAllByRole("tab")
        .map((tab) => [
          tab.textContent?.replace(/\d+$/, ""),
          tab.getAttribute("aria-selected"),
        ]);
    expect(selected()).toEqual([
      ["결과물", "true"],
      ["활동", "false"],
      ["상세", "false"],
    ]);
    const before = history.length;
    await user.click(within(tabs).getByRole("tab", { name: "활동" }));
    await waitFor(() => expect(history.location.search).toBe("?tab=activity"));
    await user.click(within(tabs).getByRole("tab", { name: "상세" }));
    await waitFor(() => expect(history.location.search).toBe("?tab=info"));
    expect(selected()).toEqual([
      ["결과물", "false"],
      ["활동", "false"],
      ["상세", "true"],
    ]);
    await user.click(within(tabs).getByRole("tab", { name: /^결과물/ }));
    await waitFor(() => expect(history.location.search).toBe("?tab=outputs"));
    // Replaced, so Back leaves the session instead of walking the tabs.
    expect(history.length).toBe(before);
  });

  test.each([
    ["?tab=outputs", /^결과물/],
    ["?tab=activity", /^활동$/],
    ["?tab=info", /^상세$/],
    // An old link to the chat tab: the chat is always there, beside outputs.
    ["?tab=chat", /^결과물/],
  ])("%s로 열면 %s 탭이 열려 있다", async (search, name) => {
    renderAt(`/sessions/${SESSION_ID}${search}`, detailRoutes);
    const tab = await screen.findByRole("tab", { name });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByRole("tabpanel", { name })).toBeTruthy();
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
  });

  test("상세 탭을 보는 동안에도 결과물 패널은 마운트되어 읽기를 이어 간다", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, detailRoutes);
    await screen.findByRole("textbox", { name: "다음 지시" });
    // The detail has a repository, so the panel asks for its pull requests.
    await waitFor(() =>
      expect(
        api.calls.some(
          (call) => call.path === `/v1/sessions/${SESSION_ID}/outcomes`,
        ),
      ).toBe(true),
    );
    const panel = document.getElementById(
      screen
        .getByRole("tab", { name: /^결과물/ })
        .getAttribute("aria-controls") ?? "",
    );
    expect(panel?.hidden).toBe(true);
    expect(panel?.getAttribute("tabindex")).toBe("-1");
    // A host without Tailwind's preflight lets `flex` win over `hidden`;
    // the class hides the inactive panel there too.
    const details = screen.getByRole("tabpanel", { name: "상세" });
    for (const [each, state] of [
      [panel, "inactive"],
      [details, "active"],
    ] as const) {
      expect(each?.getAttribute("data-state")).toBe(state);
      expect(each?.className.split(" ")).toContain(
        "data-[state=inactive]:hidden",
      );
    }
  });

  const pull = (n: number) => ({
    id: `019a0000-0000-7000-8000-0000000001${String(n).padStart(2, "0")}`,
    type: "github_pull_request",
    url: `https://github.com/acme/demo/pull/${n}`,
    repository_id: "demo",
    external_id: String(n),
    state: "open",
    state_changed_at: AT,
    merged_at: null,
    closed_at: null,
    state_checked_at: AT,
    check_error: null,
    metadata: {
      title: `Change ${n}`,
      head: `agent/${SESSION_ID}`,
      base: "main",
      adopted: false,
      merge_commit_sha: null,
      additions: null,
      deletions: null,
      changed_files: null,
      commits: null,
    },
    created_at: AT,
  });
  const refusal = (n: number) => ({
    receipt_id: `019a0000-0000-7000-8000-0000000002${String(n).padStart(2, "0")}`,
    operation: "mint_github_token",
    purpose: "push",
    reason_code: "github_disabled",
    created_at: AT,
  });
  /** Every list the outputs tab counts, answered for one session. */
  const outputsRoutes = (id: string, pulls: number, refusals: number) => ({
    [`GET /v1/sessions/${id}/pushes`]: () => json(200, { items: [] }),
    [`GET /v1/sessions/${id}/outcomes`]: () =>
      json(200, { items: Array.from({ length: pulls }, (_, n) => pull(n)) }),
    [`GET /v1/sessions/${id}/achievements`]: () =>
      json(200, {
        items: [],
        judgment: null,
        judgment_count: 0,
        judge_cost_usd: 0,
      }),
    [`GET /v1/sessions/${id}/github/refusals`]: () =>
      json(200, {
        items: Array.from({ length: refusals }, (_, n) => refusal(n)),
      }),
  });
  const outputsTab = () => screen.getByRole("tab", { name: /^결과물/ });
  const toneOf = (tab: HTMLElement) =>
    tab.querySelector("[data-tone]")?.getAttribute("data-tone") ?? null;

  test("결과물 탭의 개수는 탭에 보이는 PR·성과·결과 파일·GitHub 거절을 모두 세고, 거절이 있으면 위험 색과 이름으로 알린다", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      ...outputsRoutes(SESSION_ID, 1, 1),
    });
    const tab = await screen.findByRole("tab", {
      name: "결과물 2개, 거절된 GitHub 작업 있음",
    });
    expect(tab.querySelector("[data-slot=item-count]")?.textContent).toBe("2");
    expect(toneOf(tab)).toBe("danger");
  });

  test("거절만 있고 다른 결과물이 없어도 탭은 위험 색으로 알린다", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      ...outputsRoutes(SESSION_ID, 0, 1),
    });
    const tab = await screen.findByRole("tab", {
      name: "결과물 1개, 거절된 GitHub 작업 있음",
    });
    expect(toneOf(tab)).toBe("danger");
  });

  test.each(["loading", "failed"] as const)(
    "%s: 아직 답하지 않은 목록이 있으면 개수를 0으로 그리지 않는다",
    async (state) => {
      const { api } = renderAt(`/sessions/${SESSION_ID}`, {
        ...detailRoutes,
        ...outputsRoutes(SESSION_ID, 0, 0),
        [`GET /v1/sessions/${SESSION_ID}/outcomes`]: () =>
          state === "loading"
            ? new Promise<Response>(() => {})
            : apiError(503, "BACKEND_UNAVAILABLE", "down"),
      });
      await waitFor(() =>
        expect(
          ["outcomes", "achievements", "github/refusals"].every((list) =>
            api.calls.some(
              (call) => call.path === `/v1/sessions/${SESSION_ID}/${list}`,
            ),
          ),
        ).toBe(true),
      );
      // The other lists answered empty; one unknown still leaves no number.
      await letPass(50);
      const tab = outputsTab();
      expect(
        tab.querySelector("[data-slot=item-count]")?.textContent ?? null,
      ).toBe(null);
      expect(screen.getByRole("tab", { name: "결과물" }) === tab).toBe(true);
    },
  );

  test("다른 목록 하나를 읽지 못해도 GitHub 거절이 있으면 탭은 개수 없이 위험 표시와 이름으로 알린다", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      ...outputsRoutes(SESSION_ID, 0, 1),
      [`GET /v1/sessions/${SESSION_ID}/outcomes`]: () =>
        apiError(503, "BACKEND_UNAVAILABLE", "down"),
    });
    const tab = await screen.findByRole("tab", {
      name: "결과물 거절된 GitHub 작업 있음",
    });
    // The count stays unknown; only the refusal is certain, so the badge
    // holds its icon and no number.
    const badge = tab.querySelector("[data-slot=item-count]");
    expect(badge?.textContent).toBe("");
    expect(toneOf(tab)).toBe("danger");
    expect(badge?.querySelector("svg.lucide-circle-x") === null).toBe(false);
    expect(tab.querySelector("[data-slot=status-dot]") === null).toBe(true);
  });

  test("GitHub 거절 목록 자체를 읽지 못하면 탭은 거절을 말하지 않는다", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      ...outputsRoutes(SESSION_ID, 1, 0),
      [`GET /v1/sessions/${SESSION_ID}/github/refusals`]: () =>
        apiError(503, "BACKEND_UNAVAILABLE", "down"),
    });
    await waitFor(() =>
      expect(
        api.calls.some(
          (call) => call.path === `/v1/sessions/${SESSION_ID}/github/refusals`,
        ),
      ).toBe(true),
    );
    await letPass(50);
    // Not known to be refused, so neither a dot nor a count.
    const tab = outputsTab();
    expect(tab.querySelector("[data-slot=status-dot]") === null).toBe(true);
    expect(tab.querySelector("[data-slot=item-count]") === null).toBe(true);
    expect(screen.getByRole("tab", { name: "결과물" }) === tab).toBe(true);
  });

  test("늦던 목록이 답해 개수가 돌아오면 거절 아이콘 배지에 개수가 붙고 배지는 하나다", async () => {
    let answer: (response: Response) => void = () => {};
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      ...outputsRoutes(SESSION_ID, 0, 1),
      [`GET /v1/sessions/${SESSION_ID}/outcomes`]: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    const waiting = await screen.findByRole("tab", {
      name: "결과물 거절된 GitHub 작업 있음",
    });
    const before = waiting.querySelectorAll("[data-slot=item-count]");
    expect(before.length).toBe(1);
    expect(before[0]?.textContent).toBe("");
    expect(before[0]?.querySelector("svg.lucide-circle-x") === null).toBe(
      false,
    );
    act(() => answer(json(200, { items: [] })));
    const counted = await screen.findByRole("tab", {
      name: "결과물 1개, 거절된 GitHub 작업 있음",
    });
    expect(toneOf(counted)).toBe("danger");
    const after = counted.querySelectorAll("[data-slot=item-count]");
    expect(after.length).toBe(1);
    expect(after[0]?.textContent).toBe("1");
    expect(after[0]?.querySelector("svg.lucide-circle-x") === null).toBe(false);
    expect(counted.querySelector("[data-slot=status-dot]") === null).toBe(true);
  });

  test("세션을 옮겼다 돌아와도 탭의 개수와 거절 표시는 그 세션의 것이다", async () => {
    const { history } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      ...outputsRoutes(SESSION_ID, 0, 1),
      [`GET /v1/sessions/${OTHER_ID}`]: () =>
        json(200, { ...detail, id: OTHER_ID }),
      [`GET /v1/sessions/${OTHER_ID}/usage`]: () =>
        json(200, { ...usage, session_id: OTHER_ID }),
      [`GET /v1/sessions/${OTHER_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${OTHER_ID}/events`]: () =>
        new Promise<Response>(() => {}),
      // The same count as the first, so nothing about it changes on the way back.
      ...outputsRoutes(OTHER_ID, 0, 1),
    });
    const NAME = "결과물 1개, 거절된 GitHub 작업 있음";
    await screen.findByRole("tab", { name: NAME });
    act(() => history.push(`/sessions/${OTHER_ID}`));
    await screen.findByRole("heading", {
      name: new RegExp(`^${OTHER_ID.slice(0, 8)}`),
    });
    expect(toneOf(await screen.findByRole("tab", { name: NAME }))).toBe(
      "danger",
    );
    act(() => history.push(`/sessions/${SESSION_ID}`));
    await screen.findByRole("heading", {
      name: new RegExp(`^${SESSION_ID.slice(0, 8)}`),
    });
    expect(toneOf(await screen.findByRole("tab", { name: NAME }))).toBe(
      "danger",
    );
  });

  test("GitHub 거절 목록을 읽지 못하면 그 절에 실패와 다시 시도를 보이고, 다시 읽으면 거절이 보인다", async () => {
    const user = await setupUser();
    let reads = 0;
    renderAt(`/sessions/${SESSION_ID}?tab=outputs`, {
      ...detailRoutes,
      ...outputsRoutes(SESSION_ID, 0, 0),
      [`GET /v1/sessions/${SESSION_ID}/github/refusals`]: () =>
        ++reads === 1
          ? apiError(503, "BACKEND_UNAVAILABLE", "down")
          : json(200, { items: [refusal(0)] }),
    });
    const section = await screen.findByRole("region", {
      name: "최근 거절된 GitHub 작업",
    });
    // Not the same as an empty list: the reader is told it was not read.
    const retry = await within(section).findByRole("button", {
      name: "다시 시도",
    });
    await user.click(retry);
    expect(await within(section).findByText("GitHub 연결 안 됨")).toBeTruthy();
    expect(
      within(section).queryByRole("button", { name: "다시 시도" }) === null,
    ).toBe(true);
  });

  test("거절 목록을 다시 읽는 동안에도 절과 실패 표시가 남고 초점은 다시 시도에 있으며, 두 번 눌러도 한 번 읽는다", async () => {
    const user = await setupUser();
    let answer: (response: Response) => void = () => {};
    let reads = 0;
    renderAt(`/sessions/${SESSION_ID}?tab=outputs`, {
      ...detailRoutes,
      ...outputsRoutes(SESSION_ID, 0, 0),
      [`GET /v1/sessions/${SESSION_ID}/github/refusals`]: () =>
        ++reads === 1
          ? apiError(503, "BACKEND_UNAVAILABLE", "down")
          : new Promise<Response>((resolve) => {
              answer = resolve;
            }),
    });
    const section = await screen.findByRole("region", {
      name: "최근 거절된 GitHub 작업",
    });
    const retry = await within(section).findByRole("button", {
      name: "다시 시도",
    });
    await user.click(retry);
    await user.click(retry);
    await letPass(50);
    expect(reads).toBe(2);
    expect(section.isConnected).toBe(true);
    expect(within(section).getByText("불러오지 못했습니다")).toBeTruthy();
    expect(retry.isConnected).toBe(true);
    expect(document.activeElement === retry).toBe(true);
    act(() => answer(apiError(503, "BACKEND_UNAVAILABLE", "down")));
    await letPass(50);
    expect(retry.isConnected).toBe(true);
    expect(document.activeElement === retry).toBe(true);
  });

  test("세션을 찾지 못한 404는 거절 절에 그리지 않는다", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=outputs`, {
      ...detailRoutes,
      ...outputsRoutes(SESSION_ID, 1, 0),
      [`GET /v1/sessions/${SESSION_ID}/github/refusals`]: () =>
        apiError(404, "NOT_FOUND", "gone"),
    });
    await waitFor(() =>
      expect(
        api.calls.some(
          (call) => call.path === `/v1/sessions/${SESSION_ID}/github/refusals`,
        ),
      ).toBe(true),
    );
    await letPass(50);
    expect(
      screen.queryByRole("region", { name: "최근 거절된 GitHub 작업" }) ===
        null,
    ).toBe(true);
  });

  test("결과물이 하나도 없는 세션은 결과물 탭에 개수 0과 빈 상태 문장을 보인다", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=outputs`, {
      ...detailWith({ repository_id: null, repository: null }),
      [`GET /v1/sessions/${SESSION_ID}/achievements`]: () =>
        json(200, {
          items: [],
          judgment: null,
          judgment_count: 0,
          judge_cost_usd: 0,
        }),
    });
    const panel = await screen.findByRole("tabpanel", { name: /^결과물/ });
    expect(
      await within(panel).findByText("아직 결과물이 없습니다."),
    ).toBeTruthy();
    expect(screen.getByRole("tab", { name: "결과물 0개" })).toBeTruthy();
  });
});

describe("sessionSearch", () => {
  test("keeps only the panel's tabs; the chat and anything else read as no tab", async () => {
    const { sessionSearch } = await import("./sessions.tsx");
    expect(sessionSearch({ tab: "outputs" })).toEqual({ tab: "outputs" });
    expect(sessionSearch({ tab: "activity" })).toEqual({ tab: "activity" });
    expect(sessionSearch({ tab: "info" })).toEqual({ tab: "info" });
    expect(sessionSearch({ tab: "chat" })).toEqual({});
    expect(sessionSearch({ tab: "nope", other: "x" })).toEqual({});
    expect(sessionSearch({})).toEqual({});
  });
});

describe("세션 상세 머리와 불러오기 실패", () => {
  test("주소 끝에 /가 붙어도 세션을 연다", async () => {
    renderAt(`/sessions/${SESSION_ID}/`, {
      ...detailWith({ title: "결제 오류 고치기" }),
    });
    await screen.findByRole("heading", { level: 1, name: "결제 오류 고치기" });
  });

  test("열어 둔 세션을 다시 불러오다 실패하면 제목도 함께 지운다", async () => {
    let visible = true;
    const { services } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () =>
        visible
          ? json(200, { ...detail, title: "결제 오류 고치기" })
          : apiError(404, "NOT_FOUND", "Resource not found"),
    });
    await screen.findByRole("heading", { level: 1, name: "결제 오류 고치기" });

    visible = false;
    await act(() =>
      services.queryClient.refetchQueries({
        queryKey: keys.session(SESSION_ID),
        exact: true,
      }),
    );
    expect(await screen.findByText(/이 세션을 찾을 수 없습니다/)).toBeTruthy();
    expect(screen.queryByText("결제 오류 고치기")).toBeNull();
  });
});

describe("세션 공유 범위", () => {
  const SHARE_ROUTE = `GET /v1/sessions/${SESSION_ID}/share`;
  const share = (over: Record<string, unknown> = {}) => ({
    session_id: SESSION_ID,
    scope: "workspace",
    user_ids: [],
    team_ids: [],
    revision: 0,
    updated_by: null,
    updated_at: null,
    audience_limited: false,
    ...over,
  });
  const USER = (n: number) =>
    `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
  const TEAM = (n: number) =>
    `00000000-0000-4000-8000-0000000002${String(n).padStart(2, "0")}`;
  const shareReads = (api: { calls: { path: string }[] }) =>
    api.calls.filter((call) => call.path === `/v1/sessions/${SESSION_ID}/share`)
      .length;
  const FAILED = "공유 범위를 확인하지 못했습니다.";

  test.each([
    [share(), "담당 팀이 보기(워크스페이스 모두)"],
    // A server before `audience` says no more than audience_limited.
    [
      share({ audience_limited: true }),
      "담당 팀이 보기(담당 팀, 에이전트 관리자, 오너)",
    ],
    [
      share({ audience_limited: true, audience: "agent_users" }),
      "채널을 따름(이 에이전트를 쓸 수 있는 사람)",
    ],
    // Someone else's session: its creator's alone, not the viewer's.
    [share({ scope: "private" }), "만든 사람만 보기"],
    [
      share({ scope: "private_channel" }),
      "채널을 따름(이 에이전트를 쓸 수 있는 채널 멤버)",
    ],
    [
      share({ scope: "people", user_ids: [USER(1), USER(2), USER(3)] }),
      "고른 사람 3명",
    ],
    [share({ scope: "team", team_ids: [TEAM(1), TEAM(2)] }), "고른 팀 2개"],
  ])(
    "머리의 메타 줄 끝에 공유 범위를 읽기 전용으로 보인다: %o → %s",
    async (body, text) => {
      renderAt(`/sessions/${SESSION_ID}`, {
        ...detailRoutes,
        [SHARE_ROUTE]: () => json(200, body),
      });
      const meta = await sessionMeta();
      const shown = await within(meta).findByText(text, { exact: false });
      // Named for assistive technology; the icon says nothing.
      expect(shown.textContent).toBe(`공개 범위: ${text}`);
      expect(shown.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
        "true",
      );
      expect(
        within(meta).queryByRole("button", { name: "다시 시도" }) === null,
      ).toBe(true);
    },
  );

  test.each([
    [404, "NOT_FOUND"],
    [403, "FORBIDDEN"],
  ] as const)("%i이면 공유 범위를 그리지 않는다", async (status, code) => {
    const { api } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [SHARE_ROUTE]: () => apiError(status, code, "no"),
    });
    const meta = await sessionMeta();
    await waitFor(() => expect(shareReads(api)).toBe(1));
    await letPass(50);
    expect((meta.textContent ?? "").includes("공개 범위")).toBe(false);
    expect(within(meta).queryByRole("alert") === null).toBe(true);
  });

  test("이 화면이 모르는 범위는 워크스페이스로 보이지 않고 그리지 않는다", async () => {
    // A newer server's scope. The contract names four, and production only
    // warns about the rest, so it reaches the screen.
    const { api } = renderAt(
      `/sessions/${SESSION_ID}`,
      {
        ...detailRoutes,
        [SHARE_ROUTE]: () => json(200, share({ scope: "agent_only" })),
      },
      "ko",
      "warn",
    );
    const meta = await sessionMeta();
    await waitFor(() => expect(shareReads(api)).toBe(1));
    await letPass(50);
    expect((meta.textContent ?? "").includes("공개 범위")).toBe(false);
    expect((meta.textContent ?? "").includes("워크스페이스")).toBe(false);
    expect(within(meta).queryByRole("alert") === null).toBe(true);
  });

  test("읽지 못하면 그 자리에 실패와 다시 시도를 보이고, 다시 읽으면 공유 범위가 보인다", async () => {
    const user = await setupUser();
    let reads = 0;
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [SHARE_ROUTE]: () =>
        ++reads === 1
          ? apiError(503, "BACKEND_UNAVAILABLE", "down")
          : json(200, share({ scope: "private" })),
    });
    const meta = await sessionMeta();
    expect((await within(meta).findByRole("alert")).textContent).toBe(FAILED);
    const retry = within(meta).getByRole("button", { name: "다시 시도" });
    // Another "다시 시도" can sit in the head; this one says what it reads.
    expect(
      document.getElementById(retry.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe(FAILED);
    await user.click(retry);
    const shown = await within(meta).findByText(/만든 사람만 보기/);
    // The pressed retry is gone; focus lands on what it brought.
    expect(document.activeElement === shown).toBe(true);
    expect(shown.textContent).toBe("공개 범위: 만든 사람만 보기");
    expect(shown.getAttribute("tabindex")).toBe("-1");
    expect(within(meta).queryByRole("alert") === null).toBe(true);
    expect(
      within(meta).queryByRole("button", { name: "다시 시도" }) === null,
    ).toBe(true);
  });

  test("상세 탭이 열려 있어도 읽지 못한 공유 범위는 한 번만 알린다", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...detailRoutes,
      [SHARE_ROUTE]: () => apiError(503, "BACKEND_UNAVAILABLE", "down"),
    });
    const meta = await sessionMeta();
    expect((await within(meta).findByRole("alert")).textContent).toBe(FAILED);
    const row = screen.getByText("공개 범위", { selector: "dt" });
    expect(row.nextElementSibling?.textContent).toBe(`${FAILED}다시 시도`);
    expect(
      screen
        .getAllByRole("alert")
        .filter((alert) => alert.textContent === FAILED),
    ).toHaveLength(1);
  });

  test("저절로 다시 읽어 공유 범위가 나타나면 초점을 옮기지 않는다", async () => {
    let reads = 0;
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [SHARE_ROUTE]: () =>
        ++reads === 1
          ? apiError(503, "BACKEND_UNAVAILABLE", "down")
          : json(200, share({ scope: "private" })),
    });
    const meta = await sessionMeta();
    await within(meta).findByRole("alert");
    // The window coming back into view reads again; no one pressed retry.
    window.dispatchEvent(new Event("visibilitychange"));
    const shown = await within(meta).findByText(/만든 사람만 보기/);
    expect(reads).toBe(2);
    expect(document.activeElement === shown).toBe(false);
  });

  test("받은 값이 없을 때 다시 읽는 동안에도 실패 표시가 남고 초점은 다시 시도에 있으며, 두 번 눌러도 한 번 읽는다", async () => {
    const user = await setupUser();
    let answer: (response: Response) => void = () => {};
    let reads = 0;
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [SHARE_ROUTE]: () =>
        ++reads === 1
          ? apiError(503, "BACKEND_UNAVAILABLE", "down")
          : new Promise<Response>((resolve) => {
              answer = resolve;
            }),
    });
    const meta = await sessionMeta();
    const retry = await within(meta).findByRole("button", {
      name: "다시 시도",
    });
    await user.click(retry);
    await user.click(retry);
    await letPass(50);
    expect(reads).toBe(2);
    expect(retry.isConnected).toBe(true);
    expect(document.activeElement === retry).toBe(true);
    expect(within(meta).getByRole("alert").textContent).toBe(FAILED);
    act(() => answer(apiError(503, "BACKEND_UNAVAILABLE", "down")));
    await letPass(50);
    expect(retry.isConnected).toBe(true);
    expect(document.activeElement === retry).toBe(true);
  });

  /** The other session's routes, so the screen can move there and back. */
  const otherRoutes = (shareRoute: () => Response | Promise<Response>) => ({
    [`GET /v1/sessions/${OTHER_ID}`]: () =>
      json(200, { ...detail, id: OTHER_ID }),
    [`GET /v1/sessions/${OTHER_ID}/usage`]: () =>
      json(200, { ...usage, session_id: OTHER_ID }),
    [`GET /v1/sessions/${OTHER_ID}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET /v1/sessions/${OTHER_ID}/events`]: () =>
      new Promise<Response>(() => {}),
    [`GET /v1/sessions/${OTHER_ID}/share`]: shareRoute,
  });

  test("돌아와 다시 읽은 것이 실패하면 받은 값이 있어도 낡은 값 대신 실패를 보인다(staleTime이 없어 돌아올 때 다시 읽는다)", async () => {
    let reads = 0;
    const { history } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [SHARE_ROUTE]: () =>
        ++reads === 1
          ? json(200, share({ scope: "private" }))
          : apiError(503, "BACKEND_UNAVAILABLE", "down"),
      ...otherRoutes(() => json(200, share({ session_id: OTHER_ID }))),
    });
    await within(await sessionMeta()).findByText(/만든 사람만 보기/);
    // Coming back reads the share again; that read fails.
    act(() => history.push(`/sessions/${OTHER_ID}`));
    await screen.findByRole("heading", {
      name: new RegExp(`^${OTHER_ID.slice(0, 8)}`),
    });
    act(() => history.push(`/sessions/${SESSION_ID}`));
    await screen.findByRole("heading", {
      name: new RegExp(`^${SESSION_ID.slice(0, 8)}`),
    });
    const meta = await sessionMeta();
    expect((await within(meta).findByRole("alert")).textContent).toBe(FAILED);
    expect(reads).toBe(2);
    expect((meta.textContent ?? "").includes("만든 사람만 보기")).toBe(false);
  });

  test("다른 세션으로 옮기면 앞 세션의 공유 범위가 보이지 않는다", async () => {
    const { history } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [SHARE_ROUTE]: () =>
        json(200, share({ scope: "people", user_ids: [USER(1)] })),
      // The other session's share never answers.
      ...otherRoutes(() => new Promise<Response>(() => {})),
    });
    await within(await sessionMeta()).findByText(/고른 사람 1명/);
    act(() => history.push(`/sessions/${OTHER_ID}`));
    await screen.findByRole("heading", {
      name: new RegExp(`^${OTHER_ID.slice(0, 8)}`),
    });
    await letPass(50);
    const meta = await sessionMeta();
    expect((meta.textContent ?? "").includes("공개 범위")).toBe(false);
  });

  test("받은 값이 있는 채 실패했을 때도 다시 시도를 두 번 누르면 한 번 읽는다", async () => {
    const user = await setupUser();
    let answer: (response: Response) => void = () => {};
    let reads = 0;
    const { history } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [SHARE_ROUTE]: () => {
        reads += 1;
        if (reads === 1) return json(200, share({ scope: "private" }));
        if (reads === 2) return apiError(503, "BACKEND_UNAVAILABLE", "down");
        return new Promise<Response>((resolve) => {
          answer = resolve;
        });
      },
      ...otherRoutes(() => json(200, share({ session_id: OTHER_ID }))),
    });
    await within(await sessionMeta()).findByText(/만든 사람만 보기/);
    act(() => history.push(`/sessions/${OTHER_ID}`));
    await screen.findByRole("heading", {
      name: new RegExp(`^${OTHER_ID.slice(0, 8)}`),
    });
    act(() => history.push(`/sessions/${SESSION_ID}`));
    const meta = await sessionMeta();
    const retry = await within(meta).findByRole("button", {
      name: "다시 시도",
    });
    await user.click(retry);
    await user.click(retry);
    await letPass(50);
    expect(reads).toBe(3);
    expect(document.activeElement === retry).toBe(true);
    act(() => answer(json(200, share({ scope: "private" }))));
    expect(await within(meta).findByText(/만든 사람만 보기/)).toBeTruthy();
  });

  test("돌아와 다시 읽는 동안 다른 세션의 실패를 이 세션의 자리에 보이지 않는다", async () => {
    // This session's own failure draws nothing (404); the other session's
    // draws the alert, so whose failure shows can be told apart.
    let answer: (response: Response) => void = () => {};
    let reads = 0;
    const { history } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [SHARE_ROUTE]: () =>
        ++reads === 1
          ? apiError(404, "NOT_FOUND", "no")
          : new Promise<Response>((resolve) => {
              answer = resolve;
            }),
      ...otherRoutes(() => apiError(503, "BACKEND_UNAVAILABLE", "down")),
    });
    await sessionMeta();
    await waitFor(() => expect(reads).toBe(1));
    act(() => history.push(`/sessions/${OTHER_ID}`));
    await screen.findByRole("heading", {
      name: new RegExp(`^${OTHER_ID.slice(0, 8)}`),
    });
    await within(await sessionMeta()).findByRole("alert");
    act(() => history.push(`/sessions/${SESSION_ID}`));
    await screen.findByRole("heading", {
      name: new RegExp(`^${SESSION_ID.slice(0, 8)}`),
    });
    await waitFor(() => expect(reads).toBe(2));
    await letPass(50);
    // The kept failure is the other session's, which never shows here.
    expect(within(await sessionMeta()).queryByRole("alert") === null).toBe(
      true,
    );
    act(() => answer(json(200, share({ scope: "private" }))));
    expect(
      await within(await sessionMeta()).findByText(/만든 사람만 보기/),
    ).toBeTruthy();
  });

  test("다른 세션의 실패가 옮긴 세션에 남지 않는다", async () => {
    const { history } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [SHARE_ROUTE]: () => apiError(503, "BACKEND_UNAVAILABLE", "down"),
      ...otherRoutes(() => new Promise<Response>(() => {})),
    });
    await within(await sessionMeta()).findByRole("alert");
    act(() => history.push(`/sessions/${OTHER_ID}`));
    await screen.findByRole("heading", {
      name: new RegExp(`^${OTHER_ID.slice(0, 8)}`),
    });
    await letPass(50);
    expect(within(await sessionMeta()).queryByRole("alert") === null).toBe(
      true,
    );
  });
});

describe("세션의 릴리스", () => {
  const AGENT = {
    id: AGENT_ID,
    name: "Release helper",
    settings_label: "2026-10-30_14:30:28-2",
    settings_is_active: true,
    archived: false,
  };
  const withSession = (body: Record<string, unknown>) => ({
    ...detailWith(body),
    [`GET /v1/agents/${AGENT_ID}`]:
      agentServer().routes[`GET /v1/agents/${AGENT_ID}`],
  });
  /** The details tab's agent: its link (or name) and the settings. */
  const agentPiece = async () => {
    const meta = await sessionInfo();
    const link = await within(meta).findByRole("link", {
      name: "Release helper",
    });
    return { meta, link, piece: link.parentElement as HTMLElement };
  };
  const settings = () =>
    document.querySelector<HTMLElement>(
      "[data-slot=session-info] [data-slot=session-settings]",
    );
  /** What assistive technology is left with: the text minus hidden parts. */
  const spoken = (element: HTMLElement) => {
    const copy = element.cloneNode(true) as HTMLElement;
    for (const hidden of copy.querySelectorAll("[aria-hidden=true]"))
      hidden.remove();
    return copy.textContent;
  };
  /** Every part on the meta line's size, line and grey, not the body's. */
  const expectMetaParts = (piece: HTMLElement) => {
    const parts = [...piece.querySelectorAll("[data-slot=text]")];
    expect(parts.length > 0).toBe(true);
    expect(parts.map((part) => part.getAttribute("data-variant"))).toEqual(
      parts.map(() => "meta"),
    );
    const shown = parts.filter((part) => !part.matches(".sr-only"));
    expect(
      shown.map((part) => part.classList.contains("text-muted-foreground")),
    ).toEqual(shown.map(() => true));
  };

  test.each([
    [{}, "10월 30일 14:30 (2)", "10월 30일 14:30 (2)"],
    [
      { settings_is_active: false },
      "10월 30일 14:30 (2) · 지금 설정 아님",
      "10월 30일 14:30 (2) 지금 설정 아님",
    ],
    [
      { settings_is_active: null },
      "10월 30일 14:30 (2)",
      "10월 30일 14:30 (2)",
    ],
  ])(
    "그 세션이 쓰는 릴리스는 상세 탭의 에이전트 아랫줄에 있고, 활성이 아니라고 할 때만 그렇게 적는다: %o",
    async (over, text, said) => {
      renderAt(
        `/sessions/${SESSION_ID}?tab=info`,
        withSession({ agent: { ...AGENT, ...over } }),
      );
      const { piece, link } = await agentPiece();
      // Under the agent, never in its link.
      expect(piece.textContent).toBe("Release helper");
      const shown = settings() as HTMLElement;
      expect(shown.textContent).toBe(`이 세션이 쓰는 설정: ${text}`);
      // Hiding the dot keeps the space between the words it parts.
      expect(spoken(shown)).toBe(`이 세션이 쓰는 설정: ${said}`);
      expect(link.textContent).toBe("Release helper");
      expectMetaParts(shown);
    },
  );

  // Why the active settings were not applied stands in for "not active".
  test.each([
    ["engine_changed", "엔진이 다름"],
    ["connection_missing", "모델 연결이 꺼졌거나 없음"],
    ["model_removed", "모델이 연결의 사용할 모델에서 빠짐"],
    ["runtime_unshipped", "worker 이미지에 그 런타임 버전이 없음"],
    ["credential_unbound", "자격 증명이 에이전트에 연결되지 않음"],
    [
      "caller_limited",
      "세션을 시작한 사람이나 기다리는 메시지를 보낸 사람의 호출자 제한이 새 설정을 막음",
    ],
    ["spec_unverified", "설정을 확인하지 못함"],
    ["skills_unresolved", "스킬을 실을 수 없음"],
  ])(
    "새 설정을 적용하지 못한 이유 %s는 그 이유를 적는다",
    async (reason, why) => {
      renderAt(
        `/sessions/${SESSION_ID}?tab=info`,
        withSession({
          agent: {
            ...AGENT,
            settings_is_active: false,
            settings_unapplied_reason: reason,
          },
        }),
      );
      await agentPiece();
      expect(settings()?.textContent).toBe(
        `이 세션이 쓰는 설정: 10월 30일 14:30 (2) · 새 설정을 적용하지 못함: ${why}`,
      );
    },
  );

  test("활성 릴리스를 쓰는 세션도 그 스킬을 싣지 못했으면 그 이유를 적는다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      withSession({
        agent: {
          ...AGENT,
          settings_is_active: true,
          settings_unapplied_reason: "skills_unresolved",
        },
      }),
    );
    await agentPiece();
    expect(settings()?.textContent).toBe(
      "이 세션이 쓰는 설정: 10월 30일 14:30 (2) · 새 설정을 적용하지 못함: 스킬을 실을 수 없음",
    );
  });

  // "toString" is a name every object inherits: only an own key is a reason.
  test.each(["vl_newer_reason", "toString"])(
    "활성 릴리스에 이 판이 모르는 이유(%s)가 오면 아무것도 덧붙이지 않는다",
    async (reason) => {
      renderAt(
        `/sessions/${SESSION_ID}?tab=info`,
        withSession({
          agent: {
            ...AGENT,
            settings_is_active: true,
            settings_unapplied_reason: reason,
          },
        }),
        "ko",
        "warn",
      );
      await agentPiece();
      expect(settings()?.textContent).toBe(
        "이 세션이 쓰는 설정: 10월 30일 14:30 (2)",
      );
    },
  );

  test("이 판이 모르는 이유가 오면 meta 줄이 깨지지 않고 지금 설정이 아니라고만 적는다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      withSession({
        agent: {
          ...AGENT,
          settings_is_active: false,
          settings_unapplied_reason: "vl_newer_reason",
        },
      }),
      "ko",
      "warn",
    );
    await agentPiece();
    expect(settings()?.textContent).toBe(
      "이 세션이 쓰는 설정: 10월 30일 14:30 (2) · 지금 설정 아님",
    );
  });

  test("에이전트를 열 수 없는 사람에게도 릴리스를 보인다", async () => {
    let asked = 0;
    renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...withSession({ agent: { ...AGENT, settings_is_active: false } }),
      [`GET /v1/agents/${AGENT_ID}`]: () => {
        asked += 1;
        return apiError(403, "FORBIDDEN", "may not read");
      },
    });
    const meta = await sessionInfo();
    await waitFor(() => expect(asked).toBe(1));
    await letPass(50);
    expect(
      within(meta).queryByRole("link", { name: /Release helper/ }) === null,
    ).toBe(true);
    // The name is plain text.
    expect(within(meta).getByText("Release helper")).toBeTruthy();
    const shown = settings() as HTMLElement;
    expect(shown.textContent).toBe(
      "이 세션이 쓰는 설정: 10월 30일 14:30 (2) · 지금 설정 아님",
    );
    expect(spoken(shown)).toBe(
      "이 세션이 쓰는 설정: 10월 30일 14:30 (2) 지금 설정 아님",
    );
    expectMetaParts(shown);
  });

  test.each([
    ["ko", "보관됨"],
    ["en", "Archived"],
    ["ja", "アーカイブ済み"],
  ] as const)(
    "보관된 에이전트는 이름 뒤에 '보관됨' 배지를 붙이고 이름 링크는 그대로다: %s",
    async (locale, word) => {
      renderAt(
        `/sessions/${SESSION_ID}?tab=info`,
        withSession({ agent: { ...AGENT, archived: true } }),
        locale,
      );
      const meta = await sessionInfo();
      const link = await within(meta).findByRole("link", {
        name: "Release helper",
      });
      const piece = link.parentElement as HTMLElement;
      const badge = within(piece).getByText(word);
      expect(badge.getAttribute("data-slot")).toBe("badge");
      expect(link.textContent).toBe("Release helper");
      // Name, then the badge, then the settings.
      const order = [...piece.children].map(
        (child) => child.getAttribute("data-slot") ?? child.tagName,
      );
      expect(order.indexOf("badge")).toBe(order.indexOf("A") + 1);
      expect(settings()?.textContent).toContain(
        formatSettingLabel(AGENT.settings_label, locale),
      );
    },
  );

  test.each([false, null])(
    "보관되지 않은 에이전트에는 배지가 없다: archived=%p",
    async (archived) => {
      renderAt(
        `/sessions/${SESSION_ID}?tab=info`,
        withSession({ agent: { ...AGENT, archived } }),
      );
      const { piece } = await agentPiece();
      expect(piece.querySelector("[data-slot=badge]") === null).toBe(true);
      expect((piece.textContent ?? "").includes("보관됨")).toBe(false);
    },
  );

  test("라벨이 없는 옛 서버의 세션은 릴리스를 그리지 않는다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      withSession({ agent: { ...AGENT, settings_label: null } }),
    );
    const { piece } = await agentPiece();
    expect(piece.textContent).toBe("Release helper");
    expect(settings()).toBeNull();
    expect((piece.textContent ?? "").includes("null")).toBe(false);
  });

  test.each([
    ["에이전트 없이 만든 세션", { agent: null }, "에이전트 없음"],
    [
      "볼 수 없는 에이전트의 세션",
      { agent: null, agent_hidden: true },
      "볼 수 없는 에이전트",
    ],
  ])(
    "%s의 에이전트 조각은 '%s'뿐이고 릴리스를 그리지 않는다",
    async (_, body, words) => {
      renderAt(`/sessions/${SESSION_ID}?tab=info`, withSession(body));
      const info = await sessionInfo();
      // The words stand alone, so their own element is the agent piece.
      const piece = await within(info).findByText(words);
      expect(piece.textContent).toBe(words);
      expect(spoken(piece)).toBe(words);
      expect(within(piece).queryByRole("link") === null).toBe(true);
      expect(piece.querySelectorAll("[data-slot=text]")).toHaveLength(0);
      // Nor anywhere else in the details, outside the piece.
      expect((info.textContent ?? "").includes("이 세션이 쓰는 설정")).toBe(
        false,
      );
      // The head line says the same words, without "agent" before them.
      expect(headParts(await sessionMeta())[0]).toBe(words);
    },
  );
});

describe("session steps", () => {
  const turn = (
    turn_id: string,
    status: string,
    extra: Record<string, unknown> = {},
  ) => ({
    turn_id,
    session_id: SESSION_ID,
    status,
    message: `지시 ${turn_id}`,
    channel: "web",
    created_by: null,
    slack_permalink: null,
    terminal_reason: null,
    checkpoint_revision: null,
    created_at: AT,
    started_at: AT,
    ended_at: status === "running" || status === "needs_input" ? null : AT,
    ...extra,
  });
  const waitingOnTwo = {
    ...detailWith({ current_turn_id: "2", attention: null }),
    [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
      json(200, {
        // As the API projects it: the turn with an open request reads needs_input.
        items: [turn("1", "completed"), turn("2", "needs_input")],
        next_cursor: null,
      }),
    [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
      json(200, {
        ...pending,
        items: pending.items.map((item) => ({
          ...item,
          turn_id: "2",
          expires_at: LATER,
        })),
      }),
  };

  /** The steps are the activity tab's: opens it by its tab. */
  const openSteps = async (tab = "활동", region = "단계") => {
    const user = await setupUser();
    await user.click(await screen.findByRole("tab", { name: tab }));
    return screen.findByRole("region", { name: region });
  };

  /** Why the session goes no further, under the talk beside its state. */
  const blockedNote = () =>
    waitFor(() => {
      const note = document.querySelector<HTMLElement>(
        "[data-slot=talk-state] ~ [data-slot=session-blocked]",
      );
      if (!note) throw new Error("no blocked note yet");
      return note;
    });

  /** The badges the progress line draws: none, the activity tab has states. */
  const headStates = (progress: HTMLElement) =>
    [...progress.querySelectorAll("[data-slot='badge']")].map(
      (badge) => badge.textContent,
    );

  test("the progress line counts the steps in words, and the activity tab lists them", async () => {
    renderAt(`/sessions/${SESSION_ID}`, waitingOnTwo);
    const progress = await sessionProgress();
    await waitFor(() => expect(progress.textContent).toContain("단계 2/2"));
    // Nothing on the line opens or folds: the steps are a tab away.
    expect(within(progress).queryAllByRole("button")).toEqual([]);
    expect(headStates(progress)).toEqual([]);
    expect(screen.queryByRole("region", { name: "단계" })).toBeNull();

    const list = await openSteps();
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((row) => row.getAttribute("data-state")),
    ).toEqual(["done", "approval"]);
  });

  test("the activity tab lists the record by day: answers, tool calls, messages, start and end", async () => {
    renderAt(`/sessions/${SESSION_ID}`, waitingOnTwo);
    await waitFor(() => expect(stream.requests).toHaveLength(1));
    await act(async () => stream.open());
    act(() =>
      stream.emit("ev_call", "tool_use", {
        type: "assistant",
        tool_call: { id: "tu_1", name: "Bash", input: { command: "make" } },
      }),
    );
    act(() =>
      stream.emit("ev_reply", "assistant", {
        type: "assistant",
        text: "고쳤습니다",
      }),
    );
    const record = await openSteps("활동", "기록");
    const rows = () => [
      ...record.querySelectorAll<HTMLElement>("[data-slot=session-record-row]"),
    ];
    await waitFor(() => expect(rows().length).toBe(4));
    // Newest first: what the stream just said, then the turns read.
    const whats = rows().map(
      (row) => row.querySelector("div > span:nth-child(2)")?.textContent,
    );
    expect(whats.slice(-2)).toEqual(["메시지", "세션 시작"]);
    expect(whats).toContain("답함");
    expect(whats).toContain("도구 호출 1");
    // The request still waiting stands over the composer alone, not here too.
    expect(record.querySelector("[data-slot=badge]")).toBeNull();
    expect(screen.getByRole("region", { name: "답변 대기 요청" })).toBeTruthy();
    // Each day is said once, above its first row.
    const days = record.querySelectorAll("h3");
    expect(days.length).toBeGreaterThan(0);
    expect(rows()[0]?.querySelector("h3")).toBeTruthy();
    // Not in the chat's way: drawn only while its tab shows.
    const user = await setupUser();
    await user.click(screen.getByRole("tab", { name: "상세" }));
    expect(document.querySelector("[data-slot=session-record]")).toBeNull();
  });

  test("a closed session's record ends with the session's end", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...waitingOnTwo,
      [`GET /v1/sessions/${SESSION_ID}`]: () =>
        json(200, {
          ...detail,
          admission_state: "closed",
          status: "stopped",
          current_turn_id: null,
          attention: null,
          last_event_at: "2026-10-11T09:00:00.000Z",
        }),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
    });
    const record = await openSteps("활동", "기록");
    const first = await waitFor(() => {
      const row = record.querySelector<HTMLElement>(
        "[data-slot=session-record-row]",
      );
      expect(row).toBeTruthy();
      return row as HTMLElement;
    });
    expect(first.querySelector("[data-slot=badge]")?.textContent).toBe("세션");
    expect(first.textContent).toContain("끝남");
  });

  test("a step row holds its step, state and time only", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...waitingOnTwo,
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, {
          items: [
            turn("1", "completed", {
              context: {
                tokens: 48_200,
                window: 200_000,
                model: "model-default",
                compacted_from_tokens: 161_000,
                compaction: { threshold_tokens: 160_000, max_tokens: 200_000 },
              },
              timing: {
                queued_ms: 400,
                startup_ms: 2_100,
                model_ms: 18_000,
                tool_ms: 13_500,
                approval_wait_ms: 0,
                finishing_ms: 1_000,
                total_ms: 35_000,
              },
            }),
            turn("2", "needs_input"),
          ],
          next_cursor: null,
        }),
    });
    const list = await openSteps();
    const rows = within(list)
      .getAllByRole("listitem")
      .filter((row) => row.hasAttribute("data-state"));
    expect(rows).toHaveLength(2);
    const [ended, waiting] = rows as [HTMLElement, HTMLElement];
    // One line: the step, its state and when; the figures are not there.
    for (const row of [ended, waiting]) {
      expect(row.children).toHaveLength(1);
      expect(row.textContent).not.toContain("토큰");
      expect(row.querySelector("[data-slot=turn-timing-bar]")).toBeNull();
      expect(row.querySelector("time")).toBeTruthy();
    }
    expect(ended.textContent).not.toContain("총 35초");
    expect(ended.textContent).toContain("마침");
    expect(within(ended).queryAllByRole("button")).toEqual([]);
  });

  test.each([
    ["a running step", ["completed", "running"], "단계 2/2"],
    ["finished steps, one failed", ["completed", "failed"], "단계 1/2"],
    ["finished steps, all done", ["completed", "completed"], "단계 2/2"],
  ] as const)(
    "the progress line counts steps as done over total: %s",
    async (_, statuses, said) => {
      const current = statuses[1] === "running" ? "2" : null;
      renderAt(`/sessions/${SESSION_ID}`, {
        ...detailWith({
          status: current ? "running" : "idle",
          current_turn_id: current,
          pending_request_count: 0,
          attention: null,
        }),
        [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
          json(200, { answerable: true, items: [] }),
        [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
          json(200, {
            items: statuses.map((status, index) =>
              turn(String(index + 1), status),
            ),
            next_cursor: null,
          }),
      });
      const progress = await sessionProgress();
      await waitFor(() => expect(progress.textContent).toContain(said));
      expect(within(progress).queryAllByRole("button")).toEqual([]);
      expect(headStates(progress)).toEqual([]);
    },
  );

  test("reads the turns again when they show a turn running that the session no longer runs", async () => {
    let turnReads = 0;
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailWith({
        status: "idle",
        current_turn_id: null,
        attention: null,
      }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () => {
        turnReads += 1;
        return json(200, {
          // The second read still lags; only the third has caught up.
          items: [turn("1", turnReads <= 2 ? "running" : "completed")],
          next_cursor: null,
        });
      },
    });
    const list = await openSteps();
    await waitFor(
      () =>
        expect(within(list).getByRole("listitem").textContent).toContain(
          "마침",
        ),
      { timeout: 4_000 },
    );
    expect(turnReads).toBeGreaterThanOrEqual(3);
    expect(
      within(list).getByRole("listitem").getAttribute("aria-current"),
    ).toBeNull();
    const reads = turnReads;
    await letPass(1_500);
    // Once the reads agree, the rechecks stop.
    expect(turnReads).toBe(reads);
  });

  test("reads the turns again when the session counts a queued turn they lack", async () => {
    let turnReads = 0;
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailWith({
        status: "running",
        current_turn_id: "1",
        queued_turn_count: 1,
        attention: null,
      }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () => {
        turnReads += 1;
        return json(200, {
          // Another client queued turn 2; the first read missed it.
          items:
            turnReads === 1
              ? [turn("1", "running")]
              : [
                  turn("1", "running"),
                  turn("2", "queued", { started_at: null }),
                ],
          next_cursor: null,
        });
      },
    });
    const progress = await sessionProgress();
    await waitFor(() => expect(progress.textContent).toContain("단계 1/2"), {
      timeout: 4_000,
    });
  });

  test("the activity tab says it is loading while the turns are read", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=activity`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        new Promise<Response>(() => {}),
    });
    const panel = await screen.findByRole("tabpanel", { name: "활동" });
    expect((await within(panel).findByRole("status")).textContent).toBe(
      "불러오는 중…",
    );
    expect(within(panel).queryByRole("region", { name: "단계" })).toBeNull();
  });

  test("the activity tab says when the turns could not be read, and reads them again on retry", async () => {
    const user = await setupUser();
    let down = true;
    renderAt(`/sessions/${SESSION_ID}?tab=activity`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}/checkpoints?limit=10`]: () =>
        json(200, {
          session_id: SESSION_ID,
          current_revision: null,
          items: [],
          next_cursor: null,
        }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        down
          ? apiError(503, "BACKEND_UNAVAILABLE", "down")
          : json(200, { items: [turn("1", "completed")], next_cursor: null }),
    });
    const panel = await screen.findByRole("tabpanel", { name: "활동" });
    expect(await within(panel).findByText("불러오지 못했습니다")).toBeTruthy();
    expect(within(panel).queryByRole("region", { name: "단계" })).toBeNull();
    down = false;
    await user.click(within(panel).getByRole("button", { name: "다시 시도" }));
    const list = await within(panel).findByRole("region", { name: "단계" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
  });

  test("lists the turns as steps, a row each with its state as a dot, and marks the current one", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=activity`, waitingOnTwo);
    const list = await screen.findByRole("region", { name: "단계" });
    const [first, second] = within(list).getAllByRole("listitem");
    expect(second?.getAttribute("aria-current")).toBe("step");
    expect(first?.getAttribute("aria-current")).toBeNull();
    // Number (read out), message, state; nothing folds open.
    expect(first?.textContent).toMatch(/^1단계: 지시 1마침/);
    expect(second?.textContent).toMatch(/^2단계: 지시 2승인 대기/);
    expect(within(list).queryAllByRole("button")).toEqual([]);
    for (const row of [first, second])
      expect(row?.querySelector("[data-slot=status-dot]") === null).toBe(false);
    // The current step's message stands out; the others do not.
    expect(
      within(second as HTMLElement).getByText("지시 2").className,
    ).toContain("font-medium");
    expect(
      within(first as HTMLElement).getByText("지시 1").className,
    ).not.toContain("font-medium");
    // What the step waits on is the chat's and the input line's to say.
    expect(list.textContent).not.toContain("승인을 기다리는 도구");
  });

  test("an ended step says when it ended", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailWith({
        status: "idle",
        current_turn_id: null,
        pending_request_count: 0,
        attention: null,
      }),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, {
          items: [
            turn("1", "completed", {
              ended_at: "2026-10-11T08:16:16.000Z",
              timing: {
                queued_ms: 1_000,
                startup_ms: 2_000,
                model_ms: 30_000,
                tool_ms: 90_000,
                approval_wait_ms: 0,
                finishing_ms: 11_000,
                total_ms: 134_000,
              },
            }),
            // From before the parts were recorded; 45 seconds.
            turn("2", "completed", { ended_at: "2026-10-11T08:14:47.000Z" }),
          ],
          next_cursor: null,
        }),
    });
    const list = await openSteps();
    const [recorded, older] = within(list)
      .getAllByRole("listitem")
      .filter((row) => row.hasAttribute("data-state"));
    // When it ended, as a clock time; how long it took is not on the row.
    expect(recorded?.querySelector("time")?.getAttribute("datetime")).toBe(
      "2026-10-11T08:16:16.000Z",
    );
    expect(older?.querySelector("time")?.getAttribute("datetime")).toBe(
      "2026-10-11T08:14:47.000Z",
    );
    expect(recorded?.textContent).not.toMatch(/분|초/);
  });

  test("the requests stand in one box right over the message box, whatever the talk is scrolled to", async () => {
    renderAt(`/sessions/${SESSION_ID}`, waitingOnTwo);
    const row = await screen.findByRole("article", { name: "Bash 도구 사용" });
    const foot = row.closest("[data-slot=chat-foot]") as HTMLElement;
    const box = within(foot).getByRole("textbox", { name: "다음 지시" });
    expect(row.closest("[data-slot=request-stack]")).toBeTruthy();
    expect(
      row.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(foot.contains(screen.getByRole("list", { name: "이벤트" }))).toBe(
      false,
    );
  });

  test("a viewer who may not answer still sees the step wait on approval, with no answer offered", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...waitingOnTwo,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, {
          ...pending,
          answerable: false,
          items: pending.items.map((item) => ({
            ...item,
            turn_id: "2",
            expires_at: LATER,
          })),
        }),
    });
    const list = await openSteps();
    // The step still waits on approval; it is only not this viewer's to give.
    await within(list).findByText("승인 대기");
    expect(screen.queryByRole("button", { name: /^허용: / })).toBeNull();
  });

  test("an answer read before the turn is read again leaves no wait behind", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...waitingOnTwo,
      // The session read after the answer: running, nothing open.
      [`GET /v1/sessions/${SESSION_ID}`]: () =>
        json(200, {
          ...detail,
          status: "running",
          current_turn_id: "2",
          pending_request_count: 0,
          attention: null,
        }),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
    });
    const list = await openSteps();
    await within(list).findByText("진행 중");
    expect(within(list).queryByText("승인 대기")).toBeNull();
    expect(within(list).queryByText("답변 대기")).toBeNull();
  });

  test("a request past its expiry neither asks for input nor holds its step", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...waitingOnTwo,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, {
          ...pending,
          // AT is long past.
          items: pending.items.map((item) => ({ ...item, turn_id: "2" })),
        }),
    });
    const list = await openSteps();
    await within(list).findByText("진행 중");
    expect(within(list).queryByText("승인 대기")).toBeNull();
    expect(screen.queryByRole("button", { name: /^허용: / })).toBeNull();
  });

  test("a request that lapses while the screen is open leaves its answers and its step", async () => {
    const soon = new Date(Date.now() + 1_000).toISOString();
    renderAt(`/sessions/${SESSION_ID}`, {
      ...waitingOnTwo,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, {
          ...pending,
          items: pending.items.map((item) => ({
            ...item,
            turn_id: "2",
            expires_at: soon,
          })),
        }),
    });
    const allow = await screen.findByRole("button", { name: /^허용: / });
    const list = await openSteps();
    expect(within(list).getByText("승인 대기")).toBeTruthy();
    await waitFor(() => expect(allow.isConnected).toBe(false), {
      timeout: 3_000,
    });
    expect(within(list).queryByText("승인 대기")).toBeNull();
  });

  test("a session nothing waits on has no box of requests", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...waitingOnTwo,
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
    });
    expect(within(await openSteps()).queryByText("승인 대기")).toBeNull();
    expect(document.querySelector("[data-slot=request-stack]")).toBeNull();
  });

  test("a blocked session says why under its steps, with the fix where it is", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailWith({
        status: "idle",
        current_turn_id: null,
        pending_request_count: 0,
        agent: {
          id: AGENT_ID,
          name: "Release helper",
          settings_label: "2026-10-30_14:30:28-2",
          settings_is_active: true,
          archived: false,
        },
        attention: {
          code: "CATALOG_MISMATCH",
          reason: "connection_disabled",
        },
      }),
      [`GET /v1/agents/${AGENT_ID}`]:
        agentServer().routes[`GET /v1/agents/${AGENT_ID}`],
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, { items: [turn("1", "completed")], next_cursor: null }),
    });
    const reason =
      "다음 단계를 시작하지 못합니다. 모델 연결이나 저장소 설정이 바뀌어 실행할 수 없습니다.";
    const fix = { name: "에이전트 설정 열기" };
    // Under the talk whatever tab is open, the reason with its fix.
    const note = await blockedNote();
    expect(within(note).getByText(reason)).toBeTruthy();
    expect(within(note).getByRole("link", fix)).toBeTruthy();
    const shown = () =>
      screen.getAllByText(reason).filter((el) => !el.closest("[hidden]"));
    expect(shown()).toHaveLength(1);
    const list = await openSteps();
    // The activity tab says it too, under the steps, with the fix.
    expect(within(list).getByText(reason)).toBeTruthy();
    expect(within(list).getByRole("link", fix)).toBeTruthy();
    expect(shown()).toHaveLength(2);
    // Nothing runs, so no step is current.
    const [only] = within(list).getAllByRole("listitem");
    expect(only?.getAttribute("aria-current")).toBeNull();
    expect(within(only as HTMLElement).queryByText(reason)).toBeNull();
  });

  test("a restore that tries again by itself reads as reopening, not as a fault, until it is given up", async () => {
    let retryAt: string | null = "2026-11-01T00:01:00Z";
    const { services } = renderAt(`/sessions/${SESSION_ID}`, {
      ...detailRoutes,
      [`GET /v1/sessions/${SESSION_ID}`]: () =>
        json(200, {
          ...detail,
          // A restore backing off leaves the stored status at rest.
          status: retryAt === null ? "failed" : "idle",
          admission_state: retryAt === null ? "recovery_required" : "active",
          current_turn_id: null,
          pending_request_count: 0,
          attention: {
            code: "RESTORE_FAILED",
            reason: "execution_gone",
            failures: retryAt === null ? 3 : 1,
            retry_at: retryAt,
          },
        }),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, { items: [turn("1", "completed")], next_cursor: null }),
    });
    const reopening =
      "작업을 다시 여는 중입니다. 보낸 입력은 대기열에서 기다립니다.";
    const line = await within(await blockedNote()).findByText(reopening);
    expect(line.className).toContain("text-muted-foreground");
    expect(line.className).not.toContain("text-destructive");
    // No "cannot start" lead and no failure: nothing is for anyone to fix.
    const said = (text: RegExp) => screen.queryByText(text) !== null;
    expect(said(/다음 단계를 시작하지 못합니다/)).toBe(false);
    expect(said(/작업 공간을 열지 못했습니다/)).toBe(false);
    const head = () => pageHead().textContent;
    expect(head()).not.toContain("확인 필요");

    retryAt = null;
    await act(async () => {
      await services.queryClient.invalidateQueries();
    });
    const given = await screen.findByRole("group", {
      name: "저장한 작업 공간을 열지 못했습니다",
    });
    expect(given.textContent).toContain("3번 열어 봤지만 되지 않았습니다.");
    expect(screen.queryByText(reopening) === null).toBe(true);
    expect(head()).toContain("확인 필요");
  });

  test("a blocked step's reason shows under the talk, and in the activity tab under that step", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...waitingOnTwo,
      [`GET /v1/sessions/${SESSION_ID}`]: () =>
        json(200, {
          ...detail,
          current_turn_id: "2",
          attention: {
            code: "CATALOG_MISMATCH",
            reason: "connection_disabled",
          },
        }),
    });
    const reason = "모델 연결이나 저장소 설정이 바뀌어 실행할 수 없습니다.";
    expect(within(await blockedNote()).getByText(reason)).toBeTruthy();
    const list = await openSteps();
    const [first, second] = within(list).getAllByRole("listitem");
    expect(within(second as HTMLElement).getByText(reason)).toBeTruthy();
    expect(within(first as HTMLElement).queryByText(reason)).toBeNull();
    // Once under the talk, once in its step; never a third time.
    expect(screen.getAllByText(reason)).toHaveLength(2);
  });

  test("a step a lost worker cut off offers to continue in its place", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailWith({
        status: "idle",
        current_turn_id: null,
        pending_request_count: 0,
        attention: null,
      }),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, {
          items: [
            turn("1", "failed", {
              terminal_reason: "worker_ownership_lost",
              created_by: { user_id: OTHER_ID, display_name: "김하나" },
            }),
          ],
          next_cursor: null,
        }),
    });
    const list = await openSteps();
    const [only] = within(list).getAllByRole("listitem");
    expect(
      await within(only as HTMLElement).findByText(
        "작업자가 세션을 놓쳐 이 단계가 중간에 끊겼습니다.",
      ),
    ).toBeTruthy();
    const button = within(only as HTMLElement).getByRole("button", {
      name: "이 단계 이어서 하기",
    });
    // All of the words, not one cut line of them, and whose they were.
    const words = within(only as HTMLElement).getByText("지시 1");
    expect(words.className).not.toContain("truncate");
    for (const above of [
      words,
      within(only as HTMLElement).getByText("김하나"),
    ]) {
      expect(
        above.compareDocumentPosition(button) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    expect(
      within(only as HTMLElement).queryByText(
        "마지막 저장 뒤에 한 일은 남아 있을 수 있습니다.",
      ),
    ).toBeNull();
  });

  test("a step that may have done something outside says beside the way on that this is checked first", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailWith({
        status: "idle",
        current_turn_id: null,
        pending_request_count: 0,
        attention: null,
      }),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, {
          items: [
            turn("1", "failed", {
              terminal_reason: "storage_unavailable",
              may_have_reached_outside: true,
              created_by: { user_id: OTHER_ID, display_name: "김하나" },
            }),
          ],
          next_cursor: null,
        }),
    });
    const list = await openSteps();
    expect(
      await within(list).findByText(
        "이어서 하면, push나 댓글처럼 바깥에 이미 한 일이 있는지 먼저 확인하라고 에이전트에게 알립니다.",
      ),
    ).toBeTruthy();
  });

  test("a step whose worker went away says so with no cause, and what may remain beside the way on", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...detailWith({
        status: "idle",
        current_turn_id: null,
        pending_request_count: 0,
        attention: null,
      }),
      [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
        json(200, {
          items: [
            turn("1", "failed", {
              terminal_reason: "worker_gone",
              created_by: { user_id: OTHER_ID, display_name: "김하나" },
            }),
          ],
          next_cursor: null,
        }),
    });
    const list = await openSteps();
    const [only] = within(list).getAllByRole("listitem");
    expect(
      await within(only as HTMLElement).findByText("하던 턴이 끊겼습니다."),
    ).toBeTruthy();
    expect(
      within(only as HTMLElement).getByText(
        "마지막 저장 뒤에 한 일은 남아 있을 수 있습니다.",
      ),
    ).toBeTruthy();
    expect(
      within(only as HTMLElement).getByRole("button", {
        name: "이 단계 이어서 하기",
      }),
    ).toBeTruthy();
    expect(
      within(only as HTMLElement).queryByText(
        "작업자가 세션을 놓쳐 이 단계가 중간에 끊겼습니다.",
      ),
    ).toBeNull();
  });

  test.each([
    ["en", "Step 2/2", ["Activity", "Steps"], "Awaiting approval", /^Deny: /],
    [
      "ja",
      "ステップ 2/2",
      ["アクティビティ", "ステップ"],
      "承認待ち",
      /^拒否: /,
    ],
  ] as const)(
    "in %s the steps and the requests speak it",
    async (locale, count, [tab, region], waiting, deny) => {
      renderAt(`/sessions/${SESSION_ID}`, waitingOnTwo, locale);
      const progress = await sessionProgress();
      await waitFor(() => expect(progress.textContent).toContain(count));
      const [, second] = within(await openSteps(tab, region)).getAllByRole(
        "listitem",
      );
      expect(within(second as HTMLElement).getByText(waiting)).toBeTruthy();
      expect(screen.getByRole("button", { name: deny })).toBeTruthy();
    },
  );
});
