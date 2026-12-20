import { describe, expect, test } from "bun:test";
import type { components } from "@werft-ai/client";
import type { MemberView } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberPage,
  USER_ID,
  WORKSPACE_ID,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

type Routine = components["schemas"]["ListRoutinesResponse"]["items"][number];
type Run = components["schemas"]["RoutineDetail"]["runs"][number];
type Binding =
  components["schemas"]["ListSlackBindingsResponse"]["items"][number];

const TAB = `/agents/${AGENT_ID}?tab=routines`;
const LIST = `/v1/agents/${AGENT_ID}/routines`;
const PREVIEW = `${LIST}/preview`;
const routinePath = (id: string) => `/v1/routines/${id}`;
const OTHER_ID = crypto.randomUUID();
const BINDING_ID = "6f1d3b5a-8c2e-4a7f-9b0d-1e3c5a7b9d20";
const NEXT = "2026-12-18T00:00:00.000Z";

const owner: MemberView = {
  user_id: USER_ID,
  email: "owner@example.com",
  display_name: "Owner",
  role: "admin",
  disabled_at: null,
  created_at: "2026-10-01T00:00:00.000Z",
};
const kim: MemberView = {
  ...owner,
  user_id: OTHER_ID,
  email: "kim@example.com",
  display_name: "Kim",
  role: "member",
};

function routine(over: Partial<Routine> = {}): Routine {
  return {
    id: crypto.randomUUID(),
    agent_id: AGENT_ID,
    name: "어제 실패한 배포",
    instructions: "어제 실패한 배포와 맡은 사람을 정리해 줘.",
    schedule: { kind: "weekdays", time: "09:00" },
    time_zone: "Asia/Seoul",
    channel_id: "C0DEPLOY",
    thread_ts: null,
    run_token_max: null,
    kind: "task",
    sources: null,
    state: "on",
    paused_reason: null,
    next_run_at: NEXT,
    consecutive_misses: 0,
    created_by_user_id: OTHER_ID,
    created_at: "2026-12-16T00:00:00.000Z",
    ...over,
  };
}

function run(over: Partial<Run> = {}): Run {
  return {
    id: crypto.randomUUID(),
    scheduled_at: "2026-12-17T00:00:00.000Z",
    state: "ended",
    reason: null,
    missed_count: 0,
    session_id: crypto.randomUUID(),
    tokens_used: 48210,
    ended_at: "2026-12-17T00:03:00.000Z",
    github_write_blocked_at: null,
    ...over,
  };
}

const BINDING: Binding = {
  id: BINDING_ID,
  workspace_id: WORKSPACE_ID,
  owner_id: WORKSPACE_ID,
  surface: "slack",
  installation_id: crypto.randomUUID(),
  external_surface_id: "C0DEPLOY",
  surface_kind: "public_channel",
  agent_id: AGENT_ID,
  mode: "on",
  listen: "free",
  m1_judgments_per_hour: 12,
  report_mode: null,
  ceiling: { actions: ["session.read"], disclosure: "summary" },
  home: true,
  memory_write_policy: "deny",
  status: "ready",
  muted: false,
  revision: 0,
  created_at: "2026-12-01T00:00:00.000Z",
  revoked_at: null,
};
const DM: Binding = {
  ...BINDING,
  id: crypto.randomUUID(),
  external_surface_id: null,
  surface_kind: "dm",
  home: false,
};

const listed = (items: Routine[], on = items.length, runs = items.length) =>
  json(200, { on_count: on, runs_within_day: runs, items });

const managerRoutes = {
  "GET /v1/auth/me": () => json(200, me()),
  "GET /v1/members": () =>
    json(200, memberPage({ items: [owner, kim], next_cursor: null })),
  [`GET /v1/agents/${AGENT_ID}/slack-channels`]: () =>
    json(200, { items: [{ id: "C0DEPLOY", name: "deploys", state: "known" }] }),
  [`GET /v1/agents/${AGENT_ID}/slack-bindings`]: () =>
    json(200, { items: [BINDING, DM] }),
};

