import {
  afterEach,
  describe,
  expect,
  onTestFinished,
  setSystemTime,
  test,
} from "bun:test";
import type {
  ModelCall,
  ModelCallDetailResponse,
  ModelCallSummaryResponse,
} from "@werft-ai/contracts";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import { assignedAgents } from "../test-support/agent-admins.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  USER_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";
import {
  filtersOf,
  modelCallsSearch,
  picksOf,
  searchOfCost,
  searchOfPicks,
} from "./model-calls-search.ts";

const { cleanup, fireEvent, renderAt, screen, waitFor, within } =
  await appHarness();

const NOW = new Date("2026-12-16T14:16:00.000Z");
const HOUR = 3_600_000;
const FIRST = Date.parse("2026-12-15T15:00:00.000Z");
const AGENT = crypto.randomUUID();
const SESSION = crypto.randomUUID();

const NO_TOKENS = { input: 0, output: 0, cache_creation: 0, cache_read: 0 };
const TOKENS = { input: 20, output: 50, cache_creation: 20, cache_read: 60 };

const call = (at: string, figures: Partial<ModelCall> = {}): ModelCall => ({
  id: crypto.randomUUID(),
  ended_at: `2026-12-16T${at}.000Z`,
  result: "succeeded",
  kind: "session",
  model: "claude-opus-5-5",
  connection_id: "기본 연결",
  agent_id: AGENT as ModelCall["agent_id"],
  agent_label: "배포 지기",
  session_id: SESSION as ModelCall["session_id"],
  conversation_id: null,
  conversation_kind: null,
  place_label: "결제 모듈 올리기",
  turn_sequence: 2,
  turn_call: 3,
  tokens: TOKENS,
  first_response_ms: 900,
  duration_ms: 2_100,
  ...figures,
});
const CALLS = [
  call("14:12:00"),
  call("13:30:00", {
    result: "busy",
    tokens: null,
    first_response_ms: null,
    duration_ms: 1_700,
  }),
  call("13:10:00", {
    kind: "m2",
    session_id: null,
    conversation_id: crypto.randomUUID(),
    conversation_kind: "channel",
    place_label: "릴리스",
    turn_sequence: null,
    turn_call: null,
  }),
  call("12:05:00", { result: "stopped", duration_ms: 12_000 }),
];

/** A day's summary: the calls above by their hours, or none. */
function summary(
  figures: Partial<ModelCallSummaryResponse> = {},
): ModelCallSummaryResponse {
  const results = { succeeded: 2, busy: 1, stopped: 1 };
  return {
    period: {
      since: new Date(FIRST).toISOString(),
      until: new Date(FIRST + 24 * HOUR).toISOString(),
    },
    refreshed_at: NOW.toISOString(),
    recorded_since: "2026-10-01T00:00:00.000Z",
    buckets: Array.from({ length: 24 }, (_, index) => ({
      since: new Date(FIRST + index * HOUR).toISOString(),
      results: index === 22 ? results : {},
      tokens: index === 22 ? TOKENS : NO_TOKENS,
      first_response:
        index === 22
          ? { p50_ms: 900, p95_ms: 2_000 }
          : { p50_ms: null, p95_ms: null },
    })),
    first_response: { p50_ms: 900, p95_ms: 2_000 },
    period_call_count: 4,
    filters: {
      results,
      slow: 1,
      models: [{ key: "claude-opus-5-5", results }],
      agents: [{ key: AGENT, label: "배포 지기", results }],
      connections: [{ key: "기본 연결", results }],
      kinds: [
        { key: "session", results: { succeeded: 1, busy: 1, stopped: 1 } },
        { key: "m2", results: { succeeded: 1 } },
      ],
    },
    ...figures,
  };
}
const EMPTY = summary({
  buckets: summary().buckets.map((bucket) => ({
    ...bucket,
    results: {},
    tokens: NO_TOKENS,
    first_response: { p50_ms: null, p95_ms: null },
  })),
  first_response: { p50_ms: null, p95_ms: null },
  period_call_count: 0,
  filters: {
    results: {},
    slow: 0,
    models: [],
    agents: [],
    connections: [],
    kinds: [],
  },
});

const detail = (of: ModelCall): ModelCallDetailResponse => ({
  call: of,
  http_status: of.result === "busy" ? 529 : 200,
  provider_request_id: null,
  attempt_id: `att_${crypto.randomUUID()}`,
  conversation_turn_id: null,
  execution_id: null,
  trace_id: null,
  cost_usd: null,
  cost_estimated: false,
  usual: {
    call_count: 0,
    first_response_ms: null,
    answer_ms: null,
    cache_read_share: null,
  },
  near: { call_count: 1, position: 1, items: [of] },
});

const page = (items: readonly ModelCall[]) => ({ items, next_cursor: null });
const BASE = "GET /v1/usage/model-calls";
const routes = (more: Routes = {}, account = me()): Routes => ({
  "GET /v1/auth/me": () => json(200, account),
  "GET /v1/assigned-agents": () => json(200, { items: [] }),
  [`${BASE}/summary`]: () => json(200, summary()),
  [`${BASE}/duration`]: () => json(200, { p50_ms: 1_900 }),
  [`${BASE}/connections`]: () =>
    json(200, {
      period: summary().period,
      refreshed_at: NOW.toISOString(),
      connections: [
        {
          connection_id: "기본 연결",
          state: "recovered",
          call_count: 3,
          failed_count: 1,
          first_response_p50_ms: 900,
          last_failed_at: "2026-12-16T13:30:00.000Z",
          succeeded_since: 1,
        },
      ],
    }),
  [`${BASE}/busy`]: () => json(200, { spells: [] }),
  [BASE]: () => json(200, page(CALLS)),
  ...Object.fromEntries(
    CALLS.map((one) => [`${BASE}/${one.id}`, () => json(200, detail(one))]),
  ),
  ...more,
});
const at = (search = "", more: Routes = {}, account = me()) => {
  setSystemTime(NOW);
  return renderAt(
    `/operations/model-calls${search}`,
    routes(more, account),
    "ko",
  );
};
type Shown = ReturnType<typeof renderAt>;
const asked = ({ api }: Shown, path: string) =>
  api.calls
    .filter((one) => `GET ${one.path}` === `${BASE}${path}`)
    .map((one) => new URLSearchParams(one.search));
