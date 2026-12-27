import { describe, expect, test } from "bun:test";
import { focusManager } from "@tanstack/react-query";
import type { AuthMeResponse, SessionSummary } from "@werft-ai/contracts";
import { avatarTone, avatarVariants } from "@werft-ai/ui";
import { json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const AT = "2026-12-16T05:00:00.000Z";
const AGENT = "Release helper";

/** An admin as the server's role table gives one: it may list every session. */
function adminMe(): AuthMeResponse {
  const who = me();
  return {
    ...who,
    permissions: [...who.permissions, "session.workspace_list"],
  };
}

function summary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: crypto.randomUUID(),
    revision: 1,
    admission_state: "active",
    status: "running",
    runtime: null,
    repository_id: "demo",
    current_turn_id: "1",
    queued_turn_count: 0,
    turn_time_ms: 125_000,
    model: "model-default",
    last_event_at: AT,
    created_at: AT,
    updated_at: AT,
    ...overrides,
  } as SessionSummary;
}

const agent = (archived = false) => ({
  id: crypto.randomUUID(),
  name: AGENT,
  settings_version_no: 1,
  settings_label: null,
  settings_is_active: true,
  settings_unapplied_reason: null,
  archived,
});

function show(
  items: readonly SessionSummary[],
  locale?: "en" | "ja",
  who: AuthMeResponse = adminMe(),
) {
  renderAt(
    "/sessions",
    {
      "GET /v1/auth/me": () => json(200, who),
      "GET /v1/sessions": () => json(200, { items, next_cursor: null }),
    },
    locale,
  );
}

/** The row of a session, found by the link its title (or id) names. */
async function rowOf(session: SessionSummary): Promise<HTMLElement> {
  const link = await screen.findByRole("link", {
    name: new RegExp(`: ${session.title ?? session.id}$`),
  });
  return link.closest("tr") as HTMLElement;
}

const cellsOf = (row: HTMLElement) =>
  Array.from(row.querySelectorAll<HTMLElement>(":scope > td"));
/** The phone's line under the title, apart from the desktop cells. */
const phoneLine = (row: HTMLElement) =>
  cellsOf(row)[0]?.querySelector<HTMLElement>("[data-slot=table-summary]");
/** The desktop status cell, apart from the phone's line. */
const statusCell = (row: HTMLElement) => cellsOf(row)[2] as HTMLElement;
const dotOf = (part: HTMLElement | null | undefined) =>
  part?.querySelector("[data-slot=status-text]")?.getAttribute("data-status");
const classes = (element: Element | null | undefined) =>
  (element?.getAttribute("class") ?? "").split(/\s+/);

