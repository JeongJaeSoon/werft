import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { SessionDetail, SessionFork } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const SESSION_ID = randomUUID();
const SOURCE_ID = randomUUID();
const FORK_ID = randomUUID();
const OTHER_FORK_ID = randomUUID();
const AT = "2026-12-17T05:00:00.000Z";

function detail(extra: Partial<SessionDetail>) {
  return {
    id: SESSION_ID,
    title: "웹훅 재시도 고치기",
    revision: 4,
    admission_state: "active",
    status: "idle",
    runtime: null,
    repository_id: "demo",
    current_turn_id: "1",
    queued_turn_count: 0,
    model: null,
    last_event_at: AT,
    created_at: AT,
    updated_at: AT,
    execution: null,
    checkpoint_revision: 4,
    pending_request_count: 0,
    attention: null,
    agent: {
      id: AGENT_ID,
      name: "결제 봇",
      release_version_no: 1,
      release_label: null,
      release_is_active: true,
    },
    durability: {
      last_transcript_persisted_at: AT,
      checkpoint_committed_at: AT,
      checkpoint_revision: 4,
      last_completed_turn_id: "1",
      last_checkpointed_turn_id: "1",
      checkpoint_pending_reason: null,
      checkpoint_fallback_revision: null,
      context_reset_turn_id: null,
    },
    ...extra,
  } as SessionDetail;
}

/** A stream that sends nothing and stays open. */
function quietStream(request: Request) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      request.signal.addEventListener("abort", () =>
        controller.error(new DOMException("aborted", "AbortError")),
      );
    },
  });
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

function routes(read: () => Response | Promise<Response>) {
  return {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET /v1/sessions/${SESSION_ID}`]: read,
    [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET /v1/sessions/${SESSION_ID}/events`]: quietStream,
  };
}

const at = (extra: Partial<SessionDetail>, path = "") =>
  renderAt(
    `/sessions/${SESSION_ID}${path}`,
    routes(() => json(200, detail(extra))),
  );

const fork = (
  id: string,
  title: string,
  status: SessionFork["status"],
  revision: number,
): SessionFork => ({ id, title, status, created_at: AT, revision });

async function heading() {
  const h1 = await screen.findByRole("heading", { level: 1 });
  await waitFor(() => expect(h1.textContent).toContain("웹훅 재시도 고치기"));
  return h1;
}

const headLine = () =>
  document.querySelector<HTMLElement>("[data-slot=session-meta]");

/** A link among words: underlined faintly at rest, in full under the pointer. */
const FAINT_UNDERLINE = [
  "text-(color:--werft-color-link)",
  "underline",
  "decoration-1",
  "decoration-link/40",
  "underline-offset-2",
  "hover:decoration-link",
];

const follows = (earlier: Element, later: Element) =>
  Boolean(
    earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING,
  );

