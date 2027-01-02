import { describe, expect, test } from "bun:test";
import { READ_ONCE_MORE_MS } from "@werft-ai/core";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { apiError, json, USER_ID } from "../../test-support/fake-api.ts";
import { pacesOf } from "../../test-support/paces.ts";
import { appHarness } from "../../test-support/render-app.tsx";
import {
  BINDING,
  detailAt,
  detailOf,
  EVERYTHING,
  LIST,
  listed,
  managerRoutes,
  memberRoutes,
  NOTHING,
  type Routine,
  type Run,
  routine,
  routinePath,
  run,
  stateOf,
  TAB,
} from "./routine-fixtures.ts";

const { renderAt, screen, waitFor, within } = await appHarness();

const bodyRows = (list: HTMLElement, count: number) =>
  waitFor(() => {
    const found = within(list).getAllByRole("row").slice(1);
    expect(found.length).toBe(count);
    return found;
  });

const page = (line: Routine, runs: Run[] = []) => ({
  ...agentServer().routes,
  ...managerRoutes,
  [`GET ${routinePath(line.id)}`]: () => detailOf(line, runs),
});

describe("루틴 한 줄의 쪽", () => {
  test("shows the way up, the name with its state and kind beside it, what it does and when it runs next under it, and the facts left aligned, with its runs under them", async () => {
    const line = routine({ run_token_max: 2_000_000, kind: "look_around" });
    renderAt(detailAt(line.id), page(line, [run()]));
    const title = await screen.findByRole("heading", {
      level: 1,
      name: "어제 실패한 배포",
    });
    const way = within(screen.getByRole("navigation", { name: "위치" }));
    expect(way.getByRole("link", { name: "루틴" }).getAttribute("href")).toBe(
      `/agents/${AGENT_ID}?tab=routines`,
    );
    expect(
      way.getByRole("link", { name: "결제 담당" }).getAttribute("href"),
    ).toBe(`/agents/${AGENT_ID}`);
    const head = document.querySelector(
      "[data-slot=page-header]",
    ) as HTMLElement;
    expect(stateOf(head)).toEqual({ text: "켜짐", dot: "done" });
    expect(head.querySelector("[data-slot=badge]")?.textContent).toBe(
      "둘러보기",
    );
    expect(title.textContent).toBe("어제 실패한 배포");
    expect(within(head).getByText(/^읽기만 합니다 ·/).textContent).toMatch(
      /^읽기만 합니다 · 다음 회차 .+/,
    );
    const facts = document.querySelector("dl") as HTMLElement;
    expect(facts.getAttribute("data-variant")).toBe("grid");
    expect(
      [...facts.querySelectorAll("dt")].map((label) => label.textContent),
    ).toEqual([
      "작업 내용",
      "일정",
      "보고 채널",
      "만든 사람",
      "회차당 최대 토큰",
    ]);
    expect(facts.textContent).toContain("평일 09:00 (Asia/Seoul)");
    expect(facts.textContent).toContain("2,000,000");
    await waitFor(() => expect(facts.textContent).toContain("Kim"));
    await waitFor(() => expect(facts.textContent).toContain("#deploys 맨 위"));
    const task = within(facts).getByText(
      "어제 실패한 배포와 맡은 사람을 정리해 줘.",
    );
    expect(task.className).toContain("whitespace-pre-wrap");
    expect(task.closest("dd")?.className).not.toContain("text-end");
    expect(screen.getByRole("table", { name: "회차 기록" })).toBeDefined();
  });

  test.each([
    ["ko", "검색으로 찾은 글에서 만듦: #product, C0NEWS, 비공개 채널 ("],
    [
      "en",
      "Made from posts found by search: #product, C0NEWS, Private channel (",
    ],
    ["ja", "検索で見つけた投稿から作成: #product、C0NEWS、非公開チャンネル ("],
  ] as const)(
    "a task written from posts a search found says which channels and when (%s)",
    async (locale, words) => {
      const line = routine({
        found_by_search: {
          history: [],
          search: [
            { id: "C0PRODUCT", name: "product" },
            { id: "C0NEWS", name: null },
            { id: "C0SALES", name: null, is_private: true },
          ],
          found_at: "2026-12-03T04:12:00.000Z",
        },
      });
      renderAt(detailAt(line.id), page(line), locale);
      const task = await screen.findByText(line.instructions ?? "");
      expect(task.closest("dd")?.textContent).toContain(words);
    },
  );

  test.each([
    ["ko", "검색한 대화에서 만듦, 찾은 곳: #product ("],
    ["en", "Made in a conversation where search found posts in: #product ("],
    ["ja", "検索した会話で作成、見つけた場所: #product ("],
  ] as const)(
    "a task made later in a conversation that searched says so (%s)",
    async (locale, words) => {
      const line = routine({
        found_by_search: {
          history: [],
          search: [{ id: "C0PRODUCT", name: "product" }],
          found_at: "2026-12-03T04:12:00.000Z",
          in_conversation: true,
        },
      });
      renderAt(detailAt(line.id), page(line), locale);
      const task = await screen.findByText(line.instructions ?? "");
      expect(task.closest("dd")?.textContent).toContain(words);
    },
  );

  test("a task written from none says nothing of a search", async () => {
    const line = routine({ found_by_search: null });
    renderAt(detailAt(line.id), page(line));
    const task = await screen.findByText(line.instructions ?? "");
    expect(task.closest("dd")?.textContent).toBe(line.instructions ?? "");
  });

  test("the runs say how each went: a link to the session, its cost, a failure's reason, and one row for the server's down time", async () => {
    const line = routine();
    const sessionId = crypto.randomUUID();
    renderAt(
      detailAt(line.id),
      page(line, [
        run({ session_id: sessionId }),
        run({
          state: "failed",
          reason: "budget_refused",
          tokens_used: 1200,
          cost_usd: null,
        }),
        // An API from before the field sends no cost at all.
        (({ cost_usd: _, ...rest }) => rest)(
          run({
            state: "skipped",
            reason: "server_down",
            missed_count: 3,
            session_id: null,
            tokens_used: null,
          }),
        ),
        run({
          state: "skipped",
          reason: "previous_run_open",
          paused_for_input: true,
          session_id: null,
          tokens_used: null,
        }),
        run({
          state: "skipped",
          reason: "place_unreachable",
          session_id: null,
          tokens_used: null,
        }),
        run({
          state: "skipped",
          reason: "sharing_unconfirmed",
          session_id: null,
          tokens_used: null,
        }),
        run({
          state: "skipped",
          reason: "channel_shared",
          session_id: null,
          tokens_used: null,
        }),
      ]),
    );
    const runs = await screen.findByRole("table", { name: "회차 기록" });
    expect(
      within(runs)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["정해진 시각", "결과", "세션", "비용"]);
    const rows = await bodyRows(runs, 7);
    expect(rows[0]?.textContent).toContain("완료");
    expect(
      rows.slice(0, 3).map((row) => row.lastElementChild?.textContent),
    ).toEqual(["$0.42", "—", "—"]);
    expect(
      within(rows[0] as HTMLElement)
        .getByRole("link", { name: "세션 열기" })
        .getAttribute("href"),
    ).toBe(`/sessions/${sessionId}`);
    expect(rows[1]?.textContent).toContain("실패");
    expect(rows[1]?.textContent).toContain("에이전트 예산이 모자랐습니다");
    // A run skipped behind a paused one says why, on its own row only.
    const behindInput = "그때 세션이 승인이나 답을 기다리며 멈춰 있었습니다.";
    expect(rows[3]?.textContent).toContain(behindInput);
    expect(rows[4]?.textContent).not.toContain(behindInput);
    expect(rows[2]?.textContent).toContain("서버가 쉼, 3번");
    expect(rows[2]?.textContent).not.toContain("건너뜀");
    expect(rows[3]?.textContent).toContain("건너뜀");
    expect(rows[3]?.textContent).toContain("앞 회차가 아직 열려 있었습니다");
    expect(rows[4]?.textContent).toContain("건너뜀");
    expect(rows[4]?.textContent).toContain("채널이나 스레드에 닿지 못했습니다");
    expect(rows[5]?.textContent).toContain(
      "채널이 다른 조직과 공유됐는지 확인하지 못했습니다",
    );
    expect(rows[6]?.textContent).toContain(
      "다른 조직에 공유했거나 초대 중인 채널이었습니다",
    );
    expect(rows.map((row) => stateOf(row as HTMLElement).dot)).toEqual([
      "done",
      "failed",
      "idle",
      "idle",
      "idle",
      "idle",
      "idle",
    ]);
    expect(runs.querySelector("[data-slot=badge]")).toBeNull();
  });

  test("a run that did not update packages says why", async () => {
    const line = routine({ updates_repository_id: "payments" });
    const skipped = { state: "skipped", session_id: null } as const;
    renderAt(
      detailAt(line.id),
      page(line, [
        run({ ...skipped, reason: "channel_guests" }),
        run({ ...skipped, reason: "source_unreadable" }),
      ]),
    );
    const runs = await screen.findByRole("table", { name: "회차 기록" });
    const rows = await bodyRows(runs, 2);
    // It opens a pull request, so it does not only read.
    expect(screen.queryByText(/읽기만 합니다/)).toBeNull();
    expect(rows[0]?.textContent).toContain(
      "채널에 게스트나 다른 조직 사람이 있거나, 있는지 확인하지 못했습니다",
    );
    expect(rows[1]?.textContent).toContain(
      "저장소의 패키지를 확인하지 못했거나, 에이전트의 GitHub 설정에서 저장소가 꺼져 있었습니다",
    );
  });

  test("a run closed for a deleted message says so, and a failed run with no reason says only that it failed", async () => {
    const line = routine();
    renderAt(
      detailAt(line.id),
      page(line, [
        run({ state: "failed", reason: "source_deleted" }),
        run({ state: "failed", reason: null }),
      ]),
    );
    const runs = await screen.findByRole("table", { name: "회차 기록" });
    const rows = await bodyRows(runs, 2);
    const deleted = "근거가 된 글이 지워져 닫았습니다";
    expect(rows[0]?.textContent).toContain("실패");
    expect(rows[0]?.textContent).toContain(deleted);
    expect(rows[1]?.textContent).toContain("실패");
    expect(rows[1]?.textContent).not.toContain(deleted);
  });

  test("an open run paused for its tokens says so and how to go on; one going on, or from a server without the field, does not", async () => {
    const line = routine({ run_token_max: 1_000 });
    const open = { state: "open", ended_at: null } as const;
    renderAt(
      detailAt(line.id),
      page(line, [
        run({ ...open, tokens_used: 1_500, paused_for_tokens: true }),
        run({ ...open, tokens_used: 400, paused_for_tokens: false }),
        run({ ...open, tokens_used: 1_500 }),
      ]),
    );
    const rows = await bodyRows(
      await screen.findByRole("table", { name: "회차 기록" }),
      3,
    );
    const paused =
      "토큰을 많이 써서 멈췄습니다. 스레드에 한 줄 남기면 이어 갑니다.";
    expect(rows.map((row) => row.textContent?.includes(paused))).toEqual([
      true,
      false,
      false,
    ]);
    expect(rows.map((row) => row.textContent?.includes("실행 중"))).toEqual([
      true,
      true,
      true,
    ]);
  });

  test("an open run paused on an unanswered request says so; one going on, or from a server without the field, does not", async () => {
    const line = routine();
    const open = { state: "open", ended_at: null } as const;
    renderAt(
      detailAt(line.id),
      page(line, [
        run({ ...open, paused_for_input: true }),
        run({ ...open, paused_for_input: false }),
        run({ ...open }),
      ]),
    );
    const rows = await bodyRows(
      await screen.findByRole("table", { name: "회차 기록" }),
      3,
    );
    const paused =
      "승인이나 답을 기다리며 멈췄습니다. 에이전트 관리자가 답하면 이어 갑니다.";
    expect(rows.map((row) => row.textContent?.includes(paused))).toEqual([
      true,
      false,
      false,
    ]);
  });

  test("a run that answered and was not saved says so, and is over like any other; one that was, or from a server without the field, does not", async () => {
    const line = routine();
    renderAt(
      detailAt(line.id),
      page(line, [
        run({ answer_not_saved: true }),
        run({ answer_not_saved: false }),
        run({}),
      ]),
    );
    const rows = await bodyRows(
      await screen.findByRole("table", { name: "회차 기록" }),
      3,
    );
    const said =
      "답은 나왔지만 작업 기록을 저장하지 못했습니다. 바뀐 파일은 남지 않았을 수 있습니다.";
    expect(rows.map((row) => row.textContent?.includes(said))).toEqual([
      true,
      false,
      false,
    ]);
    expect(rows.map((row) => row.textContent?.includes("완료"))).toEqual([
      true,
      true,
      true,
    ]);
  });

  test("a run says how many calls it did not make as no one was there to answer, and is over like any other; one with none, or from a server without the field, says nothing", async () => {
    const line = routine();
    renderAt(
      detailAt(line.id),
      page(line, [
        run({ refused_unanswered: 2 }),
        run({ refused_unanswered: 0 }),
        run(),
      ]),
    );
    const rows = await bodyRows(
      await screen.findByRole("table", { name: "회차 기록" }),
      3,
    );
    const text = rows.map((row) => row.textContent ?? "");
    expect(text[0]).toContain("승인이나 답이 필요해 실행하지 않은 호출 2건");
    expect(text.map((row) => row.includes("승인이나 답이 필요해"))).toEqual([
      true,
      false,
      false,
    ]);
    expect(text.map((row) => row.includes("실패"))).toEqual([
      false,
      false,
      false,
    ]);
  });

  test("a paused routine says it is paused beside its name, has no next run, and gives why in the facts; the state is not a row of them", async () => {
    const line = routine({
      state: "paused",
      paused_reason: "misses",
      next_run_at: null,
    });
    renderAt(detailAt(line.id), page(line));
    await screen.findByRole("heading", { level: 1 });
    const head = document.querySelector(
      "[data-slot=page-header]",
    ) as HTMLElement;
    expect(stateOf(head)).toEqual({ text: "멈춤", dot: "idle" });
    expect(
      within(head)
        .getByText(/^읽기만 합니다 ·/)
        .textContent?.trim(),
    ).toBe("읽기만 합니다 · 다음 회차 —");
    const facts = document.querySelector("dl") as HTMLElement;
    expect(facts.querySelector("[data-slot=status-text]")).toBeNull();
    expect(facts.textContent).toContain(
      "멈춘 이유회차가 이어서 돌지 못해 스스로 멈췄습니다.",
    );
  });

  test.each([
    [
      "guest_instructions",
      "게스트가 만든 루틴이라 멈췄습니다. 멤버가 확인하고 저장하면 다시 돕니다.",
    ],
    [
      "writer_unconfirmed",
      "만든 사람이 멤버인지 확인할 수 없어 멈췄습니다. 멤버가 확인하고 저장하면 다시 돕니다.",
    ],
  ] as const)(
    "a routine held for %s says why, and is read and saved from there",
    async (held_reason, why) => {
      const user = await setupUser();
      let line = routine({
        held_reason,
        allowed: { ...EVERYTHING, save_instructions: true },
      });
      const sent: unknown[] = [];
      renderAt(detailAt(line.id), {
        ...page(line),
        [`GET ${routinePath(line.id)}`]: () => detailOf(line),
        [`PUT ${routinePath(line.id)}/instructions`]: async (request) => {
          sent.push(await request.json());
          line = { ...line, held_reason: null };
          return json(200, { routine: line, receipt_id: crypto.randomUUID() });
        },
      });
      expect(await screen.findByText(why)).toBeDefined();
      await user.click(
        screen.getByRole("button", { name: "작업 내용 확인하기" }),
      );
      const dialog = await screen.findByRole("dialog");
      const box = within(dialog).getByRole("textbox", { name: "작업 내용" });
      expect((box as HTMLTextAreaElement).value).toBe(line.instructions ?? "");
      await user.click(within(dialog).getByRole("button", { name: "저장" }));
      await waitFor(() => expect(screen.queryByText(why)).toBeNull());
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(sent).toEqual([{ instructions: line.instructions, revision: 3 }]);
    },
  );

  test.each([
    [
      "budget_refused",
      "예산이 모자라 회차가 돌지 않습니다. 예산이 풀리면 다시 돕니다.",
    ],
    ["budget_zero", "월 예산이 없어 회차가 돌지 않습니다."],
  ] as const)(
    "a routine that is on with %s reads as stopped by the budget, and saving its task is no way out",
    async (held_reason, why) => {
      const line = routine({
        held_reason,
        allowed: { ...EVERYTHING, save_instructions: true },
      });
      renderAt(detailAt(line.id), page(line));
      expect(await screen.findByText(why)).toBeDefined();
      const head = document.querySelector(
        "[data-slot=page-header]",
      ) as HTMLElement;
      expect(stateOf(head)).toEqual({ text: "예산으로 멈춤", dot: "wait" });
      expect(
        screen.queryByRole("button", { name: "작업 내용 확인하기" }),
      ).toBeNull();
    },
  );

  test("whoever may not save the task sees why it is held and no button; a refused save says so and keeps what was typed", async () => {
    const held_reason = "guest_instructions";
    const other = routine({
      held_reason,
      allowed: { ...NOTHING, save_instructions: false },
    });
    renderAt(detailAt(other.id), page(other));
    expect(
      await screen.findByText(/^게스트가 만든 루틴이라 멈췄습니다\./),
    ).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "작업 내용 확인하기" }),
    ).toBeNull();
    document.body.replaceChildren();
    const user = await setupUser();
    const line = routine({
      held_reason,
      allowed: { ...EVERYTHING, save_instructions: true },
    });
    renderAt(detailAt(line.id), {
      ...page(line),
      [`PUT ${routinePath(line.id)}/instructions`]: () =>
        apiError(403, "FORBIDDEN", "forbidden"),
    });
    await user.click(
      await screen.findByRole("button", { name: "작업 내용 확인하기" }),
    );
    const dialog = await screen.findByRole("dialog");
    const box = within(dialog).getByRole("textbox", { name: "작업 내용" });
    await user.type(box, " 짧게.");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect((await screen.findByRole("alert")).textContent).not.toBe("");
    expect((box as HTMLTextAreaElement).value).toBe(
      `${line.instructions} 짧게.`,
    );
  });

  test("the runs' head says what the record is for, by kind", async () => {
    const task = routine();
    renderAt(detailAt(task.id), page(task));
    expect(
      await screen.findByText(
        "정해진 시각마다 도는 회차와 그 결과가 여기에 남습니다.",
      ),
    ).toBeDefined();
    document.body.replaceChildren();
    const look = routine({ kind: "look_around" });
    renderAt(detailAt(look.id), page(look));
    expect(
      await screen.findByText(
        "빈손인 회차는 채널에 글을 올리지 않고 여기에만 남습니다.",
      ),
    ).toBeDefined();
  });

  test("a look-around routine lists the places it looks at, a workspace MCP server by the name the agent's list gives; a task routine has no such row", async () => {
    const serverId = crypto.randomUUID();
    const look = routine({
      kind: "look_around",
      sources: [
        { id: crypto.randomUUID(), kind: "code", repository_id: "werft" },
        { id: crypto.randomUUID(), kind: "issues", repository_id: "werft" },
        { id: crypto.randomUUID(), kind: "ci", repository_id: "sample-app" },
        { id: crypto.randomUUID(), kind: "connector", server_id: serverId },
        { id: crypto.randomUUID(), kind: "past_tasks" },
      ],
    });
    renderAt(detailAt(look.id), {
      ...page(look),
      [`GET /v1/agents/${AGENT_ID}/mcp/workspace-servers`]: () =>
        json(200, {
          items: [
            {
              server_id: serverId,
              name: "tracker",
              on: true,
              state: "active",
              connected_by: null,
              tool_count: 0,
              tool_default: "read_only",
              tools: [],
            },
          ],
        }),
    });
    const label = await screen.findByText("확인 대상");
    const places = label.nextElementSibling as HTMLElement;
    await waitFor(() =>
      expect(
        within(places)
          .getAllByRole("listitem")
          .map((item) => item.textContent),
      ).toEqual([
        "werft의 코드",
        "werft의 이슈와 PR",
        "sample-app의 CI 결과",
        "워크스페이스 MCP 서버 tracker",
        "이 에이전트의 지난 작업",
      ]),
    );
    document.body.replaceChildren();
    const task = routine();
    renderAt(detailAt(task.id), page(task));
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByText("확인 대상")).toBeNull();
  });

  test("a look-around with no place chosen yet says so, and still offers its channels", async () => {
    const look = routine({
      kind: "look_around",
      sources: [],
      allowed: { ...EVERYTHING, set_channels: true },
    });
    renderAt(detailAt(look.id), page(look));
    const label = await screen.findByText("확인 대상");
    expect(label.nextElementSibling?.textContent).toBe(
      "아직 고른 곳이 없습니다. 볼 채널을 고르면 다음 실행부터 봅니다.",
    );
    expect(
      await screen.findByRole("button", { name: "볼 채널" }),
    ).toBeDefined();
  });

  test("a workspace MCP server the reader cannot look up is named by its id, and the agent's list is not asked for when no place is a server", async () => {
    const serverId = crypto.randomUUID();
    let asked = 0;
    const servers = {
      [`GET /v1/agents/${AGENT_ID}/mcp/workspace-servers`]: () => {
        asked += 1;
        return apiError(403, "FORBIDDEN", "forbidden");
      },
    };
    const look = routine({
      kind: "look_around",
      sources: [
        { id: crypto.randomUUID(), kind: "connector", server_id: serverId },
      ],
    });
    renderAt(detailAt(look.id), { ...page(look), ...servers });
    await waitFor(() => expect(asked).toBe(1));
    expect(
      await screen.findByText(`워크스페이스 MCP 서버 ${serverId}`),
    ).toBeDefined();
    document.body.replaceChildren();
    asked = 0;
    const repoOnly = routine({
      kind: "look_around",
      sources: [
        { id: crypto.randomUUID(), kind: "code", repository_id: "werft" },
      ],
    });
    renderAt(detailAt(repoOnly.id), { ...page(repoOnly), ...servers });
    await screen.findByText("werft의 코드");
    expect(asked).toBe(0);
  });

  test("a routine with no run yet says so", async () => {
    const line = routine();
    renderAt(detailAt(line.id), page(line));
    expect(await screen.findByText("아직 회차가 없습니다")).toBeDefined();
  });

  test("more runs are read a page at a time: a second press while the next page is coming asks for it once, and the button goes when none is left", async () => {
    const line = routine();
    const first = [run(), run()];
    const second = [run()];
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const cursors: (string | null)[] = [];
    renderAt(detailAt(line.id), {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${routinePath(line.id)}`]: async (request) => {
        const cursor = new URL(request.url).searchParams.get("cursor");
        cursors.push(cursor);
        if (cursor === null) {
          return json(200, {
            routine: line,
            runs: first,
            next_cursor: "page-2",
          });
        }
        await held;
        return json(200, { routine: line, runs: second, next_cursor: null });
      },
    });
    const runs = await screen.findByRole("table", { name: "회차 기록" });
    await bodyRows(runs, 2);
    const user = await setupUser();
    const more = screen.getByRole("button", { name: "더 보기" });
    await user.click(more);
    await user.click(more);
    release();
    await bodyRows(runs, 3);
    expect(cursors).toEqual([null, "page-2"]);
    expect(screen.queryByRole("button", { name: "더 보기" })).toBeNull();
  });

  test("a reader who cannot read the agent sees why the task is not shown, and none of it", async () => {
    const line = routine({ instructions: null });
    renderAt(detailAt(line.id), page(line));
    await screen.findByRole("heading", { level: 1 });
    const facts = document.querySelector("dl") as HTMLElement;
    expect(facts.textContent).toContain(
      "이 에이전트를 읽을 수 있는 사람만 작업 내용을 봅니다.",
    );
    expect(facts.querySelector(".whitespace-pre-wrap")).toBeNull();
  });

  test("no token maximum is said as not set", async () => {
    const line = routine({ run_token_max: null });
    renderAt(detailAt(line.id), page(line));
    await screen.findByRole("heading", { level: 1 });
    const facts = document.querySelector("dl") as HTMLElement;
    expect(facts.textContent).toContain("정하지 않음");
  });

  test("a state, run or reason a later server adds opens, as unknown, with no switch to press", async () => {
    const line = routine({
      name: "새 상태",
      state: "archived" as Routine["state"],
    });
    renderAt(
      detailAt(line.id),
      page(line, [
        run({ state: "queued" as Run["state"] }),
        run({ state: "failed", reason: "toString" as Run["reason"] }),
      ]),
      "ko",
      "warn",
    );
    const runs = await screen.findByRole("table", { name: "회차 기록" });
    const rows = await bodyRows(runs, 2);
    expect(stateOf(rows[0] as HTMLElement)).toEqual({
      text: "알 수 없음",
      dot: "idle",
    });
    expect(stateOf(rows[1] as HTMLElement)).toEqual({
      text: "실패",
      dot: "failed",
    });
    expect(rows[1]?.textContent).not.toContain("에이전트 예산이 모자랐습니다");
    const head = document.querySelector(
      "[data-slot=page-header]",
    ) as HTMLElement;
    expect(stateOf(head)).toEqual({ text: "알 수 없음", dot: "idle" });
    expect(screen.queryByRole("button", { name: "멈춤" })).toBeNull();
    expect(screen.queryByRole("button", { name: "다시 켜기" })).toBeNull();
  });

  test("a routine of another agent, or one the server does not give, is shown as not found", async () => {
    const elsewhere = routine({ agent_id: crypto.randomUUID() });
    renderAt(detailAt(elsewhere.id), page(elsewhere));
    expect(
      await screen.findByText("에이전트를 찾을 수 없습니다"),
    ).toBeDefined();
  });

  test("a routine the server says is gone is shown as not found", async () => {
    const line = routine();
    renderAt(detailAt(line.id), {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${routinePath(line.id)}`]: () =>
        apiError(404, "NOT_FOUND", "not found"),
    });
    expect(
      await screen.findByText("에이전트를 찾을 수 없습니다"),
    ).toBeDefined();
  });
});