const memberRoutes = {
  "GET /v1/auth/me": () => json(200, me(undefined, "member")),
  "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
  "GET /v1/members": () => apiError(403, "FORBIDDEN", "forbidden"),
};

const table = () =>
  screen.findByRole("table", {
    name: "정해진 시간 실행",
  }) as Promise<HTMLElement>;

/** The state as a dot and its word, and the dot's colour name. */
const stateOf = (row: HTMLElement) => ({
  text: row.querySelector("[data-slot=status-text]")?.textContent,
  dot: row.querySelector("[data-slot=status-dot]")?.getAttribute("data-status"),
});

const bodyRows = (list: HTMLElement, count: number) =>
  waitFor(() => {
    const found = within(list).getAllByRole("row").slice(1);
    expect(found.length).toBe(count);
    return found;
  });

describe("에이전트 상세의 정해진 시간 실행 탭", () => {
  test("lists each routine with its schedule in its own zone, where it posts, who made it, its next run and state, under the counts line", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () =>
        listed(
          [
            routine(),
            routine({
              name: "주간 정리",
              schedule: { kind: "weekly", days: [5, 1], time: "18:30" },
              time_zone: "America/New_York",
              thread_ts: "1700000000.000100",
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
    ).toEqual(["이름", "일정", "결과 자리", "다음 실행", "상태", "동작"]);
    expect(
      screen.getByText(
        "이 에이전트에 켜진 정해진 시간 실행 1개, 하루 예상 1번",
      ),
    ).toBeDefined();
    const [first, second] = (await bodyRows(list, 2)) as [
      HTMLElement,
      HTMLElement,
    ];
    await waitFor(() => expect(first.textContent).toContain("만든 사람 Kim"));
    expect(first.textContent).toContain("평일 09:00 (Asia/Seoul)");
    await waitFor(() =>
      expect(first.textContent).toContain("#deploys, 회차마다 새 스레드"),
    );
    expect(first.textContent).toContain("켜짐");
    // A state is a dot and a word, not a badge; the table carries the
    // prototype's slot names for the design check.
    expect(stateOf(first)).toEqual({ text: "켜짐", dot: "done" });
    expect(stateOf(second)).toEqual({ text: "멈춤", dot: "idle" });
    expect(list.querySelector("[data-slot=badge]")).toBeNull();
    expect(list.getAttribute("data-slot")).toBe("table");
    expect(list.querySelectorAll("[data-slot=table-head]").length).toBe(6);
    expect(list.querySelectorAll("[data-slot=table-row]").length).toBe(2);
    expect(
      within(first).getByRole("button", { name: "어제 실패한 배포 멈춤" }),
    ).toBeDefined();
    expect(second.textContent).toContain(
      "매주 월, 금 18:30 (America/New_York)",
    );
    expect(second.textContent).toContain("#deploys의 한 스레드");
    expect(second.textContent).toContain("멈춤");
    expect(second.textContent).toContain(
      "회차가 이어서 돌지 못해 스스로 멈췄습니다.",
    );
    expect(second.textContent).toContain("돌지 않음");
    expect(second.textContent).toContain("만든 사람 Owner");
    expect(
      within(second).getByRole("button", { name: "주간 정리 다시 켜기" }),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "만들기" })).toBeDefined();
  });

  test("an agent with none says so, and tells a reader who makes them", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      ...memberRoutes,
      [`GET ${LIST}`]: () => listed([], 0, 0),
    });
    expect(
      await screen.findByText("정해진 시간 실행이 없습니다"),
    ).toBeDefined();
    expect(screen.getByText("이 에이전트의 관리자가 만듭니다.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "만들기" })).toBeNull();
  });

  test("an empty list tells a manager to create one", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () => listed([], 0, 0),
    });
    expect(
      await screen.findByText(
        "[만들기]로 에이전트가 정해진 시각마다 Slack 채널에서 할 일을 정하세요.",
      ),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "만들기" })).toBeDefined();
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
    await screen.findByText("정해진 시간 실행이 없습니다");
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "만들기" }));
    const dialog = await screen.findByRole("dialog", {
      name: "정해진 시간 실행 만들기",
    });
    const form = within(dialog);
    await user.type(form.getByLabelText("이름"), "새 정리");
    await user.type(form.getByLabelText("할 일"), "어제 일을 정리해 줘.");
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
      await form.findByText(
        "이 에이전트에 켜진 정해진 시간 실행 41개, 하루 예상 60번",
      ),
    ).toBeDefined();
    await user.selectOptions(form.getByLabelText("반복"), "daily");
    expect(
      await form.findByText(
        "이 에이전트에 켜진 정해진 시간 실행 41개, 하루 예상 1번",
      ),
    ).toBeDefined();
    await user.selectOptions(form.getByLabelText("반복"), "every_hours");
    await user.clear(form.getByLabelText("몇 시간마다"));
    await user.type(form.getByLabelText("몇 시간마다"), "8");
    expect(
      await form.findByText(
        "이 에이전트에 켜진 정해진 시간 실행 41개, 하루 예상 3번",
      ),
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
    await screen.findByText("정해진 시간 실행이 없습니다");
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "만들기" }));
    const form = within(await screen.findByRole("dialog"));
    const tokens = form.getByLabelText("한 회차 최대 토큰");
    const help = (tokens.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(help).toContain(
      "비워 두면 정하지 않습니다. 넣으면 회차가 이 수를 넘겼을 때 하던 턴을 마치고 멈추고, 스레드에 한 줄 남기면 이어 갑니다.",
    );
    await user.click(form.getByRole("button", { name: "시작" }));
    expect(form.getByText("이름을 넣으세요.")).toBeDefined();
    expect(form.getByText("할 일을 넣으세요.")).toBeDefined();
    expect(form.getByText("채널을 고르세요.")).toBeDefined();
    await user.type(form.getByLabelText("이름"), "정리");
    await user.type(form.getByLabelText("할 일"), "정리해 줘.");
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

  test("a refusal to create says the reason the server gave", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () => listed([], 0, 0),
      [`POST ${PREVIEW}`]: () => json(200, { on_count: 0, runs_within_day: 0 }),
      [`POST ${LIST}`]: () =>
        apiError(400, "BAD_REQUEST", "past", false, {
          reason_code: "no_run_left",
        }),
    });
    await screen.findByText("정해진 시간 실행이 없습니다");
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "만들기" }));
    const form = within(await screen.findByRole("dialog"));
    await user.type(form.getByLabelText("이름"), "한 번");
    await user.type(form.getByLabelText("할 일"), "한 번 해 줘.");
    await waitFor(() =>
      expect(form.getAllByRole("option").length).toBeGreaterThan(6),
    );
    await user.selectOptions(form.getByLabelText("채널"), BINDING_ID);
    await user.selectOptions(form.getByLabelText("반복"), "once");
    await user.click(form.getByRole("button", { name: "시작" }));
    expect(
      await form.findByText("한 번 도는 일정의 시각이 이미 지났습니다."),
    ).toBeDefined();
  });

  test("pausing one posts it, reads the list again and says it is paused", async () => {
    const line = routine();
    let paused = false;
    const { api } = renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () =>
        listed(
          [
            paused
              ? { ...line, state: "paused", paused_reason: "person" }
              : line,
          ],
          paused ? 0 : 1,
        ),
      [`POST ${routinePath(line.id)}/pause`]: () => {
        paused = true;
        return json(200, {
          routine: { ...line, state: "paused", paused_reason: "person" },
          receipt_id: crypto.randomUUID(),
        });
      },
    });
    const [row] = await bodyRows(await table(), 1);
    const user = await setupUser();
    await user.click(
      within(row as HTMLElement).getByRole("button", {
        name: "어제 실패한 배포 멈춤",
      }),
    );
    expect(await screen.findByText("멈췄습니다.")).toBeDefined();
    expect(await screen.findByText("사람이 멈췄습니다.")).toBeDefined();
    expect(
      api.calls.filter((c) => c.method === "POST").map((c) => c.path),
    ).toEqual([`${routinePath(line.id)}/pause`]);
    expect(
      api.calls.filter((c) => c.method === "GET" && c.path === LIST).length,
    ).toBe(2);
    expect(document.activeElement?.textContent).toBe("정해진 시간 실행");
  });

  test("turning a paused one on again posts it and says so; one already on says that", async () => {
    const stopped = routine({
      state: "paused",
      paused_reason: "misses",
      next_run_at: null,
    });
    const { api } = renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () => listed([stopped], 0, 0),
      [`POST ${routinePath(stopped.id)}/resume`]: () =>
        json(200, { routine: routine(), receipt_id: null }),
    });
    const [row] = await bodyRows(await table(), 1);
    const user = await setupUser();
    await user.click(
      within(row as HTMLElement).getByRole("button", {
        name: "어제 실패한 배포 다시 켜기",
      }),
    );
    expect(await screen.findByText("이미 켜져 있었습니다.")).toBeDefined();
    expect(
      api.calls.filter((c) => c.method === "POST").map((c) => c.path),
    ).toEqual([`${routinePath(stopped.id)}/resume`]);
    await waitFor(() =>
      expect(
        api.calls.filter((c) => c.method === "GET" && c.path === LIST).length,
      ).toBe(2),
    );
  });

  test("deleting one asks first, then deletes it and leaves the list", async () => {
    const line = routine();
    let deleted = false;
    const { api } = renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () => (deleted ? listed([], 0, 0) : listed([line])),
      [`GET ${routinePath(line.id)}`]: () =>
        json(200, { routine: line, runs: [], next_cursor: null }),
      [`DELETE ${routinePath(line.id)}`]: () => {
        deleted = true;
        return json(200, { receipt_id: crypto.randomUUID() });
      },
    });
    await screen.findByText("만든 사람 Kim");
    await screen.findByText("#deploys, 회차마다 새 스레드");
    const open = screen.getByRole("button", {
      name: "어제 실패한 배포 회차 기록",
    });
    const user = await setupUser();
    await user.click(open);
    const dialog = await screen.findByRole("dialog", {
      name: "어제 실패한 배포",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "어제 실패한 배포 지우기" }),
    );
    const confirm = await screen.findByRole("alertdialog", {
      name: "어제 실패한 배포 지우기",
    });
    expect(api.calls.some((c) => c.method === "DELETE")).toBe(false);
    await user.click(within(confirm).getByRole("button", { name: "지우기" }));
    expect(await screen.findByText("지웠습니다.")).toBeDefined();
    expect(
      await screen.findByText("정해진 시간 실행이 없습니다"),
    ).toBeDefined();
    expect(
      api.calls.filter((c) => c.method === "DELETE").map((c) => c.path),
    ).toEqual([routinePath(line.id)]);
    expect(screen.queryByRole("dialog")).toBeNull();
    // The row that opened the dialog is gone; focus waits at the heading.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "정해진 시간 실행" }),
      ),
    );
  });

  test("someone without the right sees every routine and its task, and acts only on the one they made; a refusal says why", async () => {
    const mine = routine({ name: "내 것", created_by_user_id: USER_ID });
    const theirs = routine({ name: "남의 것" });
    renderAt(TAB, {
      ...agentServer().routes,
      ...memberRoutes,
      [`GET ${LIST}`]: () => listed([mine, theirs]),
      [`GET ${routinePath(theirs.id)}`]: () =>
        json(200, { routine: theirs, runs: [], next_cursor: null }),
      [`GET ${routinePath(mine.id)}`]: () =>
        json(200, { routine: mine, runs: [], next_cursor: null }),
      [`POST ${routinePath(mine.id)}/pause`]: () =>
        apiError(403, "FORBIDDEN", "forbidden"),
    });
    const [first, second] = (await bodyRows(await table(), 2)) as [
      HTMLElement,
      HTMLElement,
    ];
    expect(screen.queryByRole("button", { name: "만들기" })).toBeNull();
    expect(within(second).queryByRole("button", { name: /멈춤$/ })).toBeNull();
    // Channel names are the managers' to read: the id stands in.
    expect(first.textContent).toContain("C0DEPLOY, 회차마다 새 스레드");
    const user = await setupUser();
    await user.click(
      within(second).getByRole("button", { name: "남의 것 회차 기록" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "남의 것" });
    expect(
      within(dialog).getByText("어제 실패한 배포와 맡은 사람을 정리해 줘."),
    ).toBeDefined();
    expect(
      within(dialog).queryByRole("button", { name: /지우기$/ }),
    ).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "닫기" }));
    expect(
      within(first).getByRole("button", { name: "내 것 멈춤" }),
    ).toBeDefined();
    await user.click(
      within(first).getByRole("button", { name: "내 것 회차 기록" }),
    );
    // The page behind a modal is hidden: the refusal shows in the dialog.
    const own = await screen.findByRole("dialog", { name: "내 것" });
    await user.click(within(own).getByRole("button", { name: "내 것 멈춤" }));
    expect(
      await within(own).findByText(
        "에이전트 관리 권한이 있어야 할 수 있습니다. 지금 역할: 멤버.",
      ),
    ).toBeDefined();
  });

  test("the runs say how each went: tokens used, a failure's reason, one row for the server's down time, and a link to the session", async () => {
    const line = routine({ run_token_max: 2_000_000 });
    const sessionId = crypto.randomUUID();
    renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () => listed([line]),
      [`GET ${routinePath(line.id)}`]: () =>
        json(200, {
          routine: line,
          runs: [
            run({ session_id: sessionId }),
            run({
              state: "failed",
              reason: "budget_refused",
              tokens_used: 1200,
            }),
            run({
              state: "skipped",
              reason: "server_down",
              missed_count: 3,
              session_id: null,
              tokens_used: null,
            }),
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
          ],
          next_cursor: null,
        }),
    });
    await screen.findByText("만든 사람 Kim");
    await screen.findByText("#deploys, 회차마다 새 스레드");
    const open = screen.getByRole("button", {
      name: "어제 실패한 배포 회차 기록",
    });
    const user = await setupUser();
    await user.click(open);
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("2,000,000")).toBeDefined();
    const runs = dialog.getByRole("table", { name: "회차 기록" });
    expect(
      within(runs)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["정해진 시각", "결과", "쓴 토큰", "세션"]);
    const rows = await bodyRows(runs, 5);
    expect(rows[0]?.textContent).toContain("끝남");
    expect(rows[0]?.textContent).toContain("48,210");
    expect(
      within(rows[0] as HTMLElement)
        .getByRole("link", { name: "세션 열기" })
        .getAttribute("href"),
    ).toBe(`/sessions/${sessionId}`);
    expect(rows[1]?.textContent).toContain("실패");
    expect(rows[1]?.textContent).toContain("팀 예산이 모자랐습니다");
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
    expect(rows.map((row) => stateOf(row as HTMLElement).dot)).toEqual([
      "done",
      "failed",
      "idle",
      "idle",
      "idle",
    ]);
    expect(runs.querySelector("[data-slot=badge]")).toBeNull();
    await user.click(dialog.getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("an open run paused for its tokens says so and how to go on; one going on, or from a server without the field, does not", async () => {
    const line = routine({ run_token_max: 1_000 });
    const open = { state: "open", ended_at: null } as const;
    renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () => listed([line]),
      [`GET ${routinePath(line.id)}`]: () =>
        json(200, {
          routine: line,
          runs: [
            run({ ...open, tokens_used: 1_500, paused_for_tokens: true }),
            run({ ...open, tokens_used: 400, paused_for_tokens: false }),
            run({ ...open, tokens_used: 1_500 }),
          ],
          next_cursor: null,
        }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "어제 실패한 배포 회차 기록" }),
    );
    const dialog = within(await screen.findByRole("dialog"));
    const rows = await bodyRows(
      dialog.getByRole("table", { name: "회차 기록" }),
      3,
    );
    const paused =
      "토큰을 많이 써서 멈췄습니다. 스레드에 한 줄 남기면 이어 갑니다.";
    expect(rows.map((row) => row.textContent?.includes(paused))).toEqual([
      true,
      false,
      false,
    ]);
    expect(rows.map((row) => row.textContent?.includes("도는 중"))).toEqual([
      true,
      true,
      true,
    ]);
  });

  test("an open run paused on an unanswered request says so; one going on, or from a server without the field, does not", async () => {
    const line = routine();
    const open = { state: "open", ended_at: null } as const;
    renderAt(TAB, {
      ...agentServer().routes,
      ...managerRoutes,
      [`GET ${LIST}`]: () => listed([line]),
      [`GET ${routinePath(line.id)}`]: () =>
        json(200, {
          routine: line,
          runs: [
            run({ ...open, paused_for_input: true }),
            run({ ...open, paused_for_input: false }),
            run({ ...open }),
          ],
          next_cursor: null,
        }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "어제 실패한 배포 회차 기록" }),
    );
    const dialog = within(await screen.findByRole("dialog"));
    const rows = await bodyRows(
      dialog.getByRole("table", { name: "회차 기록" }),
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

  test("a state, reason, schedule or run a later server adds still lists and opens, as unknown", async () => {
    // Production only warns on an answer outside the contract. A name that
    // is on every object (toString, __proto__) must not read as a known one.
    const line = routine({
      name: "새 상태",
      state: "archived" as Routine["state"],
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
        [`GET ${routinePath(line.id)}`]: () =>
          json(200, {
            routine: line,
            runs: [
              run({ state: "queued" as Run["state"] }),
              run({
                state: "failed",
                reason: "toString" as Run["reason"],
              }),
            ],
            next_cursor: null,
          }),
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
    expect(stateOf(rows[1] as HTMLElement)).toEqual({
      text: "알 수 없음",
      dot: "idle",
    });
    for (const row of [rows[2], rows[3]]) {
      expect(stateOf(row as HTMLElement)).toEqual({
        text: "멈춤",
        dot: "idle",
      });
      expect(row?.textContent).not.toContain("멈췄습니다");
    }
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "새 상태 회차 기록" }));
    const dialog = within(await screen.findByRole("dialog"));
    const runRows = await bodyRows(
      dialog.getByRole("table", { name: "회차 기록" }),
      2,
    );
    expect(stateOf(runRows[0] as HTMLElement)).toEqual({
      text: "알 수 없음",
      dot: "idle",
    });
    expect(stateOf(runRows[1] as HTMLElement)).toEqual({
      text: "실패",
      dot: "failed",
    });
    expect(runRows[1]?.textContent).not.toContain("팀 예산이 모자랐습니다");
  });

  for (const [locale, title, schedule, maker] of [
    [
      "en",
      "Scheduled runs",
      "Weekdays at 09:00 (Asia/Seoul)",
      "Created by Kim",
    ],
    ["ja", "定期実行", "平日 09:00（Asia/Seoul）", "作成者 Kim"],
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
      expect(await screen.findByText(schedule)).toBeDefined();
      expect(await screen.findByText(maker)).toBeDefined();
      expect(screen.getByRole("tab", { name: title })).toBeDefined();
    });
  }
});
