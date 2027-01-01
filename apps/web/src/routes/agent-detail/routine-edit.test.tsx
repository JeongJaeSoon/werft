import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { agentServer } from "../../test-support/fake-agents.ts";
import { apiError, json } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";
import {
  detailAt,
  detailOf,
  EVERYTHING,
  managerRoutes,
  NOTHING,
  type Routine,
  type Run,
  routine,
  routinePath,
  run,
} from "./routine-fixtures.ts";

const { renderAt, screen, waitFor, within } = await appHarness();

/** The routine's page over a server that keeps `state.line` and `state.runs`. */
function pageOver(state: { line: Routine; runs?: Run[] }) {
  return {
    ...agentServer().routes,
    ...managerRoutes,
    [`GET ${routinePath(state.line.id)}`]: () =>
      detailOf(state.line, state.runs ?? []),
  };
}

const changed = () =>
  apiError(409, "REVISION_CONFLICT", "changed", false, {
    reason_code: "routine_changed",
  });

describe("루틴 고치기", () => {
  // One schedule below runs once on 2027-01-05, which has to be ahead.
  beforeEach(() => setSystemTime(new Date("2026-12-20T09:00:00.000Z")));
  afterEach(() => setSystemTime());

  test.each([
    ["task", { kind: "task" }],
    ["look_around", { kind: "look_around", sources: [] }],
  ] as const)(
    "a %s routine opens with what it says now and no channel or token field; saving sends what was changed and the rest as it was",
    async (_kind, over) => {
      const user = await setupUser();
      const state = {
        line: routine({ ...over, sources: over.kind === "task" ? null : [] }),
      };
      const { api } = renderAt(detailAt(state.line.id), {
        ...pageOver(state),
        [`PUT ${routinePath(state.line.id)}`]: () => {
          state.line = { ...state.line, name: "새 이름", revision: 4 };
          return json(200, {
            routine: state.line,
            receipt_id: crypto.randomUUID(),
          });
        },
      });
      const edit = await screen.findByRole("button", { name: "고치기" });
      await user.click(edit);
      const form = within(
        await screen.findByRole("dialog", { name: "루틴 고치기" }),
      );
      const says = (label: string) =>
        (form.getByLabelText(label) as HTMLInputElement).value;
      expect(["이름", "작업 내용", "반복", "시각", "시간대"].map(says)).toEqual(
        [
          "어제 실패한 배포",
          "어제 실패한 배포와 맡은 사람을 정리해 줘.",
          "weekdays",
          "09:00",
          "Asia/Seoul",
        ],
      );
      expect(form.queryByLabelText("채널")).toBeNull();
      expect(form.queryByLabelText("회차당 최대 토큰")).toBeNull();
      await user.clear(form.getByLabelText("이름"));
      await user.type(form.getByLabelText("이름"), "새 이름");
      await user.selectOptions(form.getByLabelText("시간대"), "Asia/Tokyo");
      await user.click(form.getByRole("button", { name: "저장" }));
      expect(await screen.findByText("저장했습니다.")).toBeDefined();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        screen.getByRole("heading", { level: 1, name: "새 이름" }),
      ).toBeDefined();
      await waitFor(() => expect(document.activeElement === edit).toBe(true));
      expect(
        api.calls.filter((c) => c.method === "PUT").map((c) => c.body),
      ).toEqual([
        {
          name: "새 이름",
          instructions: "어제 실패한 배포와 맡은 사람을 정리해 줘.",
          schedule: { kind: "weekdays", time: "09:00" },
          time_zone: "Asia/Tokyo",
          revision: 3,
        },
      ]);
    },
  );

  test.each<Routine["schedule"]>([
    { kind: "once", date: "2027-01-05", time: "10:30" },
    { kind: "daily", time: "10:30" },
    { kind: "weekdays", time: "10:30" },
    { kind: "weekly", days: [2, 4], time: "10:30" },
    { kind: "monthly", day: 15, time: "10:30" },
    { kind: "every_hours", hours: 8, date: "2026-12-20", time: "10:30" },
  ])("saving without a change keeps the schedule: %j", async (schedule) => {
    const user = await setupUser();
    const state = { line: routine({ schedule }) };
    const { api } = renderAt(detailAt(state.line.id), {
      ...pageOver(state),
      [`PUT ${routinePath(state.line.id)}`]: () =>
        json(200, { routine: state.line, receipt_id: crypto.randomUUID() }),
    });
    await user.click(await screen.findByRole("button", { name: "고치기" }));
    await user.click(await screen.findByRole("button", { name: "저장" }));
    expect(await screen.findByText("저장했습니다.")).toBeDefined();
    expect(api.calls.find((c) => c.method === "PUT")?.body).toMatchObject({
      schedule,
    });
  });

  test("a save refused because someone else saved first keeps what was typed and shows what is saved now; saving again goes over that", async () => {
    const user = await setupUser();
    const state = { line: routine() };
    const { api } = renderAt(detailAt(state.line.id), {
      ...pageOver(state),
      [`PUT ${routinePath(state.line.id)}`]: async (request) => {
        const sent = (await request.json()) as { revision: number };
        if (sent.revision !== state.line.revision) return changed();
        return json(200, {
          routine: state.line,
          receipt_id: crypto.randomUUID(),
        });
      },
    });
    await user.click(await screen.findByRole("button", { name: "고치기" }));
    const dialog = await screen.findByRole("dialog");
    const task = within(dialog).getByLabelText(
      "작업 내용",
    ) as HTMLTextAreaElement;
    await user.clear(task);
    await user.type(task, "내가 쓴 글");
    state.line = {
      ...state.line,
      instructions: "다른 사람이 쓴 글",
      revision: 4,
    };
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(
      await screen.findByText(/^그 사이 루틴이 바뀌어 저장하지 않았습니다\./),
    ).toBeDefined();
    expect(within(dialog).getByText(/다른 사람이 쓴 글/).textContent).toBe(
      "어제 실패한 배포\n평일 09:00 (Asia/Seoul)\n다른 사람이 쓴 글",
    );
    expect(task.value).toBe("내가 쓴 글");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(await screen.findByText("저장했습니다.")).toBeDefined();
    expect(
      api.calls
        .filter((c) => c.method === "PUT")
        .map((c) => c.body as { revision: number; instructions: string })
        .map(({ revision, instructions }) => [revision, instructions]),
    ).toEqual([
      [3, "내가 쓴 글"],
      [4, "내가 쓴 글"],
    ]);
  });

  test("the page read again while the window is open does not hide that someone else saved", async () => {
    const user = await setupUser();
    const state = { line: routine() };
    const { api, services } = renderAt(detailAt(state.line.id), {
      ...pageOver(state),
      [`PUT ${routinePath(state.line.id)}`]: () => changed(),
    });
    await user.click(await screen.findByRole("button", { name: "고치기" }));
    await screen.findByRole("dialog");
    state.line = { ...state.line, name: "그 사이 이름", revision: 4 };
    await services.queryClient.invalidateQueries();
    await waitFor(() =>
      expect(document.querySelector("h1")?.textContent).toBe("그 사이 이름"),
    );
    await user.click(await screen.findByRole("button", { name: "저장" }));
    await screen.findByText(/^그 사이 루틴이 바뀌어/);
    expect(api.calls.find((c) => c.method === "PUT")?.body).toMatchObject({
      name: "어제 실패한 배포",
      revision: 3,
    });
  });

  test("a one-time schedule already past is said at its date, and nothing is sent", async () => {
    const user = await setupUser();
    const state = {
      line: routine({
        schedule: { kind: "once", date: "2026-12-01", time: "09:00" },
      }),
    };
    const { api } = renderAt(detailAt(state.line.id), pageOver(state));
    await user.click(await screen.findByRole("button", { name: "고치기" }));
    await user.click(await screen.findByRole("button", { name: "저장" }));
    expect(
      (await screen.findAllByText("한 번 도는 일정의 시각이 이미 지났습니다."))
        .length,
    ).toBeGreaterThan(0);
    expect(
      (await screen.findByLabelText("날짜")).getAttribute("aria-invalid"),
    ).toBe("true");
    expect(api.calls.some((c) => c.method === "PUT")).toBe(false);
  });

  const { edit: _, ...olderServer } = EVERYTHING;
  test.each([
    ["one who may not", routine({ allowed: { ...NOTHING, pause: true } })],
    ["an older server", routine({ allowed: olderServer })],
    [
      "a one-time routine that ended",
      routine({ state: "ended", next_run_at: null }),
    ],
  ])("%s gets neither [고치기] nor [지금 실행]", async (_who, line) => {
    renderAt(detailAt(line.id), pageOver({ line }));
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("button", { name: "고치기" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "어제 실패한 배포 메뉴" }),
    ).toBeNull();
  });
});

