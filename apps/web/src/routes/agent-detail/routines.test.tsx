import { describe, expect, test } from "bun:test";
import { refusalNote, setupUser } from "@werft-ai/ui/test-support/dom";
import {
  SESSION_TITLE_MAX_CHARS,
  SESSION_TITLE_MAX_GRAPHEMES,
} from "../../auth/limits.ts";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { apiError, json, USER_ID } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";
import {
  BINDING_ID,
  detailOf,
  LIST,
  listed,
  managerRoutes,
  memberRoutes,
  PREVIEW,
  type Routine,
  routine,
  routinePath,
  stateOf,
  TAB,
} from "./routine-fixtures.ts";

const { renderAt, screen, waitFor, within } = await appHarness();

const table = () =>
  screen.findByRole("table", {
    name: "루틴",
  }) as Promise<HTMLElement>;

const bodyRows = (list: HTMLElement, count: number) =>
  waitFor(() => {
    const found = within(list).getAllByRole("row").slice(1);
    expect(found.length).toBe(count);
    return found;
  });

describe("에이전트 루틴 쪽", () => {
  test("lists each routine with its state, kind, schedule in its own zone, where it reports and its next run, under the prototype's six column names", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () =>
        listed(
          [
            routine({ thread_ts: "1700000000.000100" }),
            routine({
              name: "주간 정리",
              kind: "look_around",
              schedule: { kind: "weekly", days: [5, 1], time: "18:30" },
              time_zone: "America/New_York",
              state: "paused",
              paused_reason: "misses",
              next_run_at: null,
              created_by_user_id: USER_ID,
            }),
          ],
          1,
          1,
        ),
    });
    const list = await table();
    expect(
      within(list)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["루틴", "상태", "종류", "일정", "보고 채널", "다음"]);
    const [first, second] = (await bodyRows(list, 2)) as [
      HTMLElement,
      HTMLElement,
    ];
    expect(first.textContent).toContain("평일 09:00 (Asia/Seoul)");
    await waitFor(() =>
      expect(first.textContent).toContain("#deploys의 한 스레드"),
    );
    // A state is a dot and a word; a kind belongs to the routine, so it is a
    // badge. The table carries the prototype's slot names for the design check.
    expect(stateOf(first)).toEqual({ text: "켜짐", dot: "done" });
    expect(stateOf(second)).toEqual({ text: "멈춤", dot: "idle" });
    const kindOf = (row: HTMLElement) =>
      within(row).getAllByRole("cell")[2]?.textContent;
    expect([first, second].map(kindOf)).toEqual(["일정", "둘러보기"]);
    expect(list.querySelector("[data-slot=badge]")).toBeNull();
    expect(list.getAttribute("data-slot")).toBe("table");
    expect(list.querySelectorAll("[data-slot=table-head]").length).toBe(6);
    expect(list.querySelectorAll("tbody [data-slot=table-row]").length).toBe(2);
    expect(second.textContent).toContain(
      "매주 월, 금 18:30 (America/New_York)",
    );
    expect(second.textContent).toContain("#deploys 맨 위");
    // A row is one line: no maker, no reason for a stop. A paused one has no
    // next run, said as a dash.
    for (const row of [first, second]) {
      expect(row.textContent).not.toContain("만든 사람");
      expect(row.textContent).not.toContain("멈췄습니다");
    }
    const next = within(second).getAllByRole("cell").at(-1) as HTMLElement;
    expect(next.textContent).toBe("—");
    expect(screen.getByRole("button", { name: "새 루틴" })).toBeDefined();
  });

  test("an ended routine stays listed, as ended", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () =>
        listed([routine({ state: "ended", next_run_at: null })], 0, 0),
    });
    const [row] = (await bodyRows(await table(), 1)) as [HTMLElement];
    expect(stateOf(row)).toEqual({ text: "완료", dot: "idle" });
  });

  test("on a phone a row keeps its name with the state and schedule under it, and drops the other cells", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () => listed([routine()]),
    });
    const list = await table();
    const [row] = (await bodyRows(list, 1)) as [HTMLElement];
    // A stacked table hides every cell but the first, unless it is kept.
    expect(list.hasAttribute("data-stack")).toBe(true);
    const [name, ...rest] = within(row).getAllByRole("cell");
    expect(rest.filter((cell) => cell.hasAttribute("data-keep"))).toEqual([]);
    const summary = name?.querySelector("[data-slot=table-summary]");
    for (const [cell, fact] of [
      ["kind", rest[0]],
      ["schedule", rest[1]],
      ["place", rest[2]],
      ["next", rest[3]],
    ] as const) {
      expect([cell, fact?.textContent]).not.toEqual([cell, ""]);
      expect(summary?.textContent).toContain(fact?.textContent as string);
    }
    expect(summary?.textContent).toContain("켜짐");
  });

  test("a row is one link to the routine's page and holds no button, so Enter on it opens the page", async () => {
    const line = routine();
    renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () => listed([line]),
      [`GET ${routinePath(line.id)}`]: () => detailOf(line),
    });
    const [row] = (await bodyRows(await table(), 1)) as [HTMLElement];
    expect(within(row).queryAllByRole("button")).toEqual([]);
    const link = within(row).getByRole("link", {
      name: "어제 실패한 배포 열기",
    });
    expect(link.getAttribute("href")).toBe(
      `/agents/${AGENT_ID}/routines/${line.id}`,
    );
    const user = await setupUser();
    link.focus();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("heading", { name: "어제 실패한 배포" }),
    ).toBeDefined();
    expect(screen.queryByRole("table", { name: "루틴" })).toBeNull();
  });

  test("clicking a row opens the routine's page", async () => {
    const line = routine();
    renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () => listed([line]),
      [`GET ${routinePath(line.id)}`]: () => detailOf(line),
    });
    const [row] = (await bodyRows(await table(), 1)) as [HTMLElement];
    const user = await setupUser();
    await user.click(
      within(row).getByRole("link", { name: "어제 실패한 배포 열기" }),
    );
    expect(
      await screen.findByRole("heading", { name: "어제 실패한 배포" }),
    ).toBeDefined();
    expect(
      within(screen.getByRole("navigation", { name: "위치" }))
        .getByRole("link", { name: "루틴" })
        .getAttribute("href"),
    ).toBe(`/agents/${AGENT_ID}?tab=routines`);
  });

  test("a click outside the link opens the routine too, a modified one stays", async () => {
    const line = routine();
    renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () => listed([line]),
      [`GET ${routinePath(line.id)}`]: () => detailOf(line),
    });
    const [row] = (await bodyRows(await table(), 1)) as [HTMLElement];
    const [, cell] = within(row).getAllByRole("cell") as HTMLElement[];
    const user = await setupUser();
    for (const key of ["Meta", "Control", "Shift"]) {
      await user.keyboard(`{${key}>}`);
      await user.click(cell as HTMLElement);
      await user.keyboard(`{/${key}}`);
    }
    // The page change is not immediate; give a wrong one time to show.
    await Bun.sleep(100);
    expect(screen.queryByRole("table", { name: "루틴" })).not.toBeNull();
    await user.click(cell as HTMLElement);
    expect(
      await screen.findByRole("heading", { name: "어제 실패한 배포" }),
    ).toBeDefined();
  });

  test("an agent with none says so, and tells a reader who makes them", async () => {
    renderAt(TAB, {
      ...agentServer({ actions: [] }).routes,
      ...memberRoutes,
      [`GET ${LIST}`]: () => listed([], 0, 0),
    });
    expect(await screen.findByText("루틴이 없습니다")).toBeDefined();
    expect(screen.getByText("이 에이전트의 관리자가 만듭니다.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "새 루틴" })).toBeNull();
  });

  test("an empty list tells a manager to create one", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () => listed([], 0, 0),
    });
    expect(
      await screen.findByText(
        "[새 루틴]으로 에이전트가 정해진 시각마다 Slack 채널에서 할 작업을 정하세요.",
      ),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "새 루틴" })).toBeDefined();
  });

  for (const [locale, name, said] of [
    ["ko", "루틴", "열린 제안 2"],
    ["en", "Routines", "Open proposals 2"],
    ["ja", "ルーティン", "未対応の提案 2"],
  ] as const) {
    test(`a row says how many proposals of its own are open, over every page of them, and the others say nothing (${locale})`, async () => {
      const looks = routine({ name: "A", kind: "look_around", sources: [] });
      const quiet = routine({ name: "B", kind: "look_around", sources: [] });
      const proposal = (of: Routine | null, withheld = false) => ({
        id: crypto.randomUUID(),
        agent_id: AGENT_ID,
        agent_name: "A",
        routine:
          of === null
            ? null
            : { id: of.id, name: of.name, run_id: crypto.randomUUID() },
        opened_at: "2026-12-17T02:02:00.000Z",
        expires_at: "2026-12-18T02:02:00.000Z",
        title: withheld ? null : "T",
        goal: withheld ? null : "T",
        done_when: null,
        words: null,
        reason: null,
        repository_reads: null,
        slack_thread: null,
        withheld,
      });
      const { api } = renderAt(
        TAB,
        {
          ...agentServer().routes,
          ...managerRoutes,
          [`GET ${LIST}`]: () => listed([looks, quiet]),
          "GET /v1/task-proposals": (request) =>
            new URL(request.url).searchParams.has("cursor")
              ? json(200, { items: [proposal(looks)], next_cursor: null })
              : json(200, {
                  items: [
                    proposal(looks),
                    proposal(null),
                    proposal(quiet, true),
                  ],
                  next_cursor: "next",
                }),
        },
        locale,
      );
      const list = await screen.findByRole("table", { name });
      const [first, second] = (await bodyRows(list, 2)) as [
        HTMLElement,
        HTMLElement,
      ];
      await within(first).findByText(said);
      expect(second.querySelector("[data-slot=badge]")).toBeNull();
      expect(
        // The sidebar's own read, for its count, names no agent.
        api.calls
          .filter((call) => call.path === "/v1/task-proposals" && call.search)
          .map((call) => call.search),
      ).toEqual([
        `?agent_id=${AGENT_ID}&limit=50`,
        `?agent_id=${AGENT_ID}&limit=50&cursor=next`,
      ]);
    });
  }

  test("a reader sees every routine, and one whose channel the server does not name to them as in a Slack channel, with no id, and no way to make one", async () => {
    const mine = routine({ name: "내 것", created_by_user_id: USER_ID });
    const theirs = routine({ name: "남의 것" });
    renderAt(TAB, {
      ...agentServer({ actions: [] }).routes,
      ...memberRoutes,
      [`GET ${LIST}`]: () => listed([mine, theirs]),
    });
    const [first] = (await bodyRows(await table(), 2)) as [HTMLElement];
    expect(screen.queryByRole("button", { name: "새 루틴" })).toBeNull();
    expect(first.textContent).toContain("Slack 채널, 회차마다 새 스레드");
    expect(document.body.textContent).not.toContain("C0DEPLOY");
  });

  test("a reader the server names the channel to sees the name", async () => {
    renderAt(TAB, {
      ...agentServer({ actions: [] }).routes,
      ...managerRoutes,
      ...memberRoutes,
      [`GET ${LIST}`]: () => listed([routine({ name: "남의 것" })]),
    });
    const [first] = (await bodyRows(await table(), 1)) as [HTMLElement];
    await waitFor(() =>
      expect(first.textContent).toContain("#deploys, 회차마다 새 스레드"),
    );
  });

  test.each([
    ["task", "비공개 채널, 회차마다 새 스레드"],
    ["look_around", "비공개 채널 맨 위, 그 채널 사람의 수신함"],
  ] as const)(
    "[보안] a %s in a channel the reader is not told of is listed as in a private one",
    async (kind, place) => {
      renderAt(TAB, {
        ...agentServer({ actions: [] }).routes,
        ...memberRoutes,
        [`GET ${LIST}`]: () => listed([routine({ kind, channel_id: null })]),
      });
      const [row] = await bodyRows(await table(), 1);
      expect(row?.textContent).toContain(place);
    },
  );

  test("a state, reason or schedule a later server adds still lists, as unknown", async () => {
    // Production only warns on an answer outside the contract. A name that
    // is on every object (toString, __proto__) must not read as a known one.
    const line = routine({
      name: "새 상태",
      state: "archived" as Routine["state"],
      kind: "cron" as Routine["kind"],
      schedule: { kind: "cron" } as unknown as Routine["schedule"],
    });
    renderAt(
      TAB,
      {
        ...agentServer().routes,
        ...managerRoutes,
        [`GET ${LIST}`]: () =>
          listed([
            line,
            routine({ state: "__proto__" as Routine["state"] }),
            routine({
              state: "paused",
              paused_reason: "toString" as Routine["paused_reason"],
            }),
            routine({
              state: "paused",
              paused_reason: "constructor" as Routine["paused_reason"],
            }),
          ]),
      },
      "ko",
      "warn",
    );
    const rows = await bodyRows(await table(), 4);
    expect(stateOf(rows[0] as HTMLElement)).toEqual({
      text: "알 수 없음",
      dot: "idle",
    });
    expect(rows[0]?.textContent).toContain("알 수 없는 일정 (Asia/Seoul)");
    expect(
      within(rows[0] as HTMLElement).getAllByRole("cell")[2]?.textContent,
    ).toBe("알 수 없음");
    expect(stateOf(rows[1] as HTMLElement)).toEqual({
      text: "알 수 없음",
      dot: "idle",
    });
    for (const row of [rows[2], rows[3]]) {
      expect(stateOf(row as HTMLElement)).toEqual({
        text: "멈춤",
        dot: "idle",
      });
    }
  });

  test("creating one counts again as the form changes, never turns Start off however many there are, and posts channel mode with an empty token field as null", async () => {
    let made = false;
    const { api } = renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () =>
        made ? listed([routine({ name: "새 정리" })]) : listed([], 0, 0),
      [`POST ${PREVIEW}`]: async (request: Request) => {
        const body = (await request.json()) as {
          schedule: { kind: string; hours?: number };
        };
        return json(200, {
          on_count: 41,
          runs_within_day:
            body.schedule.kind === "every_hours"
              ? 24 / (body.schedule.hours ?? 1)
              : body.schedule.kind === "daily"
                ? 1
                : 60,
        });
      },
      [`POST ${LIST}`]: () => {
        made = true;
        return json(201, {
          routine: routine({ name: "새 정리" }),
          receipt_id: crypto.randomUUID(),
        });
      },
    });
    await screen.findByText("루틴이 없습니다");
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "새 루틴" }));
    const dialog = await screen.findByRole("dialog", {
      name: "루틴 만들기",
    });
    const form = within(dialog);
    await user.type(form.getByLabelText("이름"), "새 정리");
    await user.type(form.getByLabelText("작업 내용"), "어제 일을 정리해 줘.");
    await waitFor(() =>
      expect(
        form.getAllByRole("option").map((option) => option.textContent),
      ).toContain("#deploys"),
    );
    // The DM binding is no place for one.
    expect(
      within(form.getByLabelText("채널")).getAllByRole("option").length,
    ).toBe(2);
    await user.selectOptions(form.getByLabelText("채널"), BINDING_ID);
    expect(
      await form.findByText("이 에이전트에 켜진 루틴 41개, 하루 예상 60번"),
    ).toBeDefined();
    await user.selectOptions(form.getByLabelText("반복"), "daily");
    expect(
      await form.findByText("이 에이전트에 켜진 루틴 41개, 하루 예상 1번"),
    ).toBeDefined();
    await user.selectOptions(form.getByLabelText("반복"), "every_hours");
    await user.clear(form.getByLabelText("실행 간격(시간)"));
    await user.type(form.getByLabelText("실행 간격(시간)"), "8");
    expect(
      await form.findByText("이 에이전트에 켜진 루틴 41개, 하루 예상 3번"),
    ).toBeDefined();
    const start = form.getByRole("button", { name: "시작" });
    expect(start.getAttribute("aria-disabled")).toBeNull();
    await user.click(start);
    expect(await screen.findByText("만들고 켰습니다.")).toBeDefined();
    const posts = api.calls.filter(
      (call) => call.method === "POST" && call.path === LIST,
    );
    expect(posts.length).toBe(1);
    const sent = posts[0];
    expect(sent?.headers.get("Idempotency-Key")).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent?.body).toMatchObject({
      name: "새 정리",
      instructions: "어제 일을 정리해 줘.",
      binding_id: BINDING_ID,
      thread_ts: null,
      run_token_max: null,
      kind: "task",
      sources: null,
      schedule: { kind: "every_hours", hours: 8, time: "09:00" },
    });
    expect(
      api.calls.filter((c) => c.method === "POST" && c.path === PREVIEW).length,
    ).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await within(await table()).findByText("새 정리")).toBeDefined();
  });

  test("the form names each field and its help for a screen reader, sends a token number given, and holds a bad one back", async () => {
    const { api } = renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () => listed([], 0, 0),
      [`POST ${PREVIEW}`]: () => json(200, { on_count: 1, runs_within_day: 1 }),
      [`POST ${LIST}`]: () =>
        json(201, { routine: routine(), receipt_id: crypto.randomUUID() }),
    });
    await screen.findByText("루틴이 없습니다");
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "새 루틴" }));
    const form = within(await screen.findByRole("dialog"));
    const tokens = form.getByLabelText("회차당 최대 토큰");
    const help = (tokens.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(help).toContain(
      "비워 두면 정하지 않습니다. 넣으면 회차가 이 수를 넘겼을 때 하던 턴을 마치고 멈추고, 스레드에 한 줄 남기면 이어 갑니다.",
    );
    await user.click(form.getByRole("button", { name: "시작" }));
    expect(form.getByText("이름을 넣으세요.")).toBeDefined();
    expect(form.getByText("작업 내용을 넣으세요.")).toBeDefined();
    expect(form.getByText("채널을 고르세요.")).toBeDefined();
    await user.type(form.getByLabelText("이름"), "정리");
    await user.type(form.getByLabelText("작업 내용"), "정리해 줘.");
    await waitFor(() =>
      expect(form.getAllByRole("option").length).toBeGreaterThan(6),
    );
    await user.selectOptions(form.getByLabelText("채널"), BINDING_ID);
    await user.type(tokens, "0");
    await user.click(form.getByRole("button", { name: "시작" }));
    expect(form.getByText("1 이상의 정수를 넣거나 비워 두세요.")).toBeDefined();
    expect(api.calls.some((c) => c.method === "POST" && c.path === LIST)).toBe(
      false,
    );
    await user.clear(tokens);
    await user.type(tokens, "200000");
    await user.click(form.getByRole("button", { name: "시작" }));
    await waitFor(() =>
      expect(
        api.calls.find((c) => c.method === "POST" && c.path === LIST)?.body,
      ).toMatchObject({
        run_token_max: 200000,
        schedule: { kind: "weekdays", time: "09:00" },
      }),
    );
    expect(await screen.findByText("만들고 켰습니다.")).toBeDefined();
  });

  test("a name past the title rule, or a token maximum past the safe integers, is held back with a line under its field; the largest allowed is sent", async () => {
    const { api } = renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () => listed([], 0, 0),
      [`POST ${PREVIEW}`]: () => json(200, { on_count: 1, runs_within_day: 1 }),
      [`POST ${LIST}`]: () =>
        json(201, { routine: routine(), receipt_id: crypto.randomUUID() }),
    });
    await screen.findByText("루틴이 없습니다");
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "새 루틴" }));
    const form = within(await screen.findByRole("dialog"));
    const posts = () =>
      api.calls.filter((c) => c.method === "POST" && c.path === LIST);
    const fill = async (label: string, text: string) => {
      const field = form.getByLabelText(label);
      await user.clear(field);
      await user.click(field);
      await user.paste(text);
    };
    await fill("작업 내용", "정리해 줘.");
    await waitFor(() =>
      expect(form.getAllByRole("option").length).toBeGreaterThan(6),
    );
    await user.selectOptions(form.getByLabelText("채널"), BINDING_ID);
    const start = form.getByRole("button", { name: "시작" });

    const nameLine = `이름은 ${SESSION_TITLE_MAX_GRAPHEMES}자까지입니다.`;
    // One character past the raw limit, and one grapheme past the title's.
    for (const name of [
      "가".repeat(SESSION_TITLE_MAX_CHARS + 1),
      "가".repeat(SESSION_TITLE_MAX_GRAPHEMES + 1),
    ]) {
      await fill("이름", name);
      await user.click(start);
      expect(form.getByText(nameLine)).toBeDefined();
      expect(posts().length).toBe(0);
    }
    await fill("이름", "가".repeat(SESSION_TITLE_MAX_GRAPHEMES));
    const tokensLine = `${Number.MAX_SAFE_INTEGER.toLocaleString("ko")} 이하의 정수를 넣으세요.`;
    await fill("회차당 최대 토큰", String(Number.MAX_SAFE_INTEGER + 1));
    await user.click(start);
    expect(form.getByText(tokensLine)).toBeDefined();
    expect(form.queryByText(nameLine)).toBeNull();
    expect(posts().length).toBe(0);
    await fill("회차당 최대 토큰", String(Number.MAX_SAFE_INTEGER));
    await user.click(start);
    await waitFor(() => expect(posts().length).toBe(1));
    expect(posts()[0]?.body).toMatchObject({
      name: "가".repeat(SESSION_TITLE_MAX_GRAPHEMES),
      run_token_max: Number.MAX_SAFE_INTEGER,
    });
  });

  // Each is long by a plainer count, and within the title rule the server judges.
  const sentNames = [
    {
      what: "80 graphemes of several code units each",
      name: "🧑‍💻".repeat(SESSION_TITLE_MAX_GRAPHEMES),
    },
    {
      what: "runs of spaces that collapse to 80 characters",
      name: `  ${Array.from({ length: 27 }, () => "가가").join("   ")}  `,
    },
    {
      what: "exactly the raw limit, all but one of it spaces",
      name: `가${" ".repeat(SESSION_TITLE_MAX_CHARS - 1)}`,
    },
  ];
  test.each(sentNames)("a name of $what is sent", async ({ name }) => {
    const { api } = renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () => listed([], 0, 0),
      [`POST ${PREVIEW}`]: () => json(200, { on_count: 1, runs_within_day: 1 }),
      [`POST ${LIST}`]: () =>
        json(201, { routine: routine(), receipt_id: crypto.randomUUID() }),
    });
    await screen.findByText("루틴이 없습니다");
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "새 루틴" }));
    const form = within(await screen.findByRole("dialog"));
    for (const [label, text] of [
      ["이름", name],
      ["작업 내용", "정리해 줘."],
    ] as const) {
      await user.click(form.getByLabelText(label));
      await user.paste(text);
    }
    await waitFor(() =>
      expect(form.getAllByRole("option").length).toBeGreaterThan(6),
    );
    await user.selectOptions(form.getByLabelText("채널"), BINDING_ID);
    await user.click(form.getByRole("button", { name: "시작" }));
    await waitFor(() =>
      expect(
        api.calls.filter((c) => c.method === "POST" && c.path === LIST).length,
      ).toBe(1),
    );
    expect(
      api.calls.find((c) => c.method === "POST" && c.path === LIST)?.body,
    ).toMatchObject({ name: name.trim() });
  });

  test.each([
    [
      400,
      "BAD_REQUEST",
      "no_run_left",
      "한 번 도는 일정의 시각이 이미 지났습니다.",
    ],
    [
      503,
      "BACKEND_UNAVAILABLE",
      "sharing_unconfirmed",
      "채널이 다른 조직과 공유됐는지 확인하지 못했습니다. 잠시 뒤 다시 해 주세요",
    ],
  ] as const)(
    "a refusal to create says the reason the server gave: %i %s %s",
    async (status, code, reason, words) => {
      renderAt(TAB, {
        ...agentServer().routes,
        ...managerRoutes,
        [`GET ${LIST}`]: () => listed([], 0, 0),
        [`POST ${PREVIEW}`]: () =>
          json(200, { on_count: 0, runs_within_day: 0 }),
        [`POST ${LIST}`]: () =>
          apiError(status, code, "refused", false, { reason_code: reason }),
      });
      await screen.findByText("루틴이 없습니다");
      const user = await setupUser();
      await user.click(await screen.findByRole("button", { name: "새 루틴" }));
      const form = within(await screen.findByRole("dialog"));
      await user.type(form.getByLabelText("이름"), "한 번");
      await user.type(form.getByLabelText("작업 내용"), "한 번 해 줘.");
      await waitFor(() =>
        expect(form.getAllByRole("option").length).toBeGreaterThan(6),
      );
      await user.selectOptions(form.getByLabelText("채널"), BINDING_ID);
      await user.selectOptions(form.getByLabelText("반복"), "once");
      // A day the form does not hold back for being past.
      const date = form.getByLabelText("날짜");
      await user.clear(date);
      await user.type(date, "2999-01-01");
      await user.click(form.getByRole("button", { name: "시작" }));
      expect((await refusalNote()).textContent).toBe(words);
    },
  );

  for (const [locale, title, schedule] of [
    ["en", "Routines", "Weekdays at 09:00 (Asia/Seoul)"],
    ["ja", "ルーティン", "平日 09:00（Asia/Seoul）"],
  ] as const) {
    test(`speaks ${locale}`, async () => {
      renderAt(
        TAB,
        {
          ...agentServer().routes,
          ...managerRoutes,
          [`GET ${LIST}`]: () => listed([routine()]),
        },
        locale,
      );
      expect(await screen.findByRole("cell", { name: schedule })).toBeDefined();
      expect(screen.getByRole("tab", { name: title })).toBeDefined();
    });
  }
});
