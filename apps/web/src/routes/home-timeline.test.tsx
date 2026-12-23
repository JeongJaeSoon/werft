import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { TimelineItem } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me, type Recorded } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const NOW = new Date("2026-12-07T09:00:00.000Z");
const WEEK_AGO = "2026-11-30T09:00:00.000Z";
const SEEN = "2026-12-06T18:00:00.000Z";
const AS_OF = "2026-12-07T09:00:00.120Z";
const MARK = "/v1/auth/me/view-marks/home";

const helper = { id: randomUUID(), name: "Helper" };
const reviewer = { id: randomUUID(), name: "Reviewer" };

function item(
  kind: TimelineItem["kind"],
  at: string,
  agent: TimelineItem["agent"],
  extra: Partial<TimelineItem> = {},
): TimelineItem {
  const sessionId = kind === "conversation_replied" ? null : randomUUID();
  return {
    id: sessionId ?? randomUUID(),
    kind,
    at,
    agent,
    session_id: sessionId,
    outcome: null,
    request_kind: null,
    ...extra,
  };
}

const started = item("session_started", "2026-12-07T08:00:00.000Z", helper);
const failed = item("turn_ended", "2026-12-07T07:00:00.000Z", helper, {
  id: "41",
  outcome: "failed",
});
const asked = item("input_requested", "2026-12-07T06:00:00.000Z", reviewer, {
  request_kind: "question",
});
const replied = item("conversation_replied", "2026-12-07T05:00:00.000Z", {
  ...reviewer,
});
const ALL = [started, failed, asked, replied];

const page = (
  items: readonly TimelineItem[],
  next_cursor: string | null = null,
) => json(200, { items, next_cursor, as_of: AS_OF });

// A filtered read is answered at another as_of, so a mark tells which read it took.
const FILTERED_AS_OF = "2026-12-07T09:00:05.000Z";
const byOutcome = (request: Request) =>
  new URL(request.url).searchParams.has("outcome")
    ? json(200, { items: [failed], next_cursor: null, as_of: FILTERED_AS_OF })
    : page(ALL);