describe("지금 실행", () => {
  test.each([
    [
      "ko",
      "어제 실패한 배포 메뉴",
      "지금 실행",
      "회차를 하나 열었습니다.",
      "직접 실행",
    ],
    ["en", "어제 실패한 배포 menu", "Run now", "Opened a run.", "Run by hand"],
    [
      "ja",
      "어제 실패한 배포 のメニュー",
      "今すぐ実行",
      "実行を1回開きました。",
      "手動で実行",
    ],
  ] as const)(
    "%s: a paused routine opens one run too, listed as run by hand beside the scheduled one",
    async (locale, menu, item, said, byHand) => {
      const user = await setupUser();
      const state = {
        line: routine({ state: "paused", next_run_at: null }),
        runs: [run()],
      };
      const { api } = renderAt(
        detailAt(state.line.id),
        {
          ...pageOver(state),
          [`POST ${routinePath(state.line.id)}/run`]: () => {
            state.runs = [
              run({
                state: "open",
                manual: true,
                session_id: null,
                ended_at: null,
              }),
              ...state.runs,
            ];
            return json(201, {
              run_id: state.runs[0]?.id,
              receipt_id: crypto.randomUUID(),
            });
          },
        },
        locale,
      );
      await user.click(await screen.findByRole("button", { name: menu }));
      await user.click(await screen.findByRole("menuitem", { name: item }));
      expect(await screen.findByText(said)).toBeDefined();
      const rows = screen.getAllByRole("row").slice(1);
      expect(rows.map((row) => row.textContent?.includes(byHand))).toEqual([
        true,
        false,
      ]);
      expect(
        api.calls.filter((c) => c.method === "POST").map((c) => c.path),
      ).toEqual([`${routinePath(state.line.id)}/run`]);
    },
  );

  test.each([
    ["previous_run_open", "이미 도는 회차가 있어 새로 열지 않았습니다."],
    [
      "budget_zero",
      "회차를 열지 않았습니다: 에이전트에 월 예산이 없어 건너뛰었습니다",
    ],
    ["agent_stopped", "회차를 열지 않았습니다: 에이전트가 정지되어 있었습니다"],
    [
      "channel_shared",
      "회차를 열지 않았습니다: 다른 조직에 공유했거나 초대 중인 채널이었습니다",
    ],
    ["unchanged", "회차를 열지 않았습니다: 바뀐 게 없어 열지 않음"],
    [
      "unchanged pull_request",
      "회차를 열지 않았습니다: 먼저 연 업데이트 PR이 아직 열려 있어 새로 열지 않음",
    ],
  ])(
    "a run that does not open says why, until the edit window opens: %s",
    async (refused, words) => {
      const [reason_code, update_under_way] = refused.split(" ");
      const user = await setupUser();
      const line = routine();
      renderAt(detailAt(line.id), {
        ...pageOver({ line }),
        [`POST ${routinePath(line.id)}/run`]: () =>
          apiError(409, "AGENT_NOT_RUNNABLE", "blocked", false, {
            reason_code,
            update_under_way,
          }),
      });
      await user.click(
        await screen.findByRole("button", { name: "어제 실패한 배포 메뉴" }),
      );
      await user.click(
        await screen.findByRole("menuitem", { name: "지금 실행" }),
      );
      expect(await screen.findByText(words)).toBeDefined();
      await user.click(screen.getByRole("button", { name: "고치기" }));
      await screen.findByRole("dialog");
      expect(screen.queryByText(words) === null).toBe(true);
    },
  );
});