describe("멈춤, 다시 켜기, 삭제", () => {
  test("a routine that is on has a pause button; pressing it posts, reads the routine again and says it is paused", async () => {
    const line = routine();
    let paused = false;
    const { api } = renderAt(detailAt(line.id), {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${routinePath(line.id)}`]: () =>
        detailOf(
          paused ? { ...line, state: "paused", paused_reason: "person" } : line,
        ),
      [`POST ${routinePath(line.id)}/pause`]: () => {
        paused = true;
        return json(200, {
          routine: { ...line, state: "paused", paused_reason: "person" },
          receipt_id: crypto.randomUUID(),
        });
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "멈춤" }));
    expect(await screen.findByText("멈췄습니다.")).toBeDefined();
    expect(await screen.findByText("사람이 멈췄습니다.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "멈춤" })).toBeNull();
    expect(screen.getByRole("button", { name: "다시 켜기" })).toBeDefined();
    expect(
      api.calls.filter((c) => c.method === "POST").map((c) => c.path),
    ).toEqual([`${routinePath(line.id)}/pause`]);
  });

  test("a pause that finds it paused already says that", async () => {
    const line = routine();
    renderAt(detailAt(line.id), {
      ...page(line),
      [`POST ${routinePath(line.id)}/pause`]: () =>
        json(200, {
          routine: { ...line, state: "paused", paused_reason: "person" },
          receipt_id: null,
        }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "멈춤" }));
    expect(await screen.findByText("이미 멈춰 있었습니다.")).toBeDefined();
  });

  test("a paused routine has a turn-on button; pressing it posts, and one already on says that", async () => {
    const stopped = routine({
      state: "paused",
      paused_reason: "misses",
      next_run_at: null,
    });
    const { api } = renderAt(detailAt(stopped.id), {
      ...page(stopped),
      [`POST ${routinePath(stopped.id)}/resume`]: () =>
        json(200, { routine: routine(), receipt_id: null }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "다시 켜기" }));
    expect(await screen.findByText("이미 켜져 있었습니다.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "멈춤" })).toBeNull();
    expect(
      api.calls.filter((c) => c.method === "POST").map((c) => c.path),
    ).toEqual([`${routinePath(stopped.id)}/resume`]);
  });

  test("turning on one whose runs are not posted in its channel says so", async () => {
    const stopped = routine({ state: "paused", paused_reason: "person" });
    renderAt(detailAt(stopped.id), {
      ...page(stopped),
      [`POST ${routinePath(stopped.id)}/resume`]: () =>
        json(200, {
          routine: routine(),
          receipt_id: crypto.randomUUID(),
          unposted: true,
        }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "다시 켜기" }));
    expect(
      await screen.findByText(/이 채널에는 시작과 결과를 올리지 않습니다/),
    ).toBeDefined();
  });

  test("turning on again refused for one outside the private channel says so", async () => {
    const stopped = routine({ state: "paused", paused_reason: "person" });
    renderAt(detailAt(stopped.id), {
      ...page(stopped),
      [`POST ${routinePath(stopped.id)}/resume`]: () =>
        apiError(403, "FORBIDDEN", "forbidden", false, {
          reason_code: "not_channel_member",
        }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "다시 켜기" }));
    expect(
      await screen.findByText(
        "이 비공개 채널에 있는 사람만 여기에 루틴을 만들거나 고치거나 실행하거나 다시 켤 수 있습니다.",
      ),
    ).toBeDefined();
  });

  test("deleting asks first in the danger zone, then deletes it and returns to the list", async () => {
    const line = routine();
    let deleted = false;
    const { api } = renderAt(detailAt(line.id), {
      ...page(line),
      [`GET ${LIST}`]: () => (deleted ? listed([], 0, 0) : listed([line])),
      [`DELETE ${routinePath(line.id)}`]: () => {
        deleted = true;
        return json(200, { receipt_id: crypto.randomUUID() });
      },
    });
    const zone = await screen.findByRole("region", { name: "위험 구역" });
    const user = await setupUser();
    expect(within(zone).getByText("이 루틴 삭제")).toBeDefined();
    await user.click(
      within(zone).getByRole("button", { name: "이 루틴 삭제" }),
    );
    const confirm = await screen.findByRole("alertdialog", {
      name: "어제 실패한 배포 삭제",
    });
    expect(api.calls.some((c) => c.method === "DELETE")).toBe(false);
    await user.click(within(confirm).getByRole("button", { name: "삭제" }));
    expect(await screen.findByText("루틴이 없습니다")).toBeDefined();
    expect(
      api.calls.filter((c) => c.method === "DELETE").map((c) => c.path),
    ).toEqual([routinePath(line.id)]);
  });

  test("cancelling the confirmation deletes nothing", async () => {
    const line = routine();
    const { api } = renderAt(detailAt(line.id), page(line));
    const user = await setupUser();
    await user.click(
      within(
        await screen.findByRole("region", { name: "위험 구역" }),
      ).getByRole("button", { name: "이 루틴 삭제" }),
    );
    const confirm = await screen.findByRole("alertdialog");
    await user.click(within(confirm).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(api.calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  // What the server says the caller may do decides the buttons, nothing else:
  // the console's own guess of a role would miss a routine.manage the policy
  // records without a role, and a start in the routine's channel.
  const callers = [
    { who: "its maker", allowed: EVERYTHING },
    { who: "someone with routine.manage", allowed: EVERYTHING },
    { who: "someone routine.manage was recorded for", allowed: EVERYTHING },
    {
      who: "someone who only starts work in its channel",
      allowed: { pause: true, resume: false, delete: false },
    },
    {
      who: "its maker who may no longer start work there",
      allowed: { pause: true, resume: false, delete: true },
    },
    { who: "someone with nothing", allowed: NOTHING },
  ] as const;
  for (const { who, allowed } of callers) {
    test(`${who}: pause ${allowed.pause}, turn on again ${allowed.resume}, delete ${allowed.delete}`, async () => {
      const on = routine({ allowed });
      const stopped = routine({ allowed, state: "paused" });
      renderAt(detailAt(on.id), page(on));
      await screen.findByRole("heading", { level: 1 });
      expect(!!screen.queryByRole("button", { name: "멈춤" })).toBe(
        allowed.pause,
      );
      expect(!!screen.queryByRole("region", { name: "위험 구역" })).toBe(
        allowed.delete,
      );
      expect(screen.queryByRole("button", { name: "다시 켜기" })).toBeNull();
      document.body.replaceChildren();
      renderAt(detailAt(stopped.id), page(stopped));
      await screen.findByRole("heading", { level: 1 });
      expect(!!screen.queryByRole("button", { name: "다시 켜기" })).toBe(
        allowed.resume,
      );
      expect(screen.queryByRole("button", { name: "멈춤" })).toBeNull();
    });
  }

  test("a server that gives no allowed answer shows no button to press", async () => {
    const { allowed: _, ...old } = routine();
    renderAt(detailAt(old.id), page(old as Routine));
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("button", { name: "멈춤" })).toBeNull();
    expect(screen.queryByRole("region", { name: "위험 구역" })).toBeNull();
  });

  test("a refusal is said on that routine's page only: the next routine opened shows none", async () => {
    const first = routine({ name: "첫째", created_by_user_id: USER_ID });
    const second = routine({ name: "둘째" });
    renderAt(TAB, {
      ...agentServer().routes,
      ...memberRoutes,
      [`GET ${LIST}`]: () => listed([first, second]),
      [`GET ${routinePath(first.id)}`]: () => detailOf(first),
      [`GET ${routinePath(second.id)}`]: () => detailOf(second),
      [`POST ${routinePath(first.id)}/pause`]: () =>
        apiError(403, "FORBIDDEN", "forbidden"),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("link", { name: "첫째 열기" }));
    await user.click(await screen.findByRole("button", { name: "멈춤" }));
    const refusal = "에이전트 관리자와 오너만 할 수 있습니다. 지금 역할: 멤버.";
    expect(await screen.findByText(refusal)).toBeDefined();
    await user.click(
      within(screen.getByRole("navigation", { name: "위치" })).getByRole(
        "link",
        { name: "루틴" },
      ),
    );
    await user.click(await screen.findByRole("link", { name: "둘째 열기" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "둘째" }),
    ).toBeDefined();
    expect(screen.queryByText(refusal)).toBeNull();
  });
});

describe("끝난 한 번짜리", () => {
  for (const [locale, state, line] of [
    ["ko", "완료", "한 번짜리 실행은 끝났습니다. 다시 하려면 새로 만드세요."],
    [
      "en",
      "Finished",
      "This one-time run is over. To run it again, make a new one.",
    ],
    [
      "ja",
      "完了",
      "1回だけの実行は終わりました。もう一度実行するには、新しく作成してください。",
    ],
  ] as const) {
    test(`${locale}: says ended beside its name, with one line in place of a switch`, async () => {
      const ended = routine({
        state: "ended",
        next_run_at: null,
        allowed: { pause: false, resume: false, delete: true },
      });
      renderAt(detailAt(ended.id), page(ended), locale);
      expect(await screen.findByText(line)).toBeDefined();
      const head = document.querySelector(
        "[data-slot=page-header]",
      ) as HTMLElement;
      expect(stateOf(head)).toEqual({ text: state, dot: "idle" });
      expect(within(head).queryByRole("button")).toBeNull();
    });
  }
});

const PROPOSALS = "/v1/task-proposals";
/** The page's own questions: the sidebar asks for every routine's, to count. */
const ofRoutine = (search: string) => search.includes("routine_id=");
const made = (over: Partial<NonNullable<Run["proposals"]>> = {}) => ({
  open: 0,
  started: 0,
  expired: 0,
  withdrawn: 0,
  unposted: 0,
  unposted_channel_shared: 0,
  unposted_sharing_unconfirmed: 0,
  ...over,
});
const watching = (over: Partial<Routine> = {}) =>
  routine({ kind: "look_around", sources: [], ...over });

test.each([
  [
    "ko",
    "먼저 연 업데이트 PR이 아직 열려 있어 새로 열지 않음",
    "다른 세션이 업데이트하는 중이라 새로 열지 않음",
    "바뀐 게 없어 열지 않음",
  ],
  [
    "en",
    "An earlier update pull request is still open, not started",
    "Another session was already updating, not started",
    "Nothing changed, not started",
  ],
  [
    "ja",
    "先に開いた更新の PR がまだ開いているため実行せず",
    "別のセッションが更新中のため実行せず",
    "変更がないため実行せず",
  ],
] as const)(
  "%s: a run skipped for an update open already says so, with its pull request where the reader may see it; nothing to update is said apart",
  async (locale, pullRequest, session, nothing) => {
    const line = routine();
    const skipped = (update_under_way?: Run["update_under_way"]) =>
      run({
        state: "skipped",
        reason: "unchanged",
        ...(update_under_way !== undefined && { update_under_way }),
      });
    const url = "https://example.com/pull/77";
    renderAt(
      detailAt(line.id),
      page(line, [
        skipped({ by: "pull_request", pull_request: { number: 77, url } }),
        skipped({ by: "pull_request", pull_request: null }),
        skipped({ by: "session", pull_request: null }),
        skipped(null),
        // From a server older than the field.
        skipped(),
      ]),
      locale,
    );
    const rows = await bodyRows(await screen.findByRole("table"), 5);
    expect(rows.map((row) => stateOf(row).text)).toEqual([
      pullRequest,
      pullRequest,
      session,
      nothing,
      nothing,
    ]);
    expect(
      rows.map((row) =>
        row.querySelector("[data-slot=row-lines] a")?.getAttribute("href"),
      ),
    ).toEqual([url, undefined, undefined, undefined, undefined]);
    // Withheld, neither its number nor its repository is on the screen.
    expect(
      rows.map((row) => /77|example\.com/.test(row.textContent ?? "")),
    ).toEqual([true, false, false, false, false]);
  },
);

describe("둘러보기 회차의 결과와 이번 달", () => {
  test("a run says what its proposals came to, and those that never went up only when there are some; from a server without the counts it says it ended", async () => {
    const line = watching();
    renderAt(
      detailAt(line.id),
      page(line, [
        run({ proposals: made() }),
        run({ proposals: made({ open: 2 }) }),
        run({
          proposals: made({
            open: 1,
            started: 2,
            expired: 3,
            withdrawn: 4,
            unposted: 7,
            unposted_channel_shared: 2,
            unposted_sharing_unconfirmed: 1,
            unposted_refused: 3,
          }),
        }),
        run({ proposals: made({ started: 1, unread: 2 }) }),
        run({
          state: "failed",
          reason: "failed",
          proposals: made({ expired: 1, unposted: 1 }),
        }),
        run({ state: "open", ended_at: null, proposals: made({ open: 1 }) }),
        run({ state: "skipped", reason: "unchanged", proposals: made() }),
        run({ state: "skipped", reason: "no_sources", proposals: made() }),
        run(),
      ]),
    );
    const rows = await bodyRows(
      await screen.findByRole("table", { name: "회차 기록" }),
      9,
    );
    const lines = (row: HTMLElement) => [
      stateOf(row).dot,
      ...[...(row.querySelector("[data-slot=row-lines]")?.children ?? [])].map(
        (said) => said.textContent,
      ),
    ];
    expect(rows.map(lines)).toEqual([
      ["idle", "찾은 것 없음"],
      ["wait", "제안 2건 · 아직 아무도 시작 안 함"],
      [
        "wait",
        "제안 10건 · 열림 1 · 시작됨 2 · 만료됨 3 · 거둠 4",
        "채널에 올라가지 못한 제안 7건 · 다른 조직에 공유했거나 초대 중인 채널 2 · 채널이 다른 조직과 공유됐는지 확인하지 못함 1 · Slack이 받지 않아 다음 회차에 다시 제안할 수 있음 3",
      ],
      [
        "done",
        "제안 1건 · 시작됨 1",
        "바뀌었는지 GitHub에서 읽지 못해 다음 회차에 다시 볼 대상 2",
      ],
      [
        "failed",
        "실패",
        "회차가 실패했습니다",
        "제안 1건 · 만료됨 1",
        "채널에 올라가지 못한 제안 1건",
      ],
      ["run", "실행 중"],
      ["idle", "바뀐 게 없어 열지 않음"],
      ["idle", "볼 곳이 없어 열지 않음"],
      ["done", "완료"],
    ]);
  });

  for (const [locale, none, unposted] of [
    [
      "en",
      "Nothing found",
      "Proposals that did not go up in the channel: 3 · channel shared with another organization, or an invitation pending 1 · could not check whether another organization shares the channel 1 · Slack did not take it, can be proposed again next run 1",
    ],
    [
      "ja",
      "該当なし",
      "チャンネルに投稿できなかった提案 3件 · 他の組織と共有中、または招待中のチャンネル 1 · チャンネルが他の組織と共有されているか確認できず 1 · Slackに受け付けられず、次の回で再び提案可能 1",
    ],
  ] as const) {
    test(`${locale}: says the same in its own words`, async () => {
      const line = watching();
      renderAt(
        detailAt(line.id),
        page(line, [
          run({ proposals: made() }),
          run({
            proposals: made({
              open: 2,
              unposted: 3,
              unposted_channel_shared: 1,
              unposted_sharing_unconfirmed: 1,
              unposted_refused: 1,
            }),
          }),
        ]),
        locale,
      );
      expect(await screen.findByText(none)).toBeDefined();
      expect(screen.getByText(unposted)).toBeDefined();
    });
  }

  const month = { runs: 1214, proposals: 6, started: 4, cost_usd: "7.8" };
  for (const [what, locale, term, this_month, said] of [
    [
      "is one line of the facts, its cost named as the runs'",
      "ko",
      "이번 달",
      month,
      "회차 1,214 · 제안 6 · 시작됨 4 · 회차에 든 비용 $7.80",
    ],
    [
      "names its cost in en",
      "en",
      "This month",
      month,
      "Runs 1,214 · Proposals 6 · Started 4 · Cost of the runs $7.80",
    ],
    [
      "names its cost in ja",
      "ja",
      "今月",
      month,
      "実行 1,214 · 提案 6 · 開始済み 4 · 実行にかかった費用 $7.80",
    ],
    [
      "leaves out a cost the reader is not told",
      "ko",
      "이번 달",
      { ...month, cost_usd: null },
      "회차 1,214 · 제안 6 · 시작됨 4",
    ],
    ...(
      [
        ["ko", "이번 달", "회차 0 · 제안 0 · 시작됨 0", "담당 팀이 바뀐", "셈"],
        [
          "en",
          "This month",
          "Runs 0 · Proposals 0 · Started 0",
          "Counted from",
          "when the responsible team changed",
        ],
        [
          "ja",
          "今月",
          "実行 0 · 提案 0 · 開始済み 0",
          "担当チームが変わった",
          "から集計",
        ],
      ] as const
    ).map(
      ([locale, term, counts, before, after]) =>
        [
          `says in ${locale} from when it counts after a change of team`,
          locale,
          term,
          {
            runs: 0,
            proposals: 0,
            started: 0,
            cost_usd: null,
            team_since: "2026-12-10T00:00:00.000Z",
          },
          expect.stringMatching(
            new RegExp(`^${counts} · ${before}.+${after}$`),
          ),
        ] as const,
    ),
    [
      "has no line from a server without it",
      "ko",
      "이번 달",
      undefined,
      undefined,
    ],
  ] as const) {
    test(`the month ${what}`, async () => {
      const line = watching();
      renderAt(
        detailAt(line.id),
        {
          ...page(line),
          [`GET ${routinePath(line.id)}`]: () =>
            json(200, {
              routine: line,
              runs: [],
              next_cursor: null,
              this_month,
            }),
        },
        locale,
      );
      await screen.findByRole("heading", { level: 1 });
      const label = [...document.querySelectorAll("dl dt")].find(
        ({ textContent }) => textContent === term,
      );
      expect(label?.nextElementSibling?.textContent).toEqual(said);
    });
  }
});

describe("둘러보기가 보는 채널", () => {
  const SUPPORT = "C0SUPPORT";
  const CHANNELS = `/v1/agents/${AGENT_ID}/slack/channels`;
  const channelSource = (channel_id: string) => ({
    id: crypto.randomUUID(),
    kind: "channel" as const,
    channel_id,
  });
  const item = (id: string, name: string, over = {}) => ({
    id,
    name,
    is_private: false,
    is_member: true,
    ...over,
  });
  const watcher = (channels: string[], over: Partial<Routine> = {}) =>
    routine({
      kind: "look_around",
      sources: channels.map(channelSource),
      allowed: { ...EVERYTHING, set_channels: true },
      ...over,
    });
  const slack = (
    bindings: Record<string, unknown>[] = [BINDING],
    items = [item("C0DEPLOY", "deploys"), item(SUPPORT, "support")],
  ) => ({
    [`GET /v1/agents/${AGENT_ID}/slack-bindings`]: () =>
      json(200, { items: bindings }),
    [`GET /v1/agents/${AGENT_ID}/slack-channels`]: (request: Request) =>
      json(200, {
        items: items
          .filter(({ id }) =>
            new URL(request.url).searchParams.get("ids")?.includes(id),
          )
          .map(({ id, name }) => ({ id, name, state: "known" })),
      }),
    [`GET ${CHANNELS}`]: () =>
      json(200, { items, next_cursor: null, truncated: false, stale: false }),
    [`GET ${PROPOSALS}`]: () => json(200, { items: [], next_cursor: null }),
  });
  const factOf = (label: string) =>
    [...document.querySelectorAll("dl dt")].find(
      ({ textContent }) => textContent === label,
    )?.nextElementSibling?.textContent;

  test("a routine that watches another channel names them, and reports to the home channel, with why", async () => {
    const line = watcher([SUPPORT, "C0DEPLOY"]);
    renderAt(detailAt(line.id), { ...page(line), ...slack() });
    await waitFor(() =>
      expect(factOf("확인 대상")).toBe("Slack 채널 #support, #deploys"),
    );
    await waitFor(() =>
      expect(factOf("보고 채널")).toBe(
        "홈 채널 #deploys그 채널 사람의 수신함다른 채널을 보는 둘러보기는 홈 채널에 제안합니다",
      ),
    );
  });

  test("[보안] a routine in a channel the reader is not told of reports to a private one", async () => {
    const line = watcher([], { channel_id: null });
    renderAt(detailAt(line.id), { ...page(line), ...slack() });
    await waitFor(() =>
      expect(factOf("보고 채널")).toBe(
        "비공개 채널 맨 위, 그 채널 사람의 수신함",
      ),
    );
  });

  test("[보안] a channel the reader is not told of is a private one among the places and in the runs", async () => {
    const line = watcher([SUPPORT], {
      sources: [{ id: crypto.randomUUID(), kind: "channel", channel_id: null }],
    });
    renderAt(detailAt(line.id), {
      ...page(line, [
        run({
          channels: [
            {
              channel_id: null,
              name: null,
              is_private: true,
              state: "skipped",
              reason: "private_channel",
              posts: 0,
            },
          ],
        }),
      ]),
      ...slack(),
    });
    await waitFor(() =>
      expect(factOf("확인 대상")).toBe("Slack 채널 비공개 채널"),
    );
    await waitFor(() =>
      expect(factOf("보고 채널")).toStartWith("홈 채널 #deploys"),
    );
    await screen.findByText(/^비공개 채널 건너뜀:/);
  });

  test.each([true, false])(
    "[보안] picking says whether it watches a channel the reader is not told of: %p",
    async (withheld) => {
      const line = watcher([SUPPORT]);
      if (withheld) {
        line.sources?.push({
          id: crypto.randomUUID(),
          kind: "channel",
          channel_id: null,
        });
      }
      renderAt(detailAt(line.id), { ...page(line), ...slack() });
      const user = await setupUser();
      await user.click(await screen.findByRole("button", { name: "볼 채널" }));
      const dialog = await screen.findByRole("dialog", { name: "볼 채널" });
      await within(dialog).findByRole("checkbox", { name: /#support/ });
      expect(
        within(dialog).queryByText(/내가 볼 수 없는 곳이 있습니다/) !== null,
      ).toBe(withheld);
    },
  );

  test("[보안] a save names only what its reader picked and dropped, and what they are not told of stays, also when some were refused and more are picked", async () => {
    const HIDDEN = "C0CLOSED";
    const line = watcher([SUPPORT]);
    let stored = [SUPPORT, HIDDEN];
    const now = (): Routine => ({
      ...line,
      sources: stored.map((id) => ({
        id: crypto.randomUUID(),
        kind: "channel",
        channel_id: id === HIDDEN ? null : id,
      })),
    });
    const { api } = renderAt(detailAt(line.id), {
      ...page(now()),
      ...slack(
        [BINDING],
        [
          item(SUPPORT, "support"),
          item("C0PRODUCT", "product"),
          item("C0SHARED", "shared"),
          item("C0SALES", "sales"),
        ],
      ),
      [`GET ${routinePath(line.id)}`]: () => detailOf(now()),
      [`PUT ${routinePath(line.id)}/channels`]: async (request) => {
        const { add_channel_ids: add, remove_channel_ids: remove } =
          (await request.json()) as Record<string, string[]>;
        const refused = (add ?? []).filter((id): boolean => id === "C0SHARED");
        stored = [
          ...stored.filter((id) => !remove?.includes(id)),
          ...(add ?? []).filter((id) => !refused.includes(id)),
        ];
        return json(200, {
          routine: now(),
          receipt_id: null,
          refused: refused.map((channel_id) => ({
            channel_id,
            reason: "external_shared",
          })),
        });
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "볼 채널" }));
    const dialog = await screen.findByRole("dialog", { name: "볼 채널" });
    const tick = async (name: RegExp) =>
      user.click(await within(dialog).findByRole("checkbox", { name }));
    const save = () =>
      user.click(within(dialog).getByRole("button", { name: "저장" }));
    const stays = () => within(dialog).getByText(/저장해도 그대로 남습니다/);
    stays();
    expect(within(dialog).queryByText(/비공개 채널|C0CLOSED/)).toBeNull();
    await tick(/#product/);
    await tick(/#shared/);
    await save();
    await within(dialog).findByText(/#shared 채널은 넣지 못했습니다/);
    stays();
    await tick(/#sales/);
    await tick(/#support/);
    await save();
    await screen.findByText("볼 채널을 저장했습니다.");
    expect(
      api.calls
        .filter(({ path }) => path === `${routinePath(line.id)}/channels`)
        .map(({ body }) => body),
    ).toEqual([
      {
        add_channel_ids: ["C0PRODUCT", "C0SHARED"],
        remove_channel_ids: [],
      },
      { add_channel_ids: ["C0SALES"], remove_channel_ids: [SUPPORT] },
    ]);
    expect(stored).toEqual([HIDDEN, "C0PRODUCT", "C0SALES"]);
    await waitFor(() =>
      expect(factOf("확인 대상")).toBe(
        "Slack 채널 비공개 채널, #product, #sales",
      ),
    );
  });

  test("with no home channel it says so", async () => {
    const line = watcher([SUPPORT]);
    renderAt(detailAt(line.id), {
      ...page(line),
      ...slack([{ ...BINDING, home: false }]),
    });
    await waitFor(() => expect(factOf("보고 채널")).toBe("홈 채널이 없음"));
  });

  test("one that watches its own channel alone reports there", async () => {
    const own = watcher(["C0DEPLOY"]);
    renderAt(detailAt(own.id), { ...page(own), ...slack() });
    await waitFor(() =>
      expect(factOf("보고 채널")).toBe("#deploys 맨 위, 그 채널 사람의 수신함"),
    );
  });

  test.each([
    ["ko", "보고 채널", "Slack 채널 맨 위, 그 채널 사람의 수신함", "회차 기록"],
    [
      "en",
      "Report channel",
      "The top of Slack channel, the inbox of that channel's people",
      "Runs",
    ],
    [
      "ja",
      "報告チャンネル",
      "Slackチャンネル の先頭、そのチャンネルの人の受信トレイ",
      "実行記録",
    ],
  ] as const)(
    "a reader not told the channel's name is told a Slack channel and the inbox, with no id; the runs carry their whole number (%s)",
    async (locale, label, where, title) => {
      const own = watcher(["C0DEPLOY"]);
      renderAt(
        detailAt(own.id),
        {
          ...page(own, [run()]),
          ...memberRoutes,
          [`GET /v1/agents/${AGENT_ID}/slack-bindings`]: () =>
            json(200, { items: [] }),
          [`GET ${PROPOSALS}`]: () =>
            json(200, { items: [], next_cursor: null }),
          [`GET ${routinePath(own.id)}`]: () =>
            json(200, {
              routine: own,
              runs: [run()],
              runs_total: 1214,
              next_cursor: "more",
            }),
        },
        locale,
      );
      await screen.findByRole("table", { name: title });
      const heading = screen.getByRole("heading", { name: title });
      expect(
        heading.closest("section")?.querySelector("[data-slot=item-count]")
          ?.textContent,
      ).toBe("1,214");
      expect(factOf(label)).toBe(where);
    },
  );

  test("picking: only a public channel the agent is on in can be ticked, the others say why; joining is said before saving, and what was changed is saved", async () => {
    const line = watcher([SUPPORT]);
    const off = { ...BINDING, id: crypto.randomUUID(), home: false };
    const PUT = `/v1/routines/${line.id}/channels`;
    const saving = Promise.withResolvers<void>();
    const { api } = renderAt(detailAt(line.id), {
      ...page(line),
      ...slack(
        [BINDING, { ...off, external_surface_id: "C0CHAT", mode: "off" }],
        [
          item(SUPPORT, "support"),
          item("C0PRODUCT", "product", { is_member: false }),
          item("C0PARTNER", "partner", { external_shared: true }),
          item("C0CHAT", "chat"),
          item("G0SECRET", "secret", { is_private: true }),
        ],
      ),
      [`PUT ${PUT}`]: async () => {
        await saving.promise;
        return json(200, { routine: line, receipt_id: null, refused: [] });
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "볼 채널" }));
    const dialog = await screen.findByRole("dialog", { name: "볼 채널" });
    const box = (name: RegExp) =>
      within(dialog).findByRole("checkbox", { name });
    expect((await box(/#support/)).getAttribute("aria-checked")).toBe("true");
    for (const [name, why] of [
      [/#partner/, "다른 회사와 공유되어 고를 수 없음"],
      [/#chat/, "에이전트를 꺼 두어 고를 수 없음"],
    ] as const) {
      const blocked = (await box(name)) as HTMLButtonElement;
      expect(blocked.disabled).toBe(true);
      expect(dialog.textContent).toContain(why);
    }
    // A private channel is not offered at all.
    expect(dialog.textContent).not.toContain("secret");
    expect(dialog.textContent).not.toContain("G0SECRET");
    const joins = "고르면 에이전트가 이 채널에 들어가고, 부를 때만 답합니다.";
    expect(dialog.textContent).toContain("고르면 들어감");
    expect(dialog.textContent).not.toContain(joins);
    await user.click(await box(/#product/));
    expect(dialog.textContent).toContain(joins);
    expect(dialog.textContent).toContain(
      "다른 채널을 고르면 제안은 홈 채널 Slack 채널에 올라갑니다.",
    );
    expect(dialog.textContent).not.toContain("이전 검색 결과");
    expect(api.calls.some((call) => call.path === PUT)).toBe(false);
    const save = within(dialog).getByRole("button", { name: "저장" });
    expect(save.getAttribute("aria-disabled")).toBeNull();
    await user.click(save);
    await waitFor(() =>
      expect(save.getAttribute("aria-disabled")).toBe("true"),
    );
    saving.resolve();
    expect(await screen.findByText("볼 채널을 저장했습니다.")).toBeDefined();
    expect(api.calls.find((call) => call.path === PUT)?.body).toEqual({
      add_channel_ids: ["C0PRODUCT"],
      remove_channel_ids: [],
    });
    expect(screen.queryByRole("dialog") === null).toBe(true);
  });

  test("a channel the server did not take is named with why, unticked, the dialog kept open", async () => {
    const line = watcher([]);
    renderAt(detailAt(line.id), {
      ...page(line),
      ...slack(undefined, [item(SUPPORT, "support", { is_member: false })]),
      [`PUT /v1/routines/${line.id}/channels`]: () =>
        json(200, {
          routine: line,
          receipt_id: null,
          refused: [{ channel_id: SUPPORT, reason: "not_in_channel" }],
        }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "볼 채널" }));
    const dialog = await screen.findByRole("dialog");
    const box = await within(dialog).findByRole("checkbox", {
      name: /#support/,
    });
    await user.click(box);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "#support 채널은 넣지 못했습니다: 에이전트가 채널에 들어가지 못함",
    );
    expect(box.getAttribute("aria-checked")).toBe("false");
  });

  test("a search lists what it finds alone; one ticked before it stays ticked and named, one unticked is not saved, and cancelling closes", async () => {
    const line = watcher([SUPPORT]);
    const all = [item(SUPPORT, "support"), item("C0PRODUCT", "product")];
    const PUT = `/v1/routines/${line.id}/channels`;
    const { api } = renderAt(detailAt(line.id), {
      ...page(line),
      ...slack([{ ...BINDING, home: false }]),
      [`GET ${CHANNELS}`]: (request: Request) => {
        const q = new URL(request.url).searchParams.get("q") ?? "";
        return json(200, {
          items: q === "" ? [] : all.filter(({ name }) => name.includes(q)),
          next_cursor: null,
          truncated: false,
          stale: q === "zzz",
        });
      },
      [`PUT ${PUT}`]: () =>
        json(200, { routine: line, receipt_id: null, refused: [] }),
    });
    const user = await setupUser();
    const edit = await screen.findByRole("button", { name: "볼 채널" });
    await user.click(edit);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("아직 홈 채널이 없습니다.");
    const names = () =>
      within(dialog)
        .queryAllByRole("checkbox")
        .map((box) => (box as HTMLButtonElement).labels?.[0]?.textContent);
    const listing = () =>
      dialog.querySelector("[aria-busy]")?.getAttribute("aria-busy");
    await waitFor(() => expect(names()).toEqual(["#support"]));
    await waitFor(() => expect(listing()).toBe("false"));
    const search = within(dialog).getByRole("textbox");
    await user.type(search, "prod");
    expect(listing()).toBe("true");
    await waitFor(() => expect(names()).toEqual(["#product"]));
    expect(dialog.textContent).not.toContain("찾은 채널이 없습니다");
    await user.click(within(dialog).getByRole("checkbox"));
    await user.clear(search);
    await user.type(search, "zzz");
    await waitFor(() =>
      expect(dialog.textContent).toContain("찾은 채널이 없습니다"),
    );
    expect(dialog.textContent).toContain("이전 검색 결과");
    await user.clear(search);
    await waitFor(() => expect(names()).toEqual(["#support", "#product"]));
    await user.click(
      within(dialog).getByRole("checkbox", { name: /#support/ }),
    );
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await screen.findByText("볼 채널을 저장했습니다.");
    expect(api.calls.find((call) => call.path === PUT)?.body).toEqual({
      add_channel_ids: ["C0PRODUCT"],
      remove_channel_ids: [SUPPORT],
    });
    await user.click(edit);
    await user.click(await screen.findByRole("button", { name: "취소" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
  });

  test("whoever may not change them is offered no editing, and still told where it reports", async () => {
    const line = watcher([SUPPORT], { allowed: EVERYTHING });
    renderAt(detailAt(line.id), {
      ...page(line),
      ...slack(
        [{ ...BINDING, external_surface_id: "C0HOME" }],
        [item(SUPPORT, "support"), item("C0HOME", "home")],
      ),
    });
    expect(await screen.findByRole("button", { name: "멈춤" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "볼 채널" }) === null).toBe(
      true,
    );
    await waitFor(() =>
      expect(factOf("보고 채널")).toStartWith("홈 채널 #home"),
    );
  });

  test("the agent's channels are not asked for where nothing of them is shown", async () => {
    const line = watcher(["C0DEPLOY"], { allowed: EVERYTHING });
    const { api } = renderAt(detailAt(line.id), { ...page(line), ...slack() });
    await waitFor(() =>
      expect(factOf("확인 대상")).toBe("Slack 채널 #deploys"),
    );
    expect(api.calls.map((call) => call.path)).not.toContain(
      `/v1/agents/${AGENT_ID}/slack-bindings`,
    );
  });

  test("a run says which channels it did not read and why, and that none of what it proposed went up", async () => {
    const line = watcher([SUPPORT]);
    const channel = (over: Record<string, unknown>) => ({
      channel_id: SUPPORT,
      name: "support",
      state: "skipped" as const,
      reason: null,
      posts: 0,
      ...over,
    });
    renderAt(detailAt(line.id), {
      ...page(line, [
        run({
          proposals: made({ withdrawn: 1, unposted: 1 }),
          channels: [
            channel({ state: "read", posts: 12 }),
            channel({
              channel_id: "C0PARTNER",
              name: "partner",
              reason: "external_shared",
            }),
            channel({
              channel_id: "C0GONE",
              name: null,
              reason: "not_in_channel",
            }),
            channel({
              channel_id: "C0CLOSED",
              name: null,
              is_private: true,
              reason: "private_channel",
            }),
          ] as NonNullable<Run["channels"]>,
        }),
      ]),
      ...slack(),
    });
    const [row] = await bodyRows(
      await screen.findByRole("table", { name: "회차 기록" }),
      1,
    );
    expect(
      [...(row?.querySelector("[data-slot=row-lines]")?.children ?? [])].map(
        (said) => said.textContent,
      ),
    ).toEqual([
      "제안 1건 · 올리지 못함",
      "#partner 건너뜀: 다른 회사와 공유된 채널",
      "C0GONE 건너뜀: 에이전트가 채널에 들어가 있지 않음",
      "비공개 채널 건너뜀: 비공개 채널이거나 에이전트에게 보이지 않음",
    ]);
  });

  test("a run says which other places it did not read and why, and nothing for a reason or a place it does not know", async () => {
    const issues = crypto.randomUUID();
    const past = crypto.randomUUID();
    const look = routine({
      kind: "look_around",
      sources: [
        { id: issues, kind: "issues", repository_id: "werft" },
        { id: past, kind: "past_tasks" },
      ],
    });
    renderAt(
      detailAt(look.id),
      page(look, [
        run({
          proposals: made({}),
          unread_places: [
            { source_id: issues, reason: "refused" },
            { source_id: past, reason: "not_yet" },
            { source_id: issues, reason: "from_a_later_release" },
            { source_id: crypto.randomUUID(), reason: "failed" },
            { source_id: past },
          ],
        }),
      ]),
    );
    const [row] = await bodyRows(
      await screen.findByRole("table", { name: "회차 기록" }),
      1,
    );
    expect(
      [...(row?.querySelector("[data-slot=row-lines]")?.children ?? [])]
        .slice(1)
        .map((said) => said.textContent),
    ).toEqual([
      "보지 못함 · werft의 이슈와 PR: GitHub이 읽기를 거절함",
      "보지 못함 · 이 에이전트의 지난 작업: 아직 볼 수 없음",
      "보지 못함 · 이 에이전트의 지난 작업",
    ]);
  });

  test.each(["on", "paused"] as const)(
    "a manager out of its private channel, the routine %s: what they may not do is off and says why without its name; the stop and the delete stay",
    async (state) => {
      const line = watcher(["C0CLOSED"], {
        channel_id: "C0CLOSED",
        state,
        paused_reason: state === "paused" ? "person" : null,
        allowed: {
          pause: true,
          delete: true,
          resume: false,
          edit: false,
          save_instructions: false,
          set_channels: false,
          outside_channel: ["resume", "edit", "set_channels"],
        },
      });
      const { api } = renderAt(detailAt(line.id), {
        ...page(line),
        ...slack(),
        [`GET /v1/agents/${AGENT_ID}/slack-channels`]: () =>
          json(200, {
            items: [{ id: "C0CLOSED", name: "unknown", state: "unknown" }],
          }),
      });
      const user = await setupUser();
      const why =
        "비공개 채널의 루틴은 그 채널에 있는 사람만 고치거나, 볼 채널을 바꾸거나, 실행하거나, 다시 켤 수 있습니다. 채널에 있는지 확인되지 않아, 지금은 멈추거나 삭제만 할 수 있습니다.";
      const reasonOf = (element: HTMLElement) =>
        document.getElementById(element.getAttribute("aria-describedby") ?? "")
          ?.textContent;
      await screen.findByText(why);
      const off = ["고치기", "볼 채널"];
      if (state === "paused") off.push("다시 켜기");
      for (const name of off) {
        const button = screen.getByRole("button", { name });
        expect(button.getAttribute("aria-disabled")).toBe("true");
        expect(reasonOf(button)).toBe(why);
        await user.click(button);
      }
      await user.click(
        screen.getByRole("button", { name: `${line.name} 메뉴` }),
      );
      const run = await screen.findByRole("menuitem", { name: "지금 실행" });
      expect(run.getAttribute("aria-disabled")).toBe("true");
      expect(reasonOf(run)).toBe(why);
      await user.click(run);
      expect(screen.queryByRole("dialog") === null).toBe(true);
      expect(api.calls.filter(({ method }) => method !== "GET")).toEqual([]);
      await user.keyboard("{Escape}");
      expect(!!screen.queryByRole("button", { name: "멈춤" })).toBe(
        state === "on",
      );
      expect(
        screen
          .getByRole("button", { name: "이 루틴 삭제" })
          .getAttribute("aria-disabled"),
      ).toBeNull();
    },
  );

  test.each([
    [
      "a run is open",
      {},
      [run({ state: "open", ended_at: null })],
      "앞 회차가 아직 열려 있습니다. 끝나면 실행할 수 있습니다.",
    ],
    [
      "the budget is 0",
      { awaitingBudget: () => ({ owners: [], more_owners: 0 }) },
      [],
      "에이전트의 월 예산이 0입니다. 예산을 정하면 실행할 수 있습니다.",
    ],
  ] as const)(
    "while %s, running now says why before the press",
    async (_, agent, runs, why) => {
      const line = routine();
      const { api } = renderAt(detailAt(line.id), {
        ...page(line, [...runs]),
        ...agentServer(agent).routes,
      });
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", { name: `${line.name} 메뉴` }),
      );
      const now = await screen.findByRole("menuitem", { name: "지금 실행" });
      expect(now.getAttribute("aria-disabled")).toBe("true");
      expect(now.textContent).toContain(why);
      await user.click(now);
      expect(api.calls.filter(({ method }) => method !== "GET")).toEqual([]);
    },
  );

  test("a private channel it watches already is named as one, and can be taken out though it cannot be picked", async () => {
    const line = watcher(["C0CLOSED"], { channel_id: "C0HOME" });
    const items = [item("C0CLOSED", "kept-secret", { is_private: true })];
    const PUT = `/v1/routines/${line.id}/channels`;
    const { api } = renderAt(detailAt(line.id), {
      ...page(line),
      ...slack([{ ...BINDING, external_surface_id: "C0HOME" }], items),
      [`GET /v1/agents/${AGENT_ID}/slack-channels`]: () =>
        json(200, {
          items: ["C0CLOSED", "C0HOME"].map((id) => ({
            id,
            name: "unknown",
            state: "unknown",
          })),
        }),
      [`PUT ${PUT}`]: () =>
        json(200, { routine: line, receipt_id: null, refused: [] }),
    });
    await waitFor(() =>
      expect(factOf("확인 대상")).toBe("Slack 채널 비공개 채널"),
    );
    expect(factOf("보고 채널")).toStartWith("홈 채널 비공개 채널");
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "볼 채널" }));
    const dialog = await screen.findByRole("dialog", { name: "볼 채널" });
    const box = await within(dialog).findByRole("checkbox", {
      name: /비공개 채널/,
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain("비공개 채널이라 고를 수 없음"),
    );
    expect(dialog.textContent).not.toContain("kept-secret");
    await user.click(box);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await screen.findByText("볼 채널을 저장했습니다.");
    expect(api.calls.find((call) => call.path === PUT)?.body).toEqual({
      add_channel_ids: [],
      remove_channel_ids: ["C0CLOSED"],
    });
  });
});

describe("둘러보기의 열린 제안", () => {
  const proposal = (over: Record<string, unknown> = {}) => ({
    id: crypto.randomUUID(),
    agent_id: AGENT_ID,
    agent_name: "결제 담당",
    routine: null,
    opened_at: "2026-12-17T02:02:00.000Z",
    expires_at: "2026-12-18T02:02:00.000Z",
    title: "패키지 둘에 보안 경고가 떴습니다",
    goal: "패키지 둘에 보안 경고가 떴습니다\n둘 다 올려 봅니다.",
    done_when: "테스트가 통과한다",
    words: null,
    reason: null,
    repository_reads: null,
    slack_thread: null,
    withheld: false,
    ...over,
  });
  const listing = (items: unknown[], next_cursor: string | null = null) =>
    json(200, { items, next_cursor });
  /** What the server answers each of the two questions. */
  const opens = (open: () => unknown[], unposted: unknown[] = []) => ({
    [`GET ${PROPOSALS}`]: (request: Request) =>
      listing(
        new URL(request.url).searchParams.get("unposted") === "true"
          ? unposted
          : open(),
      ),
  });
  const both = (open: unknown[], unposted: unknown[]) =>
    opens(() => open, unposted);
  const section = async () =>
    (await screen.findByRole("region", {
      name: "대기 중인 제안",
    })) as HTMLElement;
  const rowOf = async (text: string) =>
    (await within(await section()).findByText(text)).closest(
      "li",
    ) as HTMLElement;

  test("lists this routine's alone, oldest first, each with its words and times, and reads once more soon", async () => {
    const line = watching();
    const { api, services } = renderAt(detailAt(line.id), {
      ...page(line),
      ...opens(() => [proposal()]),
    });
    const list = await section();
    expect(list.querySelector("[data-slot=item-count]")?.textContent).toBe("1");
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("패키지 둘에 보안 경고가 떴습니다");
    expect(rows[0]?.textContent).toContain("둘 다 올려 봅니다.");
    expect(rows[0]?.textContent).toContain("끝났다고 볼 때: 테스트가 통과한다");
    expect(
      [...(rows[0]?.querySelectorAll("time") ?? [])].map((time) =>
        time.getAttribute("datetime"),
      ),
    ).toEqual(["2026-12-17T02:02:00.000Z", "2026-12-18T02:02:00.000Z"]);
    expect(
      within(rows[0] as HTMLElement)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["넘기기", "시작"]);
    // The open ones, and those that never went up.
    expect(pacesOf(services.queryClient, "agent-task-proposals")).toEqual([
      READ_ONCE_MORE_MS,
      READ_ONCE_MORE_MS,
    ]);
    expect(
      api.calls
        .filter((call) => call.path === PROPOSALS && ofRoutine(call.search))
        .map((call) => call.search),
    ).toEqual([
      `?routine_id=${line.id}`,
      `?routine_id=${line.id}&unposted=true`,
    ]);
    expect(
      screen.queryByRole("region", { name: "게시 실패한 제안" }) === null,
    ).toBe(true);
  });

  const LOOKED = [
    { channel_id: "C0SUPPORT", name: "support" },
    { channel_id: "C0GONE", name: null },
    { channel_id: "C0CLOSED", name: null, is_private: true },
  ];

  test("one from other channels says where its run looked", async () => {
    const line = watching();
    renderAt(detailAt(line.id), {
      ...page(line),
      ...both([proposal({ looked_at: LOOKED })], []),
    });
    expect(
      (await rowOf("패키지 둘에 보안 경고가 떴습니다")).textContent,
    ).toContain("본 곳: #support, C0GONE, 비공개 채널 (지난 하루)");
  });

  for (const [reason, why, homeLink] of [
    [
      "no_home",
      "홈 채널이 없어 Slack에 올리지 못했습니다. 홈 채널을 정하면 다음 실행부터 올립니다.",
      true,
    ],
    [
      "home_off",
      "홈 채널에서 에이전트를 꺼 두어 Slack에 올리지 못했습니다. 켜면 다음 실행부터 올립니다.",
      true,
    ],
    [
      "home_archived",
      "홈 채널이 Slack에서 보관되어 올리지 못했습니다. 홈 채널을 새로 고르면 다음 실행부터 올립니다.",
      true,
    ],
    [
      "home_outsiders",
      "홈 채널에 게스트나 다른 회사 사람이 있어 Slack에 올리지 않았습니다. 다른 채널에서 본 내용이 들어 있습니다.",
      true,
    ],
    [
      "home_unconfirmed",
      "홈 채널에 게스트나 다른 회사 사람이 있는지 확인하지 못해 Slack에 올리지 않았습니다. 다른 채널에서 본 내용이 들어 있습니다.",
      true,
    ],
    [
      "unposted",
      "Slack에 올리지 못했습니다. 다음 실행에서 다시 제안할 수 있습니다.",
      false,
    ],
  ] as const) {
    test(`one that never went up shows what it says and why, with no [시작]: ${reason}`, async () => {
      const line = watching();
      renderAt(detailAt(line.id), {
        ...page(line),
        ...both([], [proposal({ looked_at: LOOKED, unposted_reason: reason })]),
      });
      const list = await screen.findByRole("region", {
        name: "게시 실패한 제안",
      });
      expect(list.textContent).toMatch(/^게시 실패한 제안\s*1/);
      expect(list.textContent).toContain("둘 다 올려 봅니다.");
      expect(list.textContent).toContain("본 곳: #support");
      expect(list.textContent).toContain(why);
      expect(within(list).queryAllByRole("button")).toEqual([]);
      const links = within(list).queryAllByRole("link");
      expect(links.map((link) => link.getAttribute("href"))).toEqual(
        homeLink ? [`/agents/${AGENT_ID}?tab=slack#slack-channels`] : [],
      );
      expect(
        screen.queryByRole("region", { name: "대기 중인 제안" }) === null,
      ).toBe(true);
    });
  }

  for (const [what, line, asks] of [
    ["with none open there is no such section", watching(), true],
    ["a task routine has none and does not ask", routine(), false],
  ] as const) {
    test(what, async () => {
      const { api } = renderAt(detailAt(line.id), {
        ...page(line),
        [`GET ${PROPOSALS}`]: () => listing([]),
      });
      expect(await screen.findByText("아직 회차가 없습니다")).toBeDefined();
      await waitFor(() =>
        expect(
          api.calls.some(
            (call) => call.path === PROPOSALS && ofRoutine(call.search),
          ),
        ).toBe(asks),
      );
      expect(
        screen.queryByRole("region", { name: "대기 중인 제안" }),
      ).toBeNull();
    });
  }

  test("a list that cannot be read says so and is read again on asking", async () => {
    const line = watching();
    let reads = 0;
    renderAt(detailAt(line.id), {
      ...page(line),
      [`GET ${PROPOSALS}`]: (request: Request) => {
        if (!ofRoutine(request.url)) return listing([]);
        reads += 1;
        return reads === 1
          ? apiError(500, "INTERNAL", "boom", true)
          : listing([proposal()]);
      },
    });
    const user = await setupUser();
    await user.click(
      await within(await section()).findByRole("button", {
        name: "다시 시도",
      }),
    );
    expect(await rowOf("패키지 둘에 보안 경고가 떴습니다")).toBeDefined();
  });

  test("[더 보기] reads the next page; the count says there are more until then, and a failed read keeps the rows and is tried again on asking", async () => {
    const line = watching();
    let failed = false;
    renderAt(detailAt(line.id), {
      ...page(line),
      [`GET ${PROPOSALS}`]: (request: Request) => {
        if (new URL(request.url).searchParams.get("cursor") !== "page-2")
          return listing([proposal({ title: "첫째", goal: "첫째" })], "page-2");
        if (!failed) {
          failed = true;
          return apiError(500, "INTERNAL", "boom", true);
        }
        return listing([
          proposal({
            title: "둘째",
            goal: "둘째",
            opened_at: "2026-12-17T04:00:00.000Z",
          }),
        ]);
      },
    });
    const list = await section();
    const count = () =>
      list.querySelector("[data-slot=item-count]")?.textContent;
    expect(count()).toBe("1+");
    const user = await setupUser();
    await user.click(within(list).getByRole("button", { name: "더 보기" }));
    const alert = await within(list).findByRole("alert");
    await rowOf("첫째");
    await user.click(within(alert).getByRole("button", { name: "다시 시도" }));
    await rowOf("둘째");
    expect(count()).toBe("2");
    expect(within(list).queryByRole("alert")).toBeNull();
    expect(within(list).queryByRole("button", { name: "더 보기" })).toBeNull();
  });

  test("[시작] pressed again after a failure starts it, reads the list and the runs again, and what it came to stays once, though it has left the list", async () => {
    const line = watching();
    const item = proposal();
    const START = `/v1/agents/${AGENT_ID}/task-proposals/${item.id}/start`;
    let started = false;
    let presses = 0;
    const { api } = renderAt(detailAt(line.id), {
      ...page(line),
      [`GET ${routinePath(line.id)}`]: () =>
        detailOf(line, [
          run({ proposals: made(started ? { started: 1 } : { open: 1 }) }),
        ]),
      ...opens(() => (started ? [] : [item])),
      [`POST ${START}`]: () => {
        presses += 1;
        if (presses === 1) return apiError(500, "INTERNAL", "boom", true);
        started = true;
        return json(200, { result: "started", reason: null });
      },
    });
    const row = await rowOf("패키지 둘에 보안 경고가 떴습니다");
    const user = await setupUser();
    await user.click(within(row).getByRole("button", { name: "시작" }));
    await screen.findByRole("alert");
    await user.click(within(row).getByRole("button", { name: "시작" }));
    expect(await screen.findByText("제안 1건 · 시작됨 1")).toBeDefined();
    const kept = await rowOf("패키지 둘에 보안 경고가 떴습니다");
    // Both stay where they stood, with nothing left to press.
    expect(
      within(kept)
        .getAllByRole("button")
        .map((button) => [
          button.textContent,
          button.getAttribute("aria-disabled"),
        ]),
    ).toEqual([
      ["넘기기", "true"],
      ["시작", "true"],
    ]);
    expect(within(kept).getByRole("status").textContent).toBe(
      "작업을 시작했습니다.",
    );
    expect(
      (await section()).querySelector("[data-slot=item-count]"),
    ).toBeNull();
    expect(api.calls.filter((call) => call.path === START)).toHaveLength(2);
  });

  test("[시작] refused because the conversation is withheld says only its viewers may start it", async () => {
    const line = watching();
    const item = proposal();
    renderAt(detailAt(line.id), {
      ...page(line),
      ...opens(() => [item]),
      [`POST /v1/agents/${AGENT_ID}/task-proposals/${item.id}/start`]: () =>
        apiError(403, "FORBIDDEN", "forbidden", false, {
          reason_code: "conversation_withheld",
        }),
    });
    const row = await rowOf("패키지 둘에 보안 경고가 떴습니다");
    const user = await setupUser();
    await user.click(within(row).getByRole("button", { name: "시작" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "이 대화를 볼 수 있는 사람만 시작할 수 있습니다.",
    );
  });

  test("[넘기기] waits for its answer, then takes that one off the list; refused, it stays and says so", async () => {
    const line = watching();
    const gone = proposal({ title: "넘길 것", goal: "넘길 것" });
    const kept = proposal({ title: "남을 것", goal: "남을 것" });
    const answer = Promise.withResolvers<void>();
    let skipped = false;
    renderAt(detailAt(line.id), {
      ...page(line),
      ...opens(() => (skipped ? [kept] : [gone, kept])),
      [`POST ${PROPOSALS}/${gone.id}/skip`]: async () => {
        await answer.promise;
        skipped = true;
        return new Response(null, { status: 204 });
      },
      [`POST ${PROPOSALS}/${kept.id}/skip`]: () =>
        apiError(500, "INTERNAL", "boom", true),
    });
    const user = await setupUser();
    const skip = within(await rowOf("넘길 것")).getByRole("button", {
      name: "넘기기",
    });
    await user.click(skip);
    await waitFor(() =>
      expect(skip.getAttribute("aria-disabled")).toBe("true"),
    );
    answer.resolve();
    await waitFor(() =>
      expect(screen.queryByText("넘길 것") === null).toBe(true),
    );
    const row = await rowOf("남을 것");
    await user.click(within(row).getByRole("button", { name: "넘기기" }));
    expect(await screen.findByRole("alert")).toBeDefined();
    expect(screen.getByText("남을 것")).toBeDefined();
  });
});

describe("speaks other languages", () => {
  for (const [locale, crumb, pause] of [
    ["en", "Routines", "Pause"],
    ["ja", "ルーティン", "停止"],
  ] as const) {
    test(locale, async () => {
      const line = routine();
      renderAt(detailAt(line.id), page(line), locale);
      expect(await screen.findByRole("link", { name: crumb })).toBeDefined();
      expect(screen.getByRole("button", { name: pause })).toBeDefined();
    });
  }
});