describe("the admin sessions table's columns", () => {
  test("each heading's ratio and kind: the design's data-cols, but the id and the start time never give way", async () => {
    const session = summary({ title: "배포 점검" });
    show([session]);
    await rowOf(session);
    const table = screen.getByRole("table", { name: "세션 표" });
    // The page's frame fills its place, and the rows stack on a phone.
    expect(classes(table.closest("[data-slot=table-container]"))).toContain(
      "w-full",
    );
    expect(table.getAttribute("data-stack")).toBe("true");
    const heads = Array.from(table.querySelectorAll("thead th"));
    expect(heads.map((th) => th.getAttribute("data-ratio"))).toEqual([
      "3",
      "1",
      "1",
      "0.6",
      "1",
      "0",
      "0",
      null,
      null,
      null,
    ]);
    expect(heads.map((th) => th.getAttribute("data-variant"))).toEqual([
      "default",
      "default",
      "nowrap",
      "default",
      "default",
      "nowrap",
      "nowrap",
      "numeric",
      "numeric",
      "actions",
    ]);
    // The stop column's heading is there for screen readers only.
    const stopHead = heads[9]?.querySelector(".sr-only");
    expect(stopHead?.textContent).toBe("어드민 종료");
    expect(heads[9]?.textContent).toBe("어드민 종료");
  });

  test("each cell's kind; on a phone only the stop button and the cost sum stay beside the title", async () => {
    const session = summary({ title: "배포 점검", cost_usd: "0.25" });
    show([session]);
    const row = await rowOf(session);
    const cells = cellsOf(row);
    expect(cells.map((cell) => cell.getAttribute("data-variant"))).toEqual([
      "default",
      "default",
      "nowrap",
      "default",
      "default",
      "nowrap",
      "nowrap",
      "numeric",
      "numeric",
      "actions",
    ]);
    expect(cells.map((cell) => cell.hasAttribute("data-keep"))).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      true,
    ]);
    const foot = Array.from(
      screen.getByRole("table").querySelectorAll<HTMLElement>("tfoot td"),
    );
    expect(foot.map((cell) => cell.getAttribute("data-variant"))).toEqual([
      "default",
      "default",
      "default",
      "default",
      "default",
      "default",
      "default",
      "numeric",
      "numeric",
      "default",
    ]);
    expect(foot.map((cell) => cell.hasAttribute("data-keep"))).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      true,
      false,
    ]);
  });

  test("the quieter cells are the design's subtle grey; the id carries itself whole; a duration in progress is in the cell's own colour", async () => {
    const session = summary({ title: "배포 점검", channel: "slack" });
    show([session]);
    const row = await rowOf(session);
    const cells = cellsOf(row);
    expect(classes(cells[4])).toContain("text-subtle-foreground");
    const id = cells[5]?.querySelector("[data-slot=code]");
    expect(classes(id)).toContain("text-subtle-foreground");
    expect(id?.getAttribute("title")).toBe(session.id);
    expect(classes(cells[6])).toContain("text-subtle-foreground");
    expect(cells[7]?.textContent).toBe("2분 · 진행 중");
    expect(classes(cells[7])).not.toContain("text-muted-foreground");
    // The others are in the cell's own colour.
    for (const index of [1, 3, 7, 8]) {
      expect(classes(cells[index])).not.toContain("text-subtle-foreground");
    }
  });

  test("the title: a link in the row's weight, the id's head in mono untitled, a withheld one muted", async () => {
    const titled = summary({ title: "배포 점검" });
    // Untitled, and not withheld: no deletion mark.
    const untitled = summary({ title: null, title_deleted_at: null });
    const withheld = summary({ title: null, title_deleted_at: AT });
    show([titled, untitled, withheld]);
    const link = (row: HTMLElement) =>
      cellsOf(row)[0]?.querySelector("a") as HTMLElement;
    const titledLink = link(await rowOf(titled));
    for (const token of [
      "min-w-0",
      "truncate",
      "font-medium",
      "text-foreground",
      "hover:underline",
    ]) {
      expect(classes(titledLink)).toContain(token);
    }
    expect(classes(titledLink)).not.toContain("font-mono");
    expect(classes(titledLink)).not.toContain("text-muted-foreground");
    expect(classes(titledLink.parentElement)).toEqual([
      "flex",
      "min-w-0",
      "items-center",
      "gap-2",
    ]);
    const bare = link(await rowOf(untitled));
    expect(bare.textContent).toBe(untitled.id.slice(0, 8));
    expect(bare.getAttribute("aria-label")).toBe(`세션 열기: ${untitled.id}`);
    expect(classes(bare)).toContain("font-mono");
    expect(classes(bare)).not.toContain("text-muted-foreground");
    const gone = link(
      (
        await screen.findByRole("link", { name: "세션 열기: Slack에서 삭제됨" })
      ).closest("tr") as HTMLElement,
    );
    expect(gone.textContent).toBe("Slack에서 삭제됨");
    expect(classes(gone)).toContain("text-muted-foreground");
    expect(classes(gone)).not.toContain("font-mono");
  });

  test("the agent: a square avatar in its name's tone, the name cut short, none in grey; preview and archived badges", async () => {
    const withAgent = summary({
      title: "보관된 에이전트",
      agent: agent(true),
      preview: true,
    });
    const without = summary({ title: "에이전트 없는 세션" });
    show([withAgent, without]);
    const cell = cellsOf(await rowOf(withAgent))[1] as HTMLElement;
    const avatar = cell.querySelector("[data-slot=avatar]");
    for (const token of avatarVariants({
      shape: "square",
      tone: avatarTone(AGENT),
    }).split(" ")) {
      expect(classes(avatar)).toContain(token);
    }
    expect(avatar?.textContent).toBe("RH");
    expect(classes(cell.firstElementChild)).toEqual([
      "flex",
      "min-w-0",
      "items-center",
      "gap-2",
    ]);
    const name = within(cell).getByText(AGENT);
    expect(classes(name)).toEqual(["min-w-0", "truncate"]);
    const archived = within(cell).getByText("보관됨");
    for (const token of [
      "bg-(color:--werft-tone-neutral-bg)",
      "shrink-0",
      "text-muted-foreground",
    ]) {
      expect(classes(archived)).toContain(token);
    }
    const preview = within(cellsOf(await rowOf(withAgent))[0] as HTMLElement)
      .getAllByText("미리보기")
      .find((element) => element.getAttribute("data-slot") === "badge");
    for (const token of ["bg-(color:--werft-tone-violet-bg)", "shrink-0"]) {
      expect(classes(preview)).toContain(token);
    }
    const none = within(
      cellsOf(await rowOf(without))[1] as HTMLElement,
    ).getByText("에이전트 없음");
    expect(classes(none)).toEqual([
      "min-w-0",
      "truncate",
      "text-subtle-foreground",
    ]);
  });

  test("a routine-opened row names its routine", async () => {
    const named = summary({
      title: "이름 있는 루틴",
      channel: "api",
      routine_source: {
        id: crypto.randomUUID(),
        name: "주간 점검",
        schedule_text: "every Wednesday at 14:00 (Asia/Tokyo)",
      },
      routine_schedule: {
        schedule: { kind: "weekly", days: [3], time: "14:00" },
        time_zone: "Asia/Tokyo",
      },
    });
    const withheld = summary({
      title: "가려진 루틴",
      channel: "api",
      routine_source: { withheld: true },
    });
    const deleted = summary({
      title: "지운 루틴",
      channel: "api",
      routine_source: { withheld: true },
      routine_deleted: true,
    });
    const person = summary({ title: "사람이 연 세션", channel: "web" });
    const inChannel = summary({
      title: "채널에서 연 세션",
      channel: "slack",
      slack_channel: { name: "결제-운영", is_private: false },
    });
    // A private channel the reader is not in: the server gives no name.
    const inPrivate = summary({
      title: "비공개 채널에서 연 세션",
      channel: "slack",
      slack_channel: { name: null, is_private: true },
    });
    show([named, withheld, deleted, person, inChannel, inPrivate]);
    const source = async (session: SessionSummary) =>
      cellsOf(await rowOf(session))[4]?.textContent;
    expect(await source(named)).toMatch(/^루틴 · .*수.*14:00/);
    expect(await source(withheld)).toBe("루틴");
    expect(await source(deleted)).toBe("삭제된 루틴");
    expect(await source(person)).toBe("웹 콘솔");
    expect(await source(inChannel)).toBe("Slack #결제-운영");
    expect(await source(inPrivate)).toBe("Slack");
  });

  test("each row takes one tab stop, and the admin's stop button beside it", async () => {
    const session = summary({ title: "배포 점검" });
    const stops = async () =>
      Array.from(
        (await rowOf(session)).querySelectorAll("a, button, [tabindex='0']"),
      ).map((stop) => stop.tagName);
    show([session]);
    expect(await stops()).toEqual(["A", "BUTTON"]);
  });

  test("a row whose reader cannot stop it takes one tab stop", async () => {
    const session = summary({ title: "배포 점검" });
    show([session], undefined, me());
    const row = await rowOf(session);
    expect(
      Array.from(row.querySelectorAll("a, button, [tabindex='0']")).map(
        (stop) => stop.tagName,
      ),
    ).toEqual(["A"]);
  });

  test("the admin stop: a grey ghost icon button with the stop circle", async () => {
    const session = summary({ title: "배포 점검" });
    show([session]);
    const button = await screen.findByRole("button", {
      name: "어드민 종료: 배포 점검",
    });
    expect(button.getAttribute("data-size")).toBe("icon-sm");
    for (const token of [
      "border-transparent",
      "text-muted-foreground",
      "hover:bg-hover",
    ]) {
      expect(classes(button)).toContain(token);
    }
    expect(classes(button.querySelector("svg"))).toContain(
      "lucide-circle-stop",
    );
  });

  test("whoever may hide conversations goes on to hiding one from its row", async () => {
    const session = summary({ title: "배포 점검" });
    const who = adminMe();
    show([session], undefined, {
      ...who,
      permissions: [...who.permissions, "conversation.hide"],
    });
    const hide = await screen.findByRole("link", {
      name: "대화 숨기기: 배포 점검",
    });
    expect(hide.getAttribute("href")).toBe(
      `/sessions/hidden/new?conversation=${session.id}`,
    );
  });
});