const list = () => screen.findByRole("table", { name: "호출" });
const graph = () => screen.findByRole("group", { name: /그래프$/ });
/** The figures over the graph, each as one text with its unit. */
const figureTexts = () =>
  [...document.querySelectorAll('[data-slot="stat-value"]')].map(
    (figure) => figure.textContent,
  );
const findFigure = (text: string) =>
  waitFor(() => expect(figureTexts()).toContain(text));

afterEach(() => {
  cleanup();
  setSystemTime();
});

describe("모델 호출 탭", () => {
  test("목록, 합계, 그래프, 연결 상태를 따로 읽어 보이고, 사람이 멈춘 호출은 비율에서 뺀다", async () => {
    const shown = at();
    const rows = within(await list()).getAllByRole("button", {
      name: /호출 열기$/,
    });
    expect(rows).toHaveLength(8);
    const figures = await screen.findByRole("region", { name: "모델 호출" });
    // Two of three: the one a person stopped is in neither number.
    await findFigure("66.7%");
    expect(
      [...figures.querySelectorAll('[data-slot="stat-card"]')].map(
        (card) => card.textContent,
      ),
    ).toEqual([
      "성공한 호출실패 1개 보기실패 1개66.7%호출 4개",
      "첫 응답 중앙값0.9초95%가 2.0초 안에",
      "토큰150입력과 출력, 캐시",
      "캐시 사용 비율60.0%캐시에서 읽은 입력",
    ]);
    expect(
      within(screen.getByRole("group", { name: "연결 상태" })).getByRole(
        "button",
        { name: /기본 연결.*3개 중 1개/ },
      ),
    ).toBeTruthy();
    for (const path of ["", "/summary", "/busy"]) {
      expect(asked(shown, path).map((query) => query.get("scope"))).toEqual([
        "all",
      ]);
    }
    // No filter narrows it, so neither is it told of one.
    expect(asked(shown, "/connections").map(String)).toEqual(["period=24h"]);
    expect(asked(shown, "/duration")).toEqual([]);
  });

  test("숫자를 이루는 값은 그래프의 범례에서 읽고, 걸린 시간은 그 그래프를 볼 때만 묻는다", async () => {
    const shown = at();
    const user = await setupUser();
    await graph();
    const keys = () =>
      [
        ...(document.querySelector('[data-slot="call-graph"] ul')?.children ??
          []),
      ].map((key) => key.textContent);
    await user.click(screen.getByRole("button", { name: "토큰과 캐시" }));
    await waitFor(() =>
      expect(keys()).toEqual([
        "캐시 읽기60",
        "입력20",
        "캐시 쓰기20",
        "출력50",
        "캐시 사용 비율",
      ]),
    );
    expect(asked(shown, "/duration")).toEqual([]);
    await user.click(screen.getByRole("button", { name: "첫 응답 시간" }));
    await waitFor(() =>
      expect(keys()).toEqual([
        "중앙값0.9초",
        "95%가 이 안에2.0초",
        "소요 시간 중앙값1.9초",
      ]),
    );
    expect(asked(shown, "/duration")).toHaveLength(1);
  });

  test("[실패 보기]는 실패한 호출만 남기고, 고른 것은 숫자 위에 빼는 단추와 함께 있다", async () => {
    const shown = at();
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: /^실패 1개 보기/ }),
    );
    await waitFor(() =>
      expect(asked(shown, "").at(-1)?.getAll("result")).toHaveLength(4),
    );
    const chips = document.querySelector('[data-slot="call-chips"]');
    const figures = await screen.findByRole("region", { name: "모델 호출" });
    expect(
      chips !== null &&
        (chips.compareDocumentPosition(figures) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0,
    ).toBe(true);
    // Kept already, so nothing is left for it to do.
    expect(within(figures).queryByRole("button") === null).toBe(true);
  });

  test("값이 하나뿐인 필터는 없고, 주소가 고른 것이면 지울 수 있게 남는다", async () => {
    at();
    await list();
    const filter = await screen.findByRole("complementary", { name: "필터" });
    await within(filter).findByText("용도");
    expect(within(filter).queryByText("에이전트")).toBeNull();
    expect(within(filter).queryByText("연결")).toBeNull();
    cleanup();
    at(`?agent=${AGENT}`);
    await list();
    expect(
      await screen.findByRole("checkbox", { name: /배포 지기/ }),
    ).toBeTruthy();
  });

  test("실패한 호출을 열면 모델 회사가 준 번호가 보이고, 성공한 호출에는 없다", async () => {
    at(`?call=${CALLS[1]?.id}`);
    const dialog = await screen.findByRole("dialog", { name: "호출 상세" });
    expect(await within(dialog).findByText("HTTP 529")).toBeTruthy();
    cleanup();
    at(`?call=${CALLS[0]?.id}`);
    const other = await screen.findByRole("dialog", { name: "호출 상세" });
    await within(other).findByText("턴 시도 ID");
    expect(within(other).queryByText(/HTTP/)).toBeNull();
  });

  test("합계가 늦어도 목록은 보이고, 합계를 못 읽으면 그 자리에만 다시 시도가 있다", async () => {
    let answer: (response: Response) => void = () => {};
    const held = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    at("", { [`${BASE}/summary`]: () => held });
    expect(await list()).toBeTruthy();
    expect(figureTexts()).not.toContain("66.7%");
    answer(json(500, { error: { code: "INTERNAL", message: "x" } }));
    expect(
      await screen.findAllByRole("button", { name: "다시 시도" }),
    ).toHaveLength(1);
    expect(screen.getByRole("table", { name: "호출" })).toBeTruthy();
  });

  test("그래프의 범례는 없는 결과를 쓰지 않고, 멈춤과 모름은 한 조각이다", async () => {
    at();
    await graph();
    // The table for screen readers names it too.
    const legend = screen
      .getAllByText("사람이 멈춤·끝을 모름")
      .map((name) => name.closest("ul"))
      .find((list) => list !== null);
    expect([...(legend?.children ?? [])].map((key) => key.textContent)).toEqual(
      ["성공2", "모델이 붐빔1", "사람이 멈춤·끝을 모름1", "첫 응답 중앙값"],
    );
  });

  test("끌거나 키로 고른 시간은 주소와 목록에 가고, 합계는 그 부분을 따로 묻는다", async () => {
    const shown = at();
    const plot = await graph();
    fireEvent.keyDown(plot, { key: "End" });
    fireEvent.keyDown(plot, { key: "ArrowLeft", shiftKey: true });
    fireEvent.keyDown(plot, { key: "Enter" });
    const picked = {
      from: "2026-12-16T13:00:00.000Z",
      to: "2026-12-16T15:00:00.000Z",
    };
    await waitFor(() =>
      expect(asked(shown, "").at(-1)?.get("from")).toBe(picked.from),
    );
    expect(asked(shown, "").at(-1)?.get("to")).toBe(picked.to);
    expect(asked(shown, "/summary").at(-1)?.get("from")).toBe(picked.from);
    const address = new URLSearchParams(shown.history.location.search);
    expect(address.get("from")).toBe(picked.from);

    // A drag over the first two bars of the 800 px a test's page has.
    const pointer = (clientX: number) => ({ button: 0, clientX, pointerId: 1 });
    fireEvent.pointerDown(plot, pointer(50));
    fireEvent.pointerMove(plot, pointer(90));
    fireEvent.pointerUp(plot, pointer(90));
    await waitFor(() =>
      expect(asked(shown, "").at(-1)?.get("from")).toBe(
        "2026-12-15T15:00:00.000Z",
      ),
    );
    expect(asked(shown, "").at(-1)?.get("to")).toBe("2026-12-15T17:00:00.000Z");
    fireEvent.keyDown(plot, { key: "Escape" });
    await waitFor(() =>
      expect(
        new URLSearchParams(shown.history.location.search).has("from"),
      ).toBe(false),
    );
  });

  test("거르개는 주소에 남고, CSV는 보이는 것과 같은 조건으로 받는다", async () => {
    const both = summary();
    const [busy] = both.filters.connections;
    if (busy === undefined) throw new Error("no connection");
    const two = {
      [`${BASE}/summary`]: () =>
        json(200, {
          ...both,
          filters: {
            ...both.filters,
            connections: [busy, { ...busy, key: "사내 연결" }],
          },
        }),
    };
    const shown = at("?period=7d", two);
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: /^실패 1개 보기/ }),
    );
    const failed = ["busy", "refused", "model_error", "interrupted"];
    await waitFor(() =>
      expect(asked(shown, "").at(-1)?.getAll("result")).toEqual(failed),
    );
    await user.click(
      await screen.findByRole("checkbox", { name: /기본 연결/ }),
    );
    await waitFor(() =>
      expect(asked(shown, "").at(-1)?.get("connection_id")).toBe("기본 연결"),
    );
    const file = await screen.findByRole("link", { name: "CSV 내려받기" });
    const query = new URL(file.getAttribute("href") ?? "", "https://x.test");
    expect(query.pathname).toBe("/v1/usage/model-calls/file");
    expect(query.searchParams.getAll("result")).toEqual(failed);
    expect(query.searchParams.get("connection_id")).toBe("기본 연결");
    expect(query.searchParams.get("period")).toBe("7d");
    expect(query.searchParams.get("language")).toBe("ko");

    const again = shown.history.location.href;
    cleanup();
    const next = renderAt(again, routes());
    await list();
    expect(asked(next, "")[0]?.getAll("result")).toEqual(failed);
    await user.click(
      await screen.findByRole("button", { name: "필터 지우기" }),
    );
    await waitFor(() =>
      expect(asked(next, "").at(-1)?.getAll("result")).toEqual([]),
    );
  });

  test("글자를 이어 치면 앞의 찾기를 끊고, 늦게 온 앞의 답은 새 답을 덮지 않는다", async () => {
    const [first, second] = CALLS;
    if (!first || !second) throw new Error("no call");
    const early: { path: string; signal: AbortSignal; answer: () => void }[] =
      [];
    const held =
      (path: string, now: () => Response, late: () => Response) =>
      (request: Request): Response | Promise<Response> => {
        if (new URL(request.url).searchParams.get("q") !== "결제") return now();
        const { promise, resolve } = Promise.withResolvers<Response>();
        early.push({
          path,
          signal: request.signal,
          answer: () => resolve(late()),
        });
        return promise;
      };
    const spells = () => json(200, { spells: [] });
    at("", {
      [BASE]: held(
        "",
        () => json(200, page([second])),
        () => json(200, page([first, second])),
      ),
      [`${BASE}/summary`]: held(
        "/summary",
        () => json(200, summary()),
        () => json(200, EMPTY),
      ),
      [`${BASE}/busy`]: held("/busy", spells, spells),
    });
    const user = await setupUser();
    const box = await screen.findByRole("searchbox", { name: /찾기/ });
    await user.type(box, "결제");
    const paths = ["", "/busy", "/summary"];
    await waitFor(() =>
      expect(early.map(({ path }) => path).sort()).toEqual(paths),
    );
    expect(early.some(({ signal }) => signal.aborted)).toBe(false);
    await user.type(box, " 모듈");
    await waitFor(() =>
      expect(early.every(({ signal }) => signal.aborted)).toBe(true),
    );
    await findFigure("66.7%");
    for (const { answer } of early) answer();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(early).toHaveLength(paths.length);
    expect(
      within(await list()).getAllByRole("button", { name: /호출 열기$/ }),
    ).toHaveLength(2);
    expect(figureTexts()).toContain("66.7%");
  });

  test("번호를 붙여 넣으면 기간과 필터에 상관없이 찾고, Enter가 하나뿐인 호출을 연다", async () => {
    const [only] = CALLS;
    if (only === undefined) throw new Error("no call");
    const shown = at("", {
      [`${BASE}/find`]: () => json(200, { found: "call", ...page([only]) }),
    });
    const user = await setupUser();
    const box = await screen.findByRole("searchbox", { name: /ID로 찾기$/ });
    await list();
    const before = asked(shown, "").length;
    await user.type(box, `${only.id}{Enter}`);
    const dialog = await screen.findByRole("dialog", { name: "호출 상세" });
    expect(within(dialog).getByText("1/1")).toBeTruthy();
    expect(asked(shown, "/find").map((query) => query.get("number"))).toEqual([
      only.id,
    ]);
    expect(asked(shown, "")).toHaveLength(before);
  });

  test("없는 번호는 볼 수 없는 호출일 수도 있다고 하고, 추적 ID는 아무것도 묻지 않고 모양만으로 답한다", async () => {
    const number = crypto.randomUUID();
    at(`?q=${number}`, {
      [`${BASE}/find`]: () => json(200, { found: null, ...page([]) }),
    });
    expect(
      await screen.findByText("이 ID의 호출을 찾지 못했습니다."),
    ).toBeTruthy();
    expect(screen.getByText(/볼 수 없는 호출도 여기에/)).toBeTruthy();
    cleanup();

    const shown = at("?q=0af7651916cd43dd8448eb211c80319c");
    expect(
      await screen.findByText(
        "추적 ID로는 찾을 수 없습니다. 모델 호출 ID나 세션 ID로 찾아 주세요.",
      ),
    ).toBeTruthy();
    await findFigure("66.7%");
    expect([...asked(shown, "/find"), ...asked(shown, "")]).toEqual([]);
    expect(asked(shown, "/summary").map((query) => query.has("q"))).toEqual([
      false,
    ]);
  });

  test("번호의 앞 여덟 자로도 찾고, 없으면 이름에서 찾은 뒤 그 번호가 없다고 한다", async () => {
    const [only] = CALLS;
    if (only === undefined) throw new Error("no call");
    const found = (items: readonly ModelCall[]) => ({
      [`${BASE}/find`]: () =>
        json(200, { found: items.length > 0 ? "call" : null, ...page(items) }),
    });
    const number = only.id.slice(0, 8);
    // Quoted, as the app writes one that would read as a figure (1234e567).
    const shown = at(`?q=${encodeURIComponent(`"${number}"`)}`, found([only]));
    expect(
      await screen.findByText(/기간과 필터에 상관없이 찾았습니다/),
    ).toBeTruthy();
    expect(asked(shown, "/find").map((query) => query.get("number"))).toEqual([
      number,
    ]);
    cleanup();

    // A date is as long as a short number.
    const dated = at("?q=20261225", found([]));
    await list();
    expect(asked(dated, "").map((query) => query.get("q"))).toEqual([
      "20261225",
    ]);
    cleanup();

    at("?q=00000000", {
      ...found([]),
      [BASE]: () => json(200, page([])),
      [`${BASE}/summary`]: () => json(200, EMPTY),
    });
    expect(
      await screen.findByText("이 ID의 호출을 찾지 못했습니다."),
    ).toBeTruthy();
    cleanup();

    at("?q=없는 말", {
      [BASE]: () => json(200, page([])),
      [`${BASE}/summary`]: () => json(200, EMPTY),
    });
    expect(
      await screen.findByRole("button", { name: "필터 지우기" }),
    ).toBeTruthy();
    expect(screen.queryByText(/부른 일이 없습니다/)).toBeNull();
  });

  test("호출을 열면 주소에 남고, J와 K가 목록의 앞뒤로 옮기며, 볼 수 있는 번호만 있다", async () => {
    const shown = at();
    const user = await setupUser();
    const [first] = within(await list()).getAllByRole("button", {
      name: /호출 열기$/,
    });
    if (first === undefined) throw new Error("no row");
    await user.click(first);
    const dialog = await screen.findByRole("dialog", { name: "호출 상세" });
    expect(await within(dialog).findByText("1/4")).toBeTruthy();
    expect(await within(dialog).findByText("턴 시도 ID")).toBeTruthy();
    expect(within(dialog).queryByText("추적 ID")).toBeNull();
    expect(within(dialog).queryByText("작업자 실행 ID")).toBeNull();
    await user.keyboard("j");
    expect(
      await within(dialog).findByText(/모델 회사가 요청을 더 받지 않았습니다/),
    ).toBeTruthy();
    expect(new URLSearchParams(shown.history.location.search).get("call")).toBe(
      CALLS[1]?.id ?? "",
    );
    await user.keyboard("k{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(shown.history.location.search).not.toContain("call=");
  });

  // 2 s to the first response, 8 s for the rest.
  test.each([
    ["평소와 비슷하면", 1_500, 7_000, []],
    ["첫 응답만 늦으면", 400, 7_000, ["첫 응답이 평소(0.4초)보다 늦었습니다."]],
    [
      "답만 오래 걸리면",
      1_500,
      3_000,
      ["답 생성이 평소(3.0초)보다 오래 걸렸습니다."],
    ],
    ["견줄 것이 없으면", null, null, []],
  ])("%s 다른 것만 말한다", async (_, first_response_ms, answer_ms, lines) => {
    const slow = call("14:12:00", {
      first_response_ms: 2_000,
      duration_ms: 10_000,
    });
    at(`?call=${slow.id}`, {
      [`${BASE}/${slow.id}`]: () =>
        json(200, {
          ...detail(slow),
          usual: {
            call_count: first_response_ms === null ? 0 : 12,
            first_response_ms,
            answer_ms,
            cache_read_share: null,
          },
        }),
    });
    const dialog = await screen.findByRole("dialog", { name: "호출 상세" });
    await within(dialog).findByText("턴 시도 ID");
    expect(
      within(dialog)
        .queryAllByText(/평소/)
        .map((line) => line.textContent),
    ).toEqual(lines);
  });

  test("성공한 호출은 결과를 적지 않고, ID는 접혀 있으며, 링크 복사는 늘 보인다", async () => {
    at(`?call=${CALLS[0]?.id}`);
    const dialog = await screen.findByRole("dialog", { name: "호출 상세" });
    const id = await within(dialog).findByText("모델 호출 ID");
    expect(within(dialog).queryByText("성공")).toBeNull();
    const fold = id.closest("details");
    expect(fold?.open).toBe(false);
    expect(fold?.querySelector("summary")?.textContent).toBe("ID 보기");
    expect(
      within(dialog)
        .getByRole("button", { name: "링크 복사" })
        .closest("details"),
    ).toBeNull();
    expect(dialog.textContent).not.toContain("번호");
    expect(within(dialog).queryByText("모름")).toBeNull();
    cleanup();
    at(`?call=${CALLS[1]?.id}`);
    const failed = await screen.findByRole("dialog", { name: "호출 상세" });
    expect(await within(failed).findByText("모델이 붐빔")).toBeTruthy();
    // A count nobody measured is said to be unknown, not left out.
    expect(within(failed).getByRole("row", { name: "토큰 모름" })).toBeTruthy();
  });

  test("호출이 부른 도구는 그 도구의 활동으로 이어지고, 이을 것이 없으면 자리도 없다", async () => {
    const [used, none] = CALLS;
    if (used === undefined || none === undefined) throw new Error("no call");
    at(`?call=${used.id}`, {
      [`${BASE}/${used.id}`]: () =>
        json(200, {
          ...detail(used),
          tools: [
            ["Bash", 3_120, "ok"],
            ["Bash", null, "unknown"],
          ].map(([name, duration_ms, outcome]) => ({
            name,
            occurred_at: used.ended_at,
            duration_ms,
            outcome,
          })),
        }),
    });
    const dialog = await screen.findByRole("dialog", { name: "호출 상세" });
    const heading = { name: "사용한 도구" };
    await within(dialog).findByRole("heading", heading);
    expect(
      within(dialog)
        .getAllByRole("link", { name: "Bash" })
        .map((link) => link.getAttribute("href")),
    ).toEqual(
      Array.from(
        { length: 2 },
        () => "/operations/tools?scope=installation&tool=Bash",
      ),
    );
    expect(within(dialog).getByText("결과 모름")).toBeTruthy();
    // An answer from an API that has no `tools` yet is of the same look.
    const user = await setupUser();
    await user.keyboard("j");
    expect(
      await within(dialog).findByText(/모델 회사가 요청을 더 받지 않았습니다/),
    ).toBeTruthy();
    expect(within(dialog).queryByRole("heading", heading)).toBeNull();
  });

  test("Slack 대화의 호출은 채널 이름으로, 볼 수 없는 채널이면 비공개 채널이라고만, 이름을 모르면 대화라고 나온다", async () => {
    const chat = {
      kind: "m2",
      session_id: null,
      conversation_id: crypto.randomUUID(),
      conversation_kind: "channel",
      turn_sequence: null,
      turn_call: null,
      place_label: null,
    } as const;
    const items = [
      call("14:12:00", { ...chat, place_label: "deploys" }),
      call("13:30:00", { ...chat, place_private: true }),
      call("13:10:00", chat),
    ];
    at("", { [BASE]: () => json(200, page(items)) });
    const [, ...rows] = within(await list()).getAllByRole("row");
    expect(
      rows.map((row) =>
        ["#deploys", "비공개 채널", "대화"].map(
          (place) => within(row).queryAllByText(place).length > 0,
        ),
      ),
    ).toEqual([
      [true, false, expect.any(Boolean)],
      [false, true, expect.any(Boolean)],
      [false, false, true],
    ]);
  });

  test("볼 수 없는 에이전트는 삭제된 것이라고 하지 않고, 에이전트로 가는 링크도 번호도 없다", async () => {
    const chat = {
      kind: "m2",
      session_id: null,
      conversation_id: crypto.randomUUID(),
      conversation_kind: "channel",
      turn_sequence: null,
      turn_call: null,
    } as const;
    const nameless = { agent_id: null, agent_label: null };
    const known = call("14:12:00", chat);
    const hidden = call("13:30:00", {
      ...chat,
      ...nameless,
      agent_hidden: true,
    });
    const deleted = call("13:10:00", { ...chat, ...nameless });
    const items = [known, hidden, deleted];
    const shownWith = async (of: ModelCall) => {
      at(`?call=${of.id}`, {
        [BASE]: () => json(200, page(items)),
        ...Object.fromEntries(
          items.map((one) => [
            `${BASE}/${one.id}`,
            () => json(200, detail(one)),
          ]),
        ),
      });
      const dialog = await screen.findByRole("dialog", { name: "호출 상세" });
      await within(dialog).findByText("턴 시도 ID");
      const words = dialog.textContent ?? "";
      const link = within(dialog).queryByRole("link", {
        name: "대화 기록에서 보기",
      });
      const rows = screen.getByRole("table", { name: "호출", hidden: true });
      const listed = rows.textContent ?? "";
      cleanup();
      return {
        listed: ["볼 수 없는 에이전트", "삭제된 에이전트"].every((name) =>
          listed.includes(name),
        ),
        hidden: words.includes("볼 수 없는 에이전트"),
        deleted: words.includes("삭제된 에이전트"),
        link: link !== null,
        number: words.includes("에이전트 ID"),
      };
    };
    const none = { listed: true, link: false, number: false };
    expect(await shownWith(hidden)).toEqual({
      ...none,
      hidden: true,
      deleted: false,
    });
    expect(await shownWith(deleted)).toEqual({
      ...none,
      hidden: false,
      deleted: true,
    });
    expect(await shownWith(known)).toEqual({
      listed: true,
      hidden: false,
      deleted: false,
      link: true,
      number: true,
    });
  });

  test("볼 수 없는 호출의 주소는 없는 번호와 같은 글이다", async () => {
    const id = crypto.randomUUID();
    at(`?call=${id}`, {
      [`${BASE}/${id}`]: () => apiError(404, "NOT_FOUND", "no such call"),
    });
    const dialog = await screen.findByRole("dialog", { name: "호출 상세" });
    expect(
      await within(dialog).findByText("이 ID의 호출을 찾지 못했습니다."),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: "다시 시도" }),
    ).toBeNull();
  });

  test("멤버는 자기 것만 보고, 관리하는 에이전트가 있으면 고를 수 있다", async () => {
    const shown = at("", {}, memberMe());
    await list();
    expect(screen.queryByRole("group", { name: "누구의 호출" })).toBeNull();
    expect(screen.queryByText("워크스페이스 전체")).toBeNull();
    expect(asked(shown, "/summary")[0]?.get("scope")).toBe("me");
    cleanup();

    const manager = at(
      "",
      {
        "GET /v1/assigned-agents": () =>
          assignedAgents([
            {
              id: AGENT,
              workspace_id: WORKSPACE_ID,
              slug: "deploy",
              name: "배포 지기",
              description: null,
              managing_team_id: crypto.randomUUID(),
              managing_team_name: "플랫폼 팀",
              status: "active",
              agent_account_public_channels: false,
              active_settings_id: null,
              activation_revision: -1,
              packages_enabled: false,
              security_level: "standard",
              docker_policy: "repository",
              dm_enabled: true,
              without_manager: false,
              without_manager_since: null,
              created_by: USER_ID,
              created_at: "2026-10-01T00:00:00.000Z",
              updated_at: "2026-10-01T00:00:00.000Z",
            },
          ]),
      },
      memberMe(),
    );
    const user = await setupUser();
    await user.click(await screen.findByText("내 담당 에이전트"));
    await waitFor(() =>
      expect(asked(manager, "/summary").at(-1)?.get("scope")).toBe("all"),
    );
  });

  test("호출이 없는 기간은 더 긴 기간을 권하고, 기록을 시작한 날을 알린다", async () => {
    const shown = at("?period=7d", {
      [`${BASE}/summary`]: () =>
        json(200, { ...EMPTY, recorded_since: "2026-12-16T09:00:00.000Z" }),
      [BASE]: () => json(200, page([])),
    });
    expect(
      await screen.findByText("지난 7일 동안 모델을 부른 일이 없습니다."),
    ).toBeTruthy();
    expect(screen.getByText(/^09:00부터 기록했습니다/)).toBeTruthy();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "30일 보기" }));
    await waitFor(() =>
      expect(asked(shown, "").at(-1)?.get("period")).toBe("30d"),
    );
  });

  test("조건에 맞는 호출이 없으면 필터를 지우게 한다", async () => {
    const shown = at("?slow=true", {
      [`${BASE}/summary`]: () => json(200, { ...EMPTY, period_call_count: 4 }),
      [BASE]: () => json(200, page([])),
    });
    const user = await setupUser();
    const [clear] = await screen.findAllByRole("button", {
      name: "필터 지우기",
    });
    if (clear === undefined) throw new Error("no button");
    await user.click(clear);
    await waitFor(() =>
      expect(asked(shown, "").at(-1)?.has("slow")).toBe(false),
    );
  });

  const OLD = "2026-11-05";
  const OLD_RANGE = {
    from: `${OLD}T00:00:00.000Z`,
    to: "2026-11-06T00:00:00.000Z",
  };
  const oldCall = (figures: Partial<ModelCall> = {}) =>
    call("14:12:00", { ended_at: `${OLD}T09:12:00.000Z`, ...figures });
  /** The last 30 days have the calls above; the old day has one. */
  const oldRoutes = (items: readonly ModelCall[]): Routes => {
    const since = Date.parse(OLD_RANGE.from);
    const ofDay = summary({
      period: { since: OLD_RANGE.from, until: OLD_RANGE.to },
      buckets: summary().buckets.map((bucket, index) => ({
        ...bucket,
        since: new Date(since + index * HOUR).toISOString(),
      })),
      period_call_count: items.length,
    });
    return {
      [`${BASE}/summary`]: ({ url }) =>
        json(
          200,
          new URL(url).searchParams.has("from")
            ? ofDay
            : summary({
                period: {
                  since: "2026-11-17T00:00:00.000Z",
                  until: "2026-12-17T00:00:00.000Z",
                },
              }),
        ),
      [BASE]: () => json(200, page(items)),
    };
  };
  const dayField = () =>
    screen.findByLabelText<HTMLInputElement>("날짜 선택 (UTC)");

  test("30일보다 오래된 날을 고르면 그날의 그래프와 목록이 나오고, 기간을 고르면 돌아온다", async () => {
    const shown = at("", oldRoutes([oldCall()]));
    await list();
    // Half a year typed is no day with records.
    fireEvent.change(await dayField(), { target: { value: "0002-11-05" } });
    expect(shown.history.location.search).not.toContain("from=");
    fireEvent.change(await dayField(), { target: { value: OLD } });
    await waitFor(() =>
      expect(asked(shown, "").at(-1)?.get("from")).toBe(OLD_RANGE.from),
    );
    expect(asked(shown, "").at(-1)?.get("to")).toBe(OLD_RANGE.to);
    expect(asked(shown, "/connections").at(-1)?.get("from")).toBe(
      OLD_RANGE.from,
    );
    expect((await dayField()).value).toBe(OLD);
    const periods = screen.getByRole("group", { name: "기간" });
    await waitFor(() =>
      expect(
        within(periods).queryAllByRole("button", { pressed: true }),
      ).toEqual([]),
    );
    const drawn = (await graph()).closest("section")?.textContent ?? "";
    expect(drawn).toContain("11월 5일");

    // An hour of it is picked on the day's graph, and let go of to the day.
    fireEvent.keyDown(await graph(), { key: "End" });
    fireEvent.keyDown(await graph(), { key: "Enter" });
    await waitFor(() =>
      expect(asked(shown, "").at(-1)?.get("from")).toBe(`${OLD}T23:00:00.000Z`),
    );
    expect((await dayField()).value).toBe(OLD);
    fireEvent.keyDown(await graph(), { key: "Escape" });
    await waitFor(() =>
      expect(
        new URLSearchParams(shown.history.location.search).get("from"),
      ).toBe(OLD_RANGE.from),
    );

    const user = await setupUser();
    await user.click(within(periods).getByRole("button", { name: "24시간" }));
    await waitFor(() =>
      expect(shown.history.location.search).not.toContain("from="),
    );
    expect((await dayField()).value).toBe("");
  });

  test("고른 날의 연결 상태를 기다리는 동안 앞 기간의 상태를 보이지 않는다", async () => {
    const usual = routes()[`${BASE}/connections`];
    let answer: (response: Response) => void = () => {};
    const held = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const shown = at("", {
      ...oldRoutes([oldCall()]),
      [`${BASE}/connections`]: (request) =>
        new URL(request.url).searchParams.has("from")
          ? held
          : (usual?.(request) as Response),
    });
    const states = await screen.findByRole("group", { name: "연결 상태" });
    const before = { name: /3개 중 1개/ };
    await within(states).findByRole("button", before);
    fireEvent.change(await dayField(), { target: { value: OLD } });
    await waitFor(() =>
      expect(asked(shown, "/connections").at(-1)?.get("from")).toBe(
        OLD_RANGE.from,
      ),
    );
    await list();
    expect(within(states).queryAllByRole("button", before)).toHaveLength(0);
    answer(
      json(200, {
        period: { since: OLD_RANGE.from, until: OLD_RANGE.to },
        refreshed_at: NOW.toISOString(),
        connections: [
          {
            connection_id: "기본 연결",
            state: "failing",
            call_count: 7,
            failed_count: 7,
            first_response_p50_ms: null,
            last_failed_at: `${OLD}T09:12:00.000Z`,
            succeeded_since: 0,
          },
        ],
      }),
    );
    expect(
      await within(states).findByRole("button", { name: /7개 중 7개/ }),
    ).toBeTruthy();
  });

  // The graph and the figures of a whole old day are one read.
  test.each([
    ["그래프와 요약", "/summary"],
    ["연결 상태", "/connections"],
    ["목록", ""],
  ])(
    "옛날 하루의 %s만 제한 시간을 넘으면 그 자리만 오류이고, 나머지는 그대로 보인다",
    async (_, late) => {
      const all: Routes = { ...routes(), ...oldRoutes([oldCall()]) };
      const usual = all[`${BASE}${late}`];
      at(`?period=30d&from=${OLD_RANGE.from}&to=${OLD_RANGE.to}`, {
        ...all,
        [`${BASE}${late}`]: (request) =>
          new URL(request.url).searchParams.has("from")
            ? apiError(503, "BACKEND_UNAVAILABLE", "x", true)
            : (usual?.(request) as Response),
      });
      const parts: Record<string, () => unknown> = {
        "/summary": () => (figureTexts().includes("66.7%") ? true : null),
        "/connections": () =>
          screen.queryByRole("button", { name: /기본 연결.*3개 중 1개/ }),
        "": () => screen.queryByRole("table", { name: "호출" }),
      };
      await waitFor(() => {
        expect(
          screen.queryAllByRole("button", { name: "다시 시도" }).length,
        ).toBe(1);
        expect(
          Object.keys(parts).filter((path) => parts[path]?.() === null),
        ).toEqual([late]);
      });
      // What was not read is told of neither as none nor as 0. The graph's
      // scale begins at 0 where it is drawn.
      const none = [/호출이 없습니다/, /부른 일이 없습니다/, /^0(\.0)?%$/];
      if (late === "/summary") none.push(/^0$/);
      for (const words of none) {
        expect(
          within(screen.getByRole("main")).queryAllByText(words).length,
        ).toBe(0);
        expect(figureTexts().filter((text) => words.test(text))).toEqual([]);
      }
    },
  );

  test("옮긴 호출이 있는 기간을 하루 넘게 물은 주소는 까닭을 한 번만 알리고, 목록은 보인다", async () => {
    const over = () =>
      json(400, {
        error: {
          code: "BAD_REQUEST",
          message: "x",
          details: { reason_code: "moved_calls_over_a_day" },
        },
      });
    at("?period=30d&from=2026-11-05T00:00:00Z&to=2026-11-07T00:00:00Z", {
      ...oldRoutes([oldCall()]),
      [`${BASE}/summary`]: ({ url }) =>
        new URL(url).searchParams.has("from") ? over() : json(200, summary()),
      [`${BASE}/connections`]: over,
    });
    expect(await list()).toBeTruthy();
    expect(
      await screen.findAllByText(
        "오래된 호출은 하루씩 볼 수 있습니다. 맨 위 날짜 칸에서 하루를 고르세요.",
      ),
    ).toHaveLength(1);
    expect(screen.queryAllByRole("button", { name: "다시 시도" })).toEqual([]);
  });

  test("파일을 잃은 날은 어느 날인지와 되살릴 수 없음을 말하고, 다시 시도를 권하지 않는다", async () => {
    const gone = () =>
      json(503, {
        error: {
          code: "BACKEND_UNAVAILABLE",
          message: "x",
          details: { reason_code: "archived_calls_lost", day: "2026-11-05" },
        },
      });
    at("?period=24h&from=2026-11-05T00:00:00Z&to=2026-11-06T00:00:00Z", {
      ...oldRoutes([oldCall()]),
      [BASE]: gone,
      [`${BASE}/summary`]: gone,
      [`${BASE}/connections`]: gone,
    });
    expect(
      (await screen.findAllByText(/2026-11-05\(UTC\)의 호출이 든 파일을 잃었/))
        .length,
    ).toBeGreaterThan(0);
    expect(screen.queryAllByRole("button", { name: "다시 시도" })).toEqual([]);
  });

  test("비용이 없는 옮긴 호출의 번호는 날짜도 골라야 한다고 알리고, 고르면 그날에서 찾는다", async () => {
    const failed = oldCall({ result: "busy", tokens: null });
    const shown = at(`?q=${failed.id}`, {
      ...oldRoutes([failed]),
      [`${BASE}/find`]: ({ url }) =>
        json(
          200,
          new URL(url).searchParams.has("from")
            ? { found: "call", ...page([failed]) }
            : { found: null, ...page([]), moved_through: "2026-11-15" },
        ),
    });
    expect(
      await screen.findByText(
        /11월 15일까지의 호출이라면 맨 위 날짜 칸에서 호출한 날\(UTC\)을 고르세요\.$/,
      ),
    ).toBeTruthy();
    fireEvent.change(await dayField(), { target: { value: OLD } });
    expect(await screen.findByText(/^11월 5일의 호출에서 찾았/)).toBeTruthy();
    const last = asked(shown, "/find").at(-1);
    expect([last?.get("number"), last?.get("from"), last?.get("to")]).toEqual([
      failed.id,
      OLD_RANGE.from,
      OLD_RANGE.to,
    ]);
  });

  test("연 호출은 날짜와 함께 주소에 남고, 옮긴 날의 대화는 그날만 세어 그날로 좁힌다", async () => {
    const one = oldCall({
      kind: "m2",
      session_id: null,
      conversation_id: crypto.randomUUID(),
      conversation_kind: "channel",
      turn_sequence: null,
      turn_call: null,
    });
    const shown = at(`?period=30d&from=${OLD_RANGE.from}&to=${OLD_RANGE.to}`, {
      ...oldRoutes([one]),
      [`${BASE}/${one.id}`]: () =>
        json(200, {
          ...detail(one),
          near: { call_count: 2, position: 1, items: [one, oldCall()] },
        }),
    });
    const user = await setupUser();
    const [row] = within(await list()).getAllByRole("button", {
      name: /호출 열기$/,
    });
    if (row === undefined) throw new Error("no row");
    await user.click(row);
    const dialog = await screen.findByRole("dialog", { name: "호출 상세" });
    expect(
      await within(dialog).findByText("11월 5일 2개 가운데 1번째"),
    ).toBeTruthy();
    expect(new URLSearchParams(shown.history.location.search).get("on")).toBe(
      OLD,
    );
    const read = asked(shown, `/${one.id}`).at(-1);
    expect([read?.get("from"), read?.get("to")]).toEqual([
      OLD_RANGE.from,
      OLD_RANGE.to,
    ]);
    await user.click(
      within(dialog).getByRole("button", { name: "이 대화의 호출만 보기" }),
    );
    await waitFor(() =>
      expect(asked(shown, "").at(-1)?.get("conversation_id")).toBe(
        one.conversation_id,
      ),
    );
    expect(asked(shown, "").at(-1)?.get("from")).toBe(OLD_RANGE.from);
    const address = new URLSearchParams(shown.history.location.search);
    expect([address.has("call"), address.has("on")]).toEqual([false, false]);
  });

  test("잃은 파일 때문에 셀 수 없으면 몇 번째인지도, 모두 몇 개인지도 알 수 없다고 한다", async () => {
    const one = oldCall({ turn_sequence: 3, turn_call: null });
    at(`?period=30d&from=${OLD_RANGE.from}&to=${OLD_RANGE.to}`, {
      ...oldRoutes([one]),
      [`${BASE}/${one.id}`]: () =>
        json(200, {
          ...detail(one),
          near: { call_count: null, position: null, items: [one] },
        }),
    });
    const user = await setupUser();
    const [row] = within(await list()).getAllByRole("button", {
      name: /호출 열기$/,
    });
    if (row === undefined) throw new Error("no row");
    expect(document.body.textContent).toContain(
      "턴 3, 몇 번째 호출인지 알 수 없음",
    );
    await user.click(row);
    const dialog = await screen.findByRole("dialog", { name: "호출 상세" });
    expect(
      await within(dialog).findByText(/모두 몇 개인지 알 수 없습니다/),
    ).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/\d개 가운데/);
  });

  test("휴대폰에서 연 호출도 날짜와 함께 주소에 남고, 닫으면 둘 다 없어진다", async () => {
    setViewport({ width: 390, height: 844 });
    onTestFinished(() => setViewport({ width: 1024, height: 768 }));
    const one = oldCall();
    const shown = at(`?period=30d&from=${OLD_RANGE.from}&to=${OLD_RANGE.to}`, {
      ...oldRoutes([one]),
      [`${BASE}/${one.id}`]: () => json(200, detail(one)),
    });
    const user = await setupUser();
    const [row] = within(await list()).getAllByRole("button", {
      name: /호출 열기$/,
    });
    if (row === undefined) throw new Error("no row");
    await user.click(row);
    await screen.findByRole("dialog", { name: "호출 상세" });
    const kept = () => {
      const address = new URLSearchParams(shown.history.location.search);
      return [address.get("call"), address.get("on")];
    };
    expect(kept()).toEqual([one.id, OLD]);
    await waitFor(() =>
      expect(asked(shown, `/${one.id}`).at(-1)?.get("from")).toBe(
        OLD_RANGE.from,
      ),
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(kept()).toEqual([null, null]));
  });

  test("비어 있는 쪽 뒤에 더 있으면 이어서 읽고, 그동안 없다고 하지 않는다", async () => {
    const [only] = CALLS;
    if (only === undefined) throw new Error("no call");
    const shown = at("", {
      [BASE]: ({ url }) =>
        json(
          200,
          new URL(url).searchParams.has("cursor")
            ? page([only])
            : { items: [], next_cursor: "next" },
        ),
    });
    const rows = await list();
    await within(rows).findAllByRole("button", { name: /호출 열기$/ });
    expect(asked(shown, "").map((query) => query.get("cursor"))).toEqual([
      null,
      "next",
    ]);
  });

  test("이름을 확인하지 못한 채널이 있으면 일부가 빠졌을 수 있다고 그래프 위에, 찾은 것이 없으면 빈 목록에만 알린다", async () => {
    const LEFT_OUT =
      "이름을 확인하지 못한 Slack 채널이 있어 일부 호출이 빠졌을 수 있습니다.";
    const gap = { channels_unconfirmed: true as const };
    const search = "?q=릴리스";
    at(search, {
      [`${BASE}/summary`]: () => json(200, summary(gap)),
      [BASE]: () => json(200, { ...page(CALLS), ...gap }),
    });
    const found = await list();
    const over = await screen.findByText(LEFT_OUT, { exact: false });
    expect(
      over.compareDocumentPosition(await graph()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(over.compareDocumentPosition(found)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    cleanup();

    at(search, {
      [`${BASE}/summary`]: () => json(200, { ...EMPTY, ...gap }),
      [BASE]: () => json(200, { ...page([]), ...gap }),
    });
    await screen.findByText("조건에 맞는 호출이 없습니다");
    await waitFor(() => {
      const [told, ...more] = screen.queryAllByText(LEFT_OUT);
      expect(more).toHaveLength(0);
      expect(
        screen.getByRole("region", { name: "호출" }).contains(told ?? null),
      ).toBe(true);
    });
    cleanup();

    at(search);
    await list();
    expect(screen.queryAllByText(LEFT_OUT, { exact: false })).toHaveLength(0);
  });
});

describe("모델 호출 탭의 주소", () => {
  test("모르는 값은 버리고, 부분은 온전하고 기간보다 짧을 때만 남긴다", () => {
    expect(
      modelCallsSearch({
        period: "3y",
        view: "tokens",
        result: ["busy", "x"],
        model: 7,
        agent: ["not-a-uuid", AGENT],
        slow: "true",
        from: "2026-12-16T09:00:00Z",
        call: "",
        other: 1,
      }),
    ).toEqual({
      view: "tokens",
      result: ["busy"],
      model: ["7"],
      agent: [AGENT],
      slow: true,
    });
    const part = (from: string, to: string) => {
      const kept = modelCallsSearch({ period: "1h", from, to });
      return "from" in kept || "to" in kept;
    };
    expect(part("2026-12-16T09:00:00Z", "2026-12-16T09:30:00Z")).toBe(true);
    expect(part("2026-12-16T09:00:00Z", "2026-12-16T11:00:00Z")).toBe(false);
    expect(part("2026-12-16T09:30:00Z", "2026-12-16T09:00:00Z")).toBe(false);
  });

  test("고른 것은 주소를 거쳐 그대로 돌아온다", () => {
    const search = {
      result: ["busy" as const],
      work: ["session" as const],
      session: SESSION,
      q: "결제",
      from: "2026-12-16T09:00:00.000Z",
      to: "2026-12-16T10:00:00.000Z",
    };
    const picks = picksOf(modelCallsSearch(search));
    expect(modelCallsSearch(searchOfPicks(picks))).toEqual(search);
    expect(filtersOf(picks)).toEqual({
      result: ["busy"],
      kind: ["session", "session_title", "achievement_judgment"],
      session_id: SESSION,
      q: "결제",
    });
  });

  test("비용 탭의 기간은 같은 기간으로, 90일은 가장 긴 30일로 연다", () => {
    expect(
      [1, 7, 30, 90].map((days) => searchOfCost("me", days, undefined).period),
    ).toEqual(["24h", "7d", "30d", "30d"]);
    expect(searchOfCost("installation", 7, AGENT)).toEqual({
      scope: "installation",
      period: "7d",
      view: "tokens",
      agent: [AGENT],
    });
  });
});