describe("세션 화면: 갈라진 세션", () => {
  test("머리 설명 줄에 갈라져 나온 세션과 여기서 갈라진 세션 하나를 옅은 밑줄 링크로 보인다", async () => {
    at({
      forked_from: {
        session_id: SOURCE_ID,
        title: "결제 웹훅 조사",
        revision: 3,
        readable: true,
      },
      forks: [fork(FORK_ID, "v2 브랜치에도 고치기", "running", 4)],
    });
    const h1 = await heading();
    const line = headLine();
    if (!line) throw new Error("no head line");
    expect(line.textContent).toBe(
      "에이전트 결제 봇·결제 웹훅 조사에서 갈라짐·체크포인트 #3·여기서 갈라진 세션 v2 브랜치에도 고치기",
    );
    // The agent's link comes once its page is known to be readable.
    await within(line).findByRole("link", { name: "결제 봇" });
    const links = within(line).getAllByRole("link");
    expect(
      links.map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      ["결제 봇", `/agents/${AGENT_ID}`],
      ["결제 웹훅 조사", `/sessions/${SOURCE_ID}`],
      ["v2 브랜치에도 고치기", `/sessions/${FORK_ID}`],
    ]);
    // The words and the name they hold stand in one element of their own, so
    // the line's flex puts no gap between them.
    expect(
      links
        .slice(1)
        .map((link) => [
          link.parentElement?.className,
          link.parentElement?.textContent,
        ]),
    ).toEqual([
      ["", "결제 웹훅 조사에서 갈라짐"],
      ["", "여기서 갈라진 세션 v2 브랜치에도 고치기"],
    ]);
    // Under the title, above the tabs.
    expect(follows(h1, line)).toBe(true);
    expect(follows(line, screen.getByRole("tablist"))).toBe(true);

    await (await setupUser()).click(screen.getByRole("tab", { name: "상세" }));
    const info = document.querySelector<HTMLElement>(
      "[data-slot=session-info]",
    ) as HTMLElement;
    for (const link of [
      ...links,
      within(info).getByRole("link", { name: "결제 봇" }),
    ]) {
      expect([...link.classList]).toEqual(
        expect.arrayContaining(FAINT_UNDERLINE),
      );
    }
  });

  test("갈라진 세션 부분은 공유 범위 앞에 온다", async () => {
    renderAt(`/sessions/${SESSION_ID}`, {
      ...routes(() =>
        json(
          200,
          detail({
            forks: [fork(FORK_ID, "v2 브랜치에도 고치기", "running", 4)],
          }),
        ),
      ),
      [`GET /v1/sessions/${SESSION_ID}/share`]: () =>
        json(200, {
          session_id: SESSION_ID,
          scope: "private",
          user_ids: [],
          team_ids: [],
          revision: 0,
          updated_by: null,
          updated_at: null,
          audience_limited: false,
        }),
    });
    await heading();
    await waitFor(() =>
      expect(headLine()?.textContent).toBe(
        "에이전트 결제 봇·여기서 갈라진 세션 v2 브랜치에도 고치기·공유 범위: 만든 사람만 보기",
      ),
    );
  });

  test("볼 수 없는 세션에서 갈라졌으면 이름도 링크도 없이 체크포인트만 보인다", async () => {
    const user = await setupUser();
    at({
      forked_from: {
        session_id: null,
        title: null,
        revision: 2,
        readable: false,
      },
      forks: [],
    });
    await heading();
    const line = headLine();
    if (!line) throw new Error("no head line");
    expect(line.textContent).toBe(
      "에이전트 결제 봇·볼 수 없는 세션에서 갈라짐·체크포인트 #2",
    );
    expect(line.querySelector('a[href^="/sessions/"]')).toBeNull();

    await user.click(screen.getByRole("tab", { name: "상세" }));
    const from = screen.getByRole("region", { name: "갈라져 나온 곳" });
    expect(from.textContent).toBe(
      "갈라져 나온 곳볼 수 없는 세션체크포인트 #2에서볼 수 있는 권한이 없어 이름과 링크를 보이지 않습니다.",
    );
    expect(within(from).queryAllByRole("link")).toEqual([]);
  });

  test("여럿이 갈라졌으면 개수를 눌러 상세 탭 맨 위 묶음을 연다", async () => {
    const user = await setupUser();
    at({
      forked_from: null,
      forks: [
        fork(FORK_ID, "v2 브랜치에도 고치기", "running", 4),
        fork(OTHER_FORK_ID, "재시도 간격 실험", "idle", 2),
      ],
      private_channels_pending: true,
    });
    await heading();
    expect(headLine()?.textContent).toBe(
      "에이전트 결제 봇·여기서 갈라진 세션 2개",
    );
    expect(screen.queryByRole("region", { name: "갈라져 나온 곳" })).toBeNull();

    const count = screen.getByRole("button", {
      name: "여기서 갈라진 세션 2개",
    });
    expect([...count.classList]).toEqual(
      expect.arrayContaining(FAINT_UNDERLINE),
    );
    await user.click(count);
    expect(
      screen.getByRole("tab", { name: "상세" }).getAttribute("aria-selected"),
    ).toBe("true");
    const panel = screen.getByRole("tabpanel", { name: "상세" });
    const forks = within(panel).getByRole("region", {
      name: "여기서 갈라진 세션 2",
    });
    // Focus lands on the list, so the move is heard as well as seen.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(forks).getByRole("heading", { level: 2 }),
      ),
    );
    // Newest first, as the server sent them; each with its status.
    expect(
      within(forks)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual([`/sessions/${FORK_ID}`, `/sessions/${OTHER_FORK_ID}`]);
    const rows = within(forks).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(
        /^v2 브랜치에도 고치기.+ · 체크포인트 #4에서.*진행 중$/,
      ),
      expect.stringMatching(
        /^재시도 간격 실험.+ · 체크포인트 #2에서.*쉬는 중$/,
      ),
    ]);
    expect(within(forks).getByText(/비공개 채널 확인이 아직/)).toBeTruthy();
  });

  test("갈래가 있으면 상세 탭 주소가 상세 탭을 열고 맨 위에 갈라짐 묶음을 둔다", async () => {
    at(
      {
        forked_from: {
          session_id: SOURCE_ID,
          title: "결제 웹훅 조사",
          revision: 3,
          readable: true,
        },
        forks: [],
      },
      "?tab=info",
    );
    await heading();
    const tab = await screen.findByRole("tab", { name: "상세" });
    await waitFor(() => expect(tab.getAttribute("aria-selected")).toBe("true"));
    const panel = screen.getByRole("tabpanel", { name: "상세" });
    const group = panel.querySelector("[data-slot=session-forks]");
    expect(panel.firstElementChild).toBe(group);
    const from = within(panel).getByRole("region", { name: "갈라져 나온 곳" });
    expect(
      within(from)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([["결제 웹훅 조사체크포인트 #3에서", `/sessions/${SOURCE_ID}`]]);
  });

  test("최근 20개까지만 실려 오면 그보다 많을 수 있다고 센다", async () => {
    const user = await setupUser();
    at({
      forked_from: null,
      forks: Array.from({ length: 20 }, (_, at) =>
        fork(randomUUID(), `갈래 ${at + 1}`, "idle", 1),
      ),
    });
    await heading();
    expect(headLine()?.textContent).toBe(
      "에이전트 결제 봇·여기서 갈라진 세션 20개 이상",
    );
    await user.click(
      screen.getByRole("button", { name: "여기서 갈라진 세션 20개 이상" }),
    );
    const forks = screen.getByRole("region", {
      name: "여기서 갈라진 세션 20+",
    });
    expect(within(forks).getAllByRole("listitem").length).toBe(20);
  });

  test("갈라진 곳도 갈라진 세션도 없으면 머리 줄 부분도 묶음도 없고, 상세 탭은 값 목록부터 보인다", async () => {
    at({ forked_from: null, forks: [] }, "?tab=info");
    await heading();
    expect(headLine()?.textContent).toBe("에이전트 결제 봇");
    expect(
      screen
        .getAllByRole("tab")
        .map((tab) => tab.textContent?.trim().replace(/\d+$/, "")),
    ).toEqual(["결과물", "활동", "상세"]);
    const tab = screen.getByRole("tab", { name: "상세" });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    const panel = screen.getByRole("tabpanel", { name: "상세" });
    expect(panel.querySelector("[data-slot=session-forks]")).toBeNull();
    expect(panel.firstElementChild?.getAttribute("data-slot")).toBe(
      "session-info",
    );
  });
});