describe("the admin sessions table's status", () => {
  test("every status: its dot in the cell and on the phone's line, and whether it is still at work", async () => {
    const rows = (
      [
        ["queued", "idle", "대기 중", "2분"],
        ["running", "run", "진행 중", "2분 · 진행 중"],
        // No turn has finished yet: there is no time to tell.
        [
          "needs_input",
          "wait",
          "답변 대기",
          "끝나지 않음",
          { turn_time_ms: 0 },
        ],
        [
          "needs_input",
          "wait",
          "승인 대기",
          "2분",
          // Both wait: the approval comes first.
          { awaiting: ["question", "permission"] },
        ],
        ["idle", "idle", "쉬는 중", "2분"],
        ["idle", "wait", "하던 일이 끊김", "2분", { last_turn_cut_off: true }],
        ["failed", "failed", "실패", "2분"],
        // Only a success is green: a stopped one rests.
        ["stopped", "idle", "멈춤", "2분"],
        ["stopped", "done", "마침", "2분", { admission_state: "closed" }],
        [
          "stopped",
          "failed",
          "실패",
          "2분",
          {
            title: "실패한 채 닫힌 세션",
            admission_state: "closed",
            closed_unfinished: true,
          },
        ],
      ] as const
    ).map(([status, dot, words, duration, rest]) => ({
      session: summary({
        title: `상태 ${words}`,
        status,
        ...(rest as Partial<SessionSummary>),
      }),
      dot,
      words,
      duration,
    }));
    show(rows.map((row) => row.session));
    for (const { session, dot, words, duration } of rows) {
      const row = await rowOf(session);
      const cell = statusCell(row);
      const line = phoneLine(row);
      expect([session.status, dotOf(cell)]).toEqual([session.status, dot]);
      expect([session.status, dotOf(line)]).toEqual([session.status, dot]);
      expect(cell.querySelector("[data-slot=status-text]")?.textContent).toBe(
        words,
      );
      expect(line?.querySelector("[data-slot=status-text]")?.textContent).toBe(
        words,
      );
      expect([session.status, cellsOf(row)[7]?.textContent]).toEqual([
        session.status,
        duration,
      ]);
    }
  });

  test("the status cell: its axis for screen readers, then the dot and words, then the extra words in the design's subtle grey", async () => {
    const session = summary({
      title: "멈춘 세션",
      status: "idle",
      admission_state: "paused",
    });
    show([session]);
    const cell = statusCell(await rowOf(session));
    const axis = cell.firstElementChild;
    expect(classes(axis)).toEqual(["sr-only"]);
    expect(axis?.textContent).toBe("작업 상태: ");
    expect(cell.textContent).toBe("작업 상태: 쉬는 중 일시 정지됨");
    const extra = within(cell).getByText("일시 정지됨");
    expect(classes(extra)).toEqual(["text-subtle-foreground"]);
  });

  test("the phone's line: its parts 6px apart, the dots their own parts and hidden from screen readers", async () => {
    const session = summary({
      title: "요청자 있음",
      status: "idle",
      admission_state: "recovery_required",
      agent: agent(),
      created_by: { user_id: crypto.randomUUID(), display_name: "김하나" },
      cost_usd: "1.50",
    });
    show([session]);
    const line = phoneLine(await rowOf(session));
    const parts = line?.firstElementChild as HTMLElement;
    expect(classes(parts)).toEqual([
      "block",
      "truncate",
      "*:mr-1.5",
      "*:last:mr-0",
    ]);
    expect(parts.textContent).toBe("쉬는 중 복구 필요·Release helper·김하나");
    // The phone has no columns: the start and the cost take a line of their own.
    const second = line?.children[1];
    expect(second?.querySelector("time")?.getAttribute("datetime")).toBe(
      session.created_at,
    );
    expect(second?.textContent).toMatch(/·\$1\.50$/);
    expect(
      Array.from(parts.children).map((part) => [
        part.textContent,
        part.getAttribute("aria-hidden"),
      ]),
    ).toEqual([
      ["쉬는 중", null],
      ["복구 필요", null],
      ["·", "true"],
      [AGENT, null],
      ["·", "true"],
      ["김하나", null],
    ]);
  });

  test("admission: active and closed say nothing beyond the status, the others say theirs", async () => {
    const closed = summary({
      title: "닫힌 세션",
      status: "stopped",
      admission_state: "closed",
    });
    const active = summary({ title: "열린 세션", status: "idle" });
    const paused = summary({
      title: "멈춘 세션",
      status: "idle",
      admission_state: "paused",
    });
    show([closed, active, paused]);
    expect(statusCell(await rowOf(closed)).textContent).toBe("작업 상태: 마침");
    expect(statusCell(await rowOf(active)).textContent).toBe(
      "작업 상태: 쉬는 중",
    );
    expect(statusCell(await rowOf(paused)).textContent).toBe(
      "작업 상태: 쉬는 중 일시 정지됨",
    );
  });

  test("a session waiting for a slot or for capacity says so in the cell and on the phone's line", async () => {
    const long = new Date(Date.now() - 60_000).toISOString();
    const slot = summary({
      title: "자리 기다림",
      status: "queued",
      wait_reason: "waiting_for_slot",
      waiting_since: long,
    });
    const capacity = summary({
      title: "빈 곳 기다림",
      status: "queued",
      wait_reason: "waiting_for_capacity",
      waiting_since: long,
    });
    // Not long enough yet: the status's own word.
    const fresh = summary({
      title: "막 기다림",
      status: "queued",
      wait_reason: "waiting_for_slot",
      waiting_since: new Date().toISOString(),
    });
    show([slot, capacity, fresh]);
    const words = (row: HTMLElement) => [
      statusCell(row).querySelector("[data-slot=status-text]")?.textContent,
      phoneLine(row)?.querySelector("[data-slot=status-text]")?.textContent,
    ];
    expect(words(await rowOf(slot))).toEqual([
      "작업 자리를 기다리는 중",
      "작업 자리를 기다리는 중",
    ]);
    expect(words(await rowOf(capacity))).toEqual([
      "서버에 빈 곳을 기다리는 중",
      "서버에 빈 곳을 기다리는 중",
    ]);
    expect(words(await rowOf(fresh))).toEqual(["대기 중", "대기 중"]);
  });

  test("a session that stopped waiting drops its wait time, though its requests are still in the cache", async () => {
    const waiting = summary({ title: "기다리던 세션", status: "needs_input" });
    let status: SessionSummary["status"] = "needs_input";
    // Half a minute past the twelfth, so a slow run still reads 12.
    let since = Date.now() - 12.5 * 60_000;
    renderAt("/sessions", {
      "GET /v1/auth/me": () => json(200, adminMe()),
      "GET /v1/sessions": () =>
        json(200, { items: [{ ...waiting, status }], next_cursor: null }),
      [`GET /v1/sessions/${waiting.id}/pending-requests`]: () =>
        json(200, {
          answerable: true,
          items: [
            {
              request_id: "req-1",
              turn_id: "turn-1",
              attempt_id: "attempt-1",
              created_at: new Date(since).toISOString(),
              expires_at: "2099-01-01T00:00:00.000Z",
              state: "waiting",
              kind: "permission",
              tool: "Bash",
              input: { command: "ls" },
            },
          ],
        }),
    });
    const row = await rowOf(waiting);
    await waitFor(() =>
      expect(statusCell(row).textContent).toBe("작업 상태: 답변 대기 12분"),
    );
    expect(classes(within(statusCell(row)).getByText("12분"))).toEqual([
      "text-subtle-foreground",
    ]);
    const again = () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    };
    try {
      // Past an hour the wait stands out, as it does in the inbox.
      since = Date.now() - 65.5 * 60_000;
      again();
      const late = await within(statusCell(row)).findByText("1시간 5분");
      expect(classes(late)).toEqual(["text-(color:--werft-tone-attention-fg)"]);
      status = "idle";
      again();
      await waitFor(() =>
        expect(statusCell(row).textContent).toBe("작업 상태: 쉬는 중"),
      );
    } finally {
      focusManager.setFocused(undefined);
    }
  });

  test("a finished session's duration: none counted reads —, a minute reads its minute", async () => {
    const zero = summary({ title: "0초", status: "stopped", turn_time_ms: 0 });
    const minute = summary({
      title: "1분",
      status: "stopped",
      turn_time_ms: 60_000,
    });
    show([zero, minute]);
    expect(cellsOf(await rowOf(zero))[7]?.textContent).toBe("—");
    expect(cellsOf(await rowOf(minute))[7]?.textContent).toBe("1분");
  });
});