function routes(
  over: Record<string, (request: Request) => Response | Promise<Response>> = {},
) {
  return {
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${MARK}`]: () => json(200, { view: "home", seen_at: SEEN }),
    [`PUT ${MARK}`]: async (request: Request) =>
      json(200, {
        view: "home",
        seen_at: ((await request.json()) as { seen_at: string }).seen_at,
      }),
    "GET /v1/timeline": () => page(ALL),
    ...over,
  };
}

const region = (name: string) => screen.findByRole("region", { name });
// A boolean: bun's runner dies printing a whole element in a failed expect.
const sectionShown = () =>
  screen.queryByRole("region", { name: "마지막으로 본 뒤" }) !== null;
const params = (search: string) =>
  Object.fromEntries(new URLSearchParams(search));
// The events, without the header row.
const eventRows = (section: HTMLElement) =>
  within(within(section).getByRole("table", { name: "바뀐 것" }))
    .getAllByRole("row")
    .slice(1);

afterEach(() => setSystemTime());

describe("home timeline", () => {
  test("a first visit reads the last 7 days and marks home seen at the read's as_of, after the read", async () => {
    setSystemTime(NOW);
    const { api } = renderAt(
      "/",
      routes({
        [`GET ${MARK}`]: () => json(200, { view: "home", seen_at: null }),
      }),
    );
    await region("최근 7일");
    expect(
      screen.getByText("처음 보는 화면이라 최근 7일을 보입니다."),
    ).toBeTruthy();
    await waitFor(() =>
      expect(api.calls.some((call) => call.method === "PUT")).toBe(true),
    );
    const read = api.calls.findIndex((call) => call.path === "/v1/timeline");
    const mark = api.calls.findIndex((call) => call.method === "PUT");
    expect(params(api.calls[read]?.search ?? "")).toEqual({
      since: WEEK_AGO,
      limit: "50",
    });
    expect(read).toBeLessThan(mark);
    expect(api.calls[mark]?.body).toEqual({ seen_at: AS_OF });
    expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
  });

  test("an api from before view marks reads as a first visit", async () => {
    setSystemTime(NOW);
    const { api } = renderAt(
      "/",
      routes({
        [`GET ${MARK}`]: () => apiError(404, "NOT_FOUND", "Not found"),
      }),
    );
    await region("최근 7일");
    await waitFor(() =>
      expect(
        api.calls.find((call) => call.path === "/v1/timeline")?.search,
      ).toContain(`since=${encodeURIComponent(WEEK_AGO)}`),
    );
  });

  test("a reader who has been here reads what changed after the mark", async () => {
    const { api } = renderAt("/", routes());
    await region("마지막으로 본 뒤");
    await waitFor(() =>
      expect(
        params(
          api.calls.find((call) => call.path === "/v1/timeline")?.search ?? "",
        ).since,
      ).toBe(SEEN),
    );
  });

  test("a read that fails says so and leaves the mark where it was", async () => {
    const { api } = renderAt(
      "/",
      routes({
        "GET /v1/timeline": () => apiError(503, "UNAVAILABLE", "down", true),
      }),
    );
    const section = await region("마지막으로 본 뒤");
    await waitFor(() =>
      expect(
        within(section).getByRole("button", { name: /다시/ }),
      ).toBeTruthy(),
    );
    expect(api.calls.some((call) => call.method === "PUT")).toBe(false);
  });

  // The filtered read is on screen with no mark; the mark waits for the unfiltered one.
  async function markedOnceAtTheUnfilteredRead(
    api: { readonly calls: readonly Recorded[] },
    section: HTMLElement,
    user: Awaited<ReturnType<typeof setupUser>>,
  ) {
    await waitFor(() => expect(eventRows(section)).toHaveLength(1));
    expect(api.calls.some((call) => call.method === "PUT")).toBe(false);
    await user.selectOptions(
      within(section).getByRole("combobox", { name: "결과" }),
      "",
    );
    await waitFor(() =>
      expect(api.calls.some((call) => call.method === "PUT")).toBe(true),
    );
    const puts = api.calls.filter((call) => call.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(puts[0]?.body).toEqual({ seen_at: AS_OF });
  }

  test("a filter chosen before the first read is in moves the mark only with the unfiltered read", async () => {
    const user = await setupUser();
    let release = () => {};
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { api } = renderAt(
      "/",
      routes({
        [`GET ${MARK}`]: async () => {
          await slow;
          return json(200, { view: "home", seen_at: SEEN });
        },
        "GET /v1/timeline": byOutcome,
      }),
    );
    const section = await region("마지막으로 본 뒤");
    await user.selectOptions(
      within(section).getByRole("combobox", { name: "결과" }),
      "failed",
    );
    release();
    await waitFor(() =>
      expect(
        params(
          api.calls.find((call) => call.path === "/v1/timeline")?.search ?? "",
        ),
      ).toEqual({ since: SEEN, limit: "50", outcome: "failed" }),
    );
    await markedOnceAtTheUnfilteredRead(api, section, user);
  });

  test("a filter chosen after a failed first read moves the mark only with the unfiltered read", async () => {
    const user = await setupUser();
    let down = true;
    const { api } = renderAt(
      "/",
      routes({
        "GET /v1/timeline": (request) => {
          if (down && !new URL(request.url).searchParams.has("outcome")) {
            down = false;
            return apiError(503, "UNAVAILABLE", "down", true);
          }
          return byOutcome(request);
        },
      }),
    );
    const section = await region("마지막으로 본 뒤");
    await within(section).findByRole("button", { name: /다시/ });
    await user.selectOptions(
      within(section).getByRole("combobox", { name: "결과" }),
      "failed",
    );
    await markedOnceAtTheUnfilteredRead(api, section, user);
  });

  test("since you last looked lists events with a count", async () => {
    setSystemTime(NOW);
    const titled = { ...started, session_title: "주간 문의 요약" };
    renderAt(
      "/",
      routes({
        "GET /v1/timeline": () => page([titled, failed, asked, replied], "n"),
      }),
    );
    const section = await region("마지막으로 본 뒤");
    await within(section).findByRole("table", { name: "바뀐 것" });
    expect(section.querySelector("h2 + span")?.textContent).toContain("4+");
    expect(
      within(section)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["시각", "사건", "에이전트", "어디서"]);
    const rows = eventRows(section);
    expect(rows).toHaveLength(4);
    // The last cell is "어디서": a title, else the session's short id, and a
    // conversation reply's log.
    const places = rows.map((row) => {
      const link = within(row).getAllByRole("link").at(-1);
      return [link?.textContent, link?.getAttribute("href")];
    });
    expect(places).toEqual([
      ["주간 문의 요약", `/sessions/${started.session_id}`],
      [
        `세션 ${failed.session_id?.slice(0, 8)}`,
        `/sessions/${failed.session_id}`,
      ],
      [
        `세션 ${asked.session_id?.slice(0, 8)}`,
        `/sessions/${asked.session_id}`,
      ],
      ["대화 기록", `/agents/${reviewer.id}?tab=conversations`],
    ]);
    expect(rows[1]?.textContent).toContain("작업 실패");
    expect(rows[2]?.textContent).toContain("질문");
  });

  test("an older event reads as its date", async () => {
    setSystemTime(NOW);
    renderAt(
      "/",
      routes({
        "GET /v1/timeline": () =>
          page([
            { ...failed, at: "2026-12-01T03:00:00.000Z" },
            { ...asked, at: "2026-12-06T03:00:00.000Z" },
          ]),
      }),
    );
    const section = await region("마지막으로 본 뒤");
    await within(section).findByRole("table", { name: "바뀐 것" });
    const [first, second] = eventRows(section);
    expect(first?.querySelector("time")?.textContent).toBe("12월 1일");
    expect(second?.querySelector("time")?.textContent).toContain("어제");
    // SEEN is 18:00 UTC on the 6th; the day and hour are the browser's own.
    expect(section.textContent).toMatch(
      /12월 [67]일 \d{2}:00 뒤에 바뀐 것입니다/,
    );
  });

  test("one filter narrows the events", async () => {
    const user = await setupUser();
    const { api } = renderAt(
      "/",
      routes({
        "GET /v1/timeline": (request) => {
          const query = params(new URL(request.url).search);
          return page(
            ALL.filter(
              (event) =>
                (query.agent_id === undefined ||
                  event.agent?.id === query.agent_id) &&
                (query.outcome === undefined ||
                  event.outcome === query.outcome),
            ),
          );
        },
      }),
    );
    const section = await region("마지막으로 본 뒤");
    await within(section).findByRole("table", { name: "바뀐 것" });
    await user.selectOptions(
      within(section).getByRole("combobox", { name: "에이전트" }),
      reviewer.id,
    );
    await waitFor(() => expect(eventRows(section)).toHaveLength(2));
    await user.selectOptions(
      within(section).getByRole("combobox", { name: "결과" }),
      "failed",
    );
    await waitFor(() =>
      expect(
        api.calls.some(
          (call) =>
            call.path === "/v1/timeline" &&
            params(call.search).agent_id === reviewer.id &&
            params(call.search).outcome === "failed",
        ),
      ).toBe(true),
    );
    expect(
      await within(section).findByText("마지막으로 본 뒤 바뀐 것이 없습니다."),
    ).toBeTruthy();
    // The mark moved once, on the first read.
    expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
  });

  test("more reads the next page under the first read's as_of", async () => {
    const user = await setupUser();
    const { api } = renderAt(
      "/",
      routes({
        "GET /v1/timeline": (request) =>
          new URL(request.url).searchParams.has("cursor")
            ? page([asked, replied])
            : page([started, failed], "next-page"),
      }),
    );
    const section = await region("마지막으로 본 뒤");
    await user.click(
      await within(section).findByRole("button", { name: "더 보기" }),
    );
    await waitFor(() => expect(eventRows(section)).toHaveLength(4));
    const next = api.calls.find(
      (call) => call.path === "/v1/timeline" && call.search.includes("cursor="),
    );
    expect(params(next?.search ?? "")).toEqual({
      since: SEEN,
      limit: "50",
      until: AS_OF,
      cursor: "next-page",
    });
    expect(within(section).queryByRole("button", { name: "더 보기" })).toBe(
      null,
    );
  });

  test("a filter chosen after more reads its first page with no cursor or until", async () => {
    const user = await setupUser();
    const { api } = renderAt(
      "/",
      routes({
        "GET /v1/timeline": (request) => {
          const query = new URL(request.url).searchParams;
          if (query.has("outcome")) return byOutcome(request);
          return query.has("cursor")
            ? page([asked, replied])
            : page([started, failed], "next-page");
        },
      }),
    );
    const section = await region("마지막으로 본 뒤");
    await user.click(
      await within(section).findByRole("button", { name: "더 보기" }),
    );
    await waitFor(() => expect(eventRows(section)).toHaveLength(4));
    await user.selectOptions(
      within(section).getByRole("combobox", { name: "결과" }),
      "failed",
    );
    await waitFor(() => expect(eventRows(section)).toHaveLength(1));
    const filtered = api.calls.filter(
      (call) =>
        call.path === "/v1/timeline" && call.search.includes("outcome="),
    );
    expect(filtered.map((call) => params(call.search))).toEqual([
      { since: SEEN, limit: "50", outcome: "failed" },
    ]);
  });

  test("nothing changed reads as an empty state", async () => {
    renderAt("/", routes({ "GET /v1/timeline": () => page([]) }));
    const section = await region("마지막으로 본 뒤");
    expect(
      await within(section).findByText("마지막으로 본 뒤 바뀐 것이 없습니다."),
    ).toBeTruthy();
  });

  async function noSection(status: number, code: string) {
    const { api } = renderAt(
      "/",
      routes({ "GET /v1/timeline": () => apiError(status, code, "no") }),
    );
    await screen.findByRole("region", { name: "지금" });
    await waitFor(() =>
      expect(api.calls.some((call) => call.path === "/v1/timeline")).toBe(true),
    );
    await waitFor(() => expect(sectionShown()).toBe(false));
    expect(api.calls.some((call) => call.method === "PUT")).toBe(false);
  }

  test("a timeline the api answers 404 leaves no section and the rest of home stands", () =>
    noSection(404, "NOT_FOUND"));

  test("a timeline the api answers 403 leaves no section and the rest of home stands", () =>
    noSection(403, "FORBIDDEN"));

  test("a view mark the api answers 403 leaves no section and the rest of home stands", async () => {
    const { api } = renderAt(
      "/",
      routes({ [`GET ${MARK}`]: () => apiError(403, "FORBIDDEN", "no") }),
    );
    await screen.findByRole("region", { name: "지금" });
    await waitFor(() =>
      expect(api.calls.some((call) => call.path === MARK)).toBe(true),
    );
    await waitFor(() => expect(sectionShown()).toBe(false));
    expect(api.calls.some((call) => call.path === "/v1/timeline")).toBe(false);
  });
});