describe("세션 화면: 이름 바꾸기", () => {
  test("서버가 바꿀 수 없다고 한 사람에게는 이름 바꾸기 단추가 없다", async () => {
    // The head line names the fork, so it is drawn either way.
    at({
      renamable: false,
      forks: [fork(FORK_ID, "v2 브랜치에도 고치기", "running", 4)],
    });
    await heading();
    // Once in the head line, once in the details.
    expect(await screen.findAllByText("결제 봇")).toHaveLength(2);
    expect(headLine()?.textContent).toContain("v2 브랜치에도 고치기");
    expect(
      screen.queryByRole("button", { name: "이름 바꾸기", hidden: true }),
    ).toBeNull();
  });

  test("서버가 바꿀 수 있다고 한 사람에게는 상세 탭 제목 칸에 단추가 있다", async () => {
    at({ renamable: true });
    const h1 = await heading();
    // Not in the head: a tab away.
    expect(
      within(h1.closest("header") as HTMLElement).queryByRole("button", {
        name: "이름 바꾸기",
        hidden: true,
      }),
    ).toBeNull();
    await (await setupUser()).click(screen.getByRole("tab", { name: "상세" }));
    const button = await screen.findByRole("button", { name: "이름 바꾸기" });
    const info = button.closest("[data-slot=session-info]") as HTMLElement;
    const row = button.closest("dd")?.previousElementSibling;
    expect(info === null).toBe(false);
    expect(row?.textContent).toBe("제목");
    // A bordered button with its word alone, right beside the title.
    expect(button.textContent).toBe("이름 바꾸기");
    expect(button.querySelector("svg")).toBeNull();
    expect(button.classList.contains("border-border")).toBe(true);
    expect(button.closest("dd")?.textContent?.endsWith("이름 바꾸기")).toBe(
      true,
    );
  });

  test("저장이 거절되면 제목이 원래 이름으로 돌아오고 실패를 알린다", async () => {
    const user = await setupUser();
    let renamed = false;
    let refuse: () => void = () => {};
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...routes(() =>
        // After the refusal the detail is not read again: only the rename's
        // own undo can bring the title back.
        renamed
          ? new Promise<Response>(() => {})
          : json(200, detail({ renamable: true })),
      ),
      [`PATCH /v1/sessions/${SESSION_ID}`]: () => {
        renamed = true;
        return new Promise<Response>((resolve) => {
          refuse = () =>
            resolve(apiError(403, "FORBIDDEN", "not yours to rename"));
        });
      },
    });
    const h1 = await heading();
    await user.click(
      await screen.findByRole("button", { name: "이름 바꾸기" }),
    );
    const field = screen.getByRole("textbox", { name: "세션 제목" });
    expect(document.activeElement).toBe(field);
    await user.clear(field);
    await user.type(field, "새 이름");
    await user.click(screen.getByRole("button", { name: "저장" }));
    // The new name shows while the server is still deciding.
    await waitFor(() => expect(h1.textContent).toContain("새 이름"));
    refuse();

    const failure = await screen.findByText(
      "이름을 바꾸지 못해 원래 이름으로 돌렸습니다. 다시 시도해 주세요.",
    );
    expect(failure.getAttribute("role")).toBe("alert");
    expect(h1.textContent).toContain("웹훅 재시도 고치기");
    expect(h1.textContent).not.toContain("새 이름");
    expect(
      api.calls
        .filter((call) => call.method === "PATCH")
        .map((call) => call.body),
    ).toEqual([{ title: "새 이름" }]);
  });

  test("빈 제목은 보내지 않고 입력란에 이유를 붙인다", async () => {
    const user = await setupUser();
    const { api } = at({ renamable: true }, "?tab=info");
    await heading();
    await user.click(
      await screen.findByRole("button", { name: "이름 바꾸기" }),
    );
    const field = screen.getByRole("textbox", { name: "세션 제목" });
    await user.clear(field);
    await user.type(field, "   ");
    await user.click(screen.getByRole("button", { name: "저장" }));
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")).toBeTruthy();
    expect(
      document.getElementById(field.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("필수 항목입니다.");
    expect(api.calls.filter((call) => call.method === "PATCH")).toEqual([]);
  });

  test("저장하면 새 이름을 보내 제목에 두고 이름 바꾸기 단추로 초점이 돌아온다", async () => {
    const user = await setupUser();
    let title = "웹훅 재시도 고치기";
    const { api } = renderAt(`/sessions/${SESSION_ID}?tab=info`, {
      ...routes(() => json(200, detail({ title, renamable: true }))),
      [`PATCH /v1/sessions/${SESSION_ID}`]: () => {
        title = "v2 웹훅 재시도";
        return json(200, detail({ title, renamable: true }));
      },
    });
    const h1 = await heading();
    await user.click(
      await screen.findByRole("button", { name: "이름 바꾸기" }),
    );
    const field = screen.getByRole("textbox", { name: "세션 제목" });
    await user.clear(field);
    // Runs of spaces are sent as the server stores them.
    await user.type(field, "  v2   웹훅 재시도 ");
    await user.click(screen.getByRole("button", { name: "저장" }));

    await waitFor(() => expect(h1.textContent).toContain("v2 웹훅 재시도"));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "이름 바꾸기" }),
      ),
    );
    expect(
      api.calls
        .filter((call) => call.method === "PATCH")
        .map((call) => call.body),
    ).toEqual([{ title: "v2 웹훅 재시도" }]);
    expect(screen.queryByRole("alert", { name: /이름을 바꾸지/ })).toBeNull();
  });

  test("취소하면 보내지 않고 이름 바꾸기 단추로 초점이 돌아온다", async () => {
    const user = await setupUser();
    const { api } = at({ renamable: true }, "?tab=info");
    await heading();
    await user.click(
      await screen.findByRole("button", { name: "이름 바꾸기" }),
    );
    await user.type(
      screen.getByRole("textbox", { name: "세션 제목" }),
      " 고침",
    );
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "이름 바꾸기" }),
      ),
    );
    expect(api.calls.filter((call) => call.method === "PATCH")).toEqual([]);
  });

  test("이름을 고치던 중 다른 세션으로 가면 그 세션에는 고치던 칸이 없다", async () => {
    const user = await setupUser();
    // Opened from the fork first, so the fork is already read when the rename
    // leads back to it: nothing unmounts in between.
    const { api } = renderAt(`/sessions/${FORK_ID}`, {
      ...routes(() =>
        json(
          200,
          detail({
            renamable: true,
            forks: [fork(FORK_ID, "v2 브랜치에도 고치기", "idle", 4)],
          }),
        ),
      ),
      [`GET /v1/sessions/${FORK_ID}`]: () =>
        json(
          200,
          detail({
            id: FORK_ID,
            title: "v2 브랜치에도 고치기",
            renamable: true,
            forked_from: {
              session_id: SESSION_ID,
              title: "웹훅 재시도 고치기",
              revision: 4,
              readable: true,
            },
          }),
        ),
      [`GET /v1/sessions/${FORK_ID}/pending-requests`]: () =>
        json(200, { answerable: true, items: [] }),
      [`GET /v1/sessions/${FORK_ID}/events`]: quietStream,
    });
    await user.click(
      await waitFor(() =>
        within(headLine() as HTMLElement).getByRole("link", {
          name: "웹훅 재시도 고치기",
        }),
      ),
    );
    await heading();
    await user.click(screen.getByRole("tab", { name: "상세" }));
    await user.click(
      await screen.findByRole("button", { name: "이름 바꾸기" }),
    );
    expect(screen.getByRole("textbox", { name: "세션 제목" })).toBeTruthy();
    await user.click(
      within(headLine() as HTMLElement).getByRole("link", {
        name: "v2 브랜치에도 고치기",
      }),
    );
    const h1 = await screen.findByRole("heading", { level: 1 });
    await waitFor(() =>
      expect(h1.textContent).toContain("v2 브랜치에도 고치기"),
    );
    // The link opens the fork on its outputs: look in the hidden tab too.
    expect(
      screen.queryByRole("textbox", { name: "세션 제목", hidden: true }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "이름 바꾸기", hidden: true }),
    ).toBeTruthy();
    expect(api.calls.filter((call) => call.method === "PATCH")).toEqual([]);
  });
});