describe("the admin sessions table in other languages", () => {
  test("in ja its headings and its sum line are Japanese", async () => {
    const session = summary({ title: "配布点検", cost_usd: "0.25" });
    show([session], "ja");
    await rowOf(session);
    const table = screen.getByRole("table", { name: "セッション一覧表" });
    expect(
      Array.from(table.querySelectorAll("thead th")).map(
        (th) => th.textContent,
      ),
    ).toEqual([
      "タイトル",
      "エージェント",
      "状態",
      "依頼者",
      "開始元",
      "ID",
      "開始",
      "所要時間",
      "費用",
      "管理者による終了",
    ]);
    expect(
      Array.from(table.querySelectorAll("tfoot td")).map(
        (cell) => cell.textContent,
      ),
    ).toEqual([
      "このページ 1件",
      "",
      "",
      "",
      "",
      "",
      "",
      "費用合計",
      "費用合計 $0.25",
      "",
    ]);
  });

  test("in en its sum line is English", async () => {
    const session = summary({ title: "Release check", cost_usd: "0.25" });
    show([session], "en");
    await rowOf(session);
    const table = screen.getByRole("table", { name: "Sessions table" });
    expect(
      Array.from(table.querySelectorAll("tfoot td")).map(
        (cell) => cell.textContent,
      ),
    ).toEqual([
      "1 on this page",
      "",
      "",
      "",
      "",
      "",
      "",
      "Total cost",
      "Total cost $0.25",
      "",
    ]);
  });
});
